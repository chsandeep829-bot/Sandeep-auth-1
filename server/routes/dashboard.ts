import { Router } from 'express';
import type { Client } from '@libsql/client';
import { z } from 'zod';
import { executeSql, queryAll, queryOne, withTransaction } from '../db.ts';
import {
  generateId,
  generateOpaqueToken,
  getClientIp,
  sha256,
  validateSafeWebhookUrl,
} from '../security.ts';
import { recordAuditEvent } from '../audit.ts';
import { requireAccountAuth } from '../middleware.ts';
import {
  ALLOWED_MIME_TYPES,
  deleteStoredProjectFile,
  MAX_FILE_BYTES,
  readProjectFile,
  storeProjectFile,
  testB2Connectivity,
} from '../storage.ts';
import { dispatchTransactionalEmail, type EmailTemplateType } from '../email.ts';
import { dispatchProjectWebhooks } from '../webhooks.ts';

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'project';
}

export function createDashboardRouter(db: Client): Router {
  const router = Router();
  router.use(requireAccountAuth(db));

  async function getOwnedProject(accountId: string, projectId: string) {
    return queryOne<{
      id: string;
      owner_id: string;
      name: string;
      slug: string;
      environment: string;
      allowed_domains_json: string;
      redirect_urls_json: string;
      status: string;
      created_at: string;
      updated_at: string;
    }>(
      db,
      `SELECT id, owner_id, name, slug, environment, allowed_domains_json, redirect_urls_json, status, created_at, updated_at
       FROM projects WHERE id = ? AND owner_id = ? AND status != 'deleted'`,
      [projectId, accountId]
    );
  }

  router.get('/overview', async (req, res) => {
    const accountId = req.account!.id;
    const projectStats = await queryOne<{ total: number; active: number }>(
      db,
      `SELECT COUNT(*) as total, SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) as active
       FROM projects WHERE owner_id = ? AND status != 'deleted'`,
      [accountId]
    );
    const userStats = await queryOne<{ totalUsers: number }>(
      db,
      `SELECT COUNT(pu.id) as totalUsers
       FROM project_users pu JOIN projects p ON pu.project_id = p.id
       WHERE p.owner_id = ? AND p.status != 'deleted'`,
      [accountId]
    );
    const reqStats = await queryOne<{ totalRequests: number; successfulRequests: number; failedRequests: number }>(
      db,
      `SELECT COUNT(r.id) as totalRequests,
              SUM(CASE WHEN r.success = 1 THEN 1 ELSE 0 END) as successfulRequests,
              SUM(CASE WHEN r.success = 0 THEN 1 ELSE 0 END) as failedRequests
       FROM auth_requests_log r JOIN projects p ON r.project_id = p.id
       WHERE p.owner_id = ? AND p.status != 'deleted'`,
      [accountId]
    );
    const storageStats = await queryOne<{ usedBytes: number }>(
      db,
      `SELECT COALESCE(SUM(pf.size_bytes), 0) as usedBytes
       FROM project_files pf JOIN projects p ON pf.project_id = p.id
       WHERE p.owner_id = ? AND p.status != 'deleted'`,
      [accountId]
    );
    const recentActivity = await queryAll(
      db,
      `SELECT id, project_id, actor_email, action, resource_type, resource_id, ip_address, created_at
       FROM audit_events WHERE account_id = ? ORDER BY created_at DESC LIMIT 12`,
      [accountId]
    );
    const securityNotifications = await queryAll(
      db,
      `SELECT id, action, actor_email, ip_address, created_at
       FROM audit_events
       WHERE account_id = ? AND (action LIKE '%key%' OR action LIKE '%password%' OR action LIKE '%session%' OR action LIKE '%deleted%')
       ORDER BY created_at DESC LIMIT 6`,
      [accountId]
    );

    return res.json({
      metrics: {
        totalProjects: Number(projectStats?.total || 0),
        activeProjects: Number(projectStats?.active || 0),
        totalUsers: Number(userStats?.totalUsers || 0),
        authRequests: Number(reqStats?.totalRequests || 0),
        successfulRequests: Number(reqStats?.successfulRequests || 0),
        failedRequests: Number(reqStats?.failedRequests || 0),
        storageUsedBytes: Number(storageStats?.usedBytes || 0),
      },
      recentActivity,
      securityNotifications,
    });
  });

  // Projects CRUD
  router.get('/projects', async (req, res) => {
    const projects = await queryAll(
      db,
      `SELECT p.*, pc.public_client_id, pc.session_ttl_seconds, pc.require_email_verification,
              (SELECT COUNT(*) FROM project_users pu WHERE pu.project_id = p.id) as user_count,
              (SELECT COUNT(*) FROM api_keys ak WHERE ak.project_id = p.id AND ak.status = 'active') as active_keys
       FROM projects p
       LEFT JOIN project_credentials pc ON p.id = pc.project_id
       WHERE p.owner_id = ? AND p.status != 'deleted'
       ORDER BY p.created_at DESC`,
      [req.account!.id]
    );
    return res.json({ projects });
  });

  router.post('/projects', async (req, res) => {
    const schema = z.object({
      name: z.string().min(2).max(80),
      environment: z.enum(['development', 'staging', 'production']).default('production'),
      allowedDomains: z.array(z.string().max(200)).max(20).optional(),
      redirectUrls: z.array(z.string().url().max(300)).max(20).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'validation_error', message: parsed.error.issues[0]?.message || 'Invalid project data' });
    }

    // Enforce plan project limit
    const plan = await queryOne<{ project_limit: number; name: string }>(
      db,
      `SELECT sp.project_limit, sp.name FROM subscriptions s JOIN subscription_plans sp ON s.plan_code = sp.code WHERE s.account_id = ?`,
      [req.account!.id]
    );
    const currentCount = await queryOne<{ cnt: number }>(
      db,
      `SELECT COUNT(*) as cnt FROM projects WHERE owner_id = ? AND status != 'deleted'`,
      [req.account!.id]
    );
    if (plan && Number(currentCount?.cnt || 0) >= plan.project_limit) {
      return res.status(403).json({
        error: 'plan_limit_reached',
        message: `Your ${plan.name} plan allows up to ${plan.project_limit} projects. Upgrade your plan to add more.`,
      });
    }

    const projectId = generateId('prj');
    const slug = `${slugify(parsed.data.name)}-${projectId.slice(-6)}`;
    const clientId = `sa_client_${generateOpaqueToken(12)}`;
    const now = new Date().toISOString();

    await withTransaction(db, async (tx) => {
      await executeSql(
        tx,
        `INSERT INTO projects (id, owner_id, name, slug, environment, allowed_domains_json, redirect_urls_json, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
        [
          projectId,
          req.account!.id,
          parsed.data.name.trim(),
          slug,
          parsed.data.environment,
          JSON.stringify(parsed.data.allowedDomains || ['https://auth.s-d.us.ci']),
          JSON.stringify(parsed.data.redirectUrls || ['https://auth.s-d.us.ci/callback']),
          now,
          now,
        ]
      );

      await executeSql(
        tx,
        `INSERT INTO project_credentials (project_id, public_client_id, updated_at) VALUES (?, ?, ?)`,
        [projectId, clientId, now]
      );
    });

    await recordAuditEvent(db, {
      accountId: req.account!.id,
      projectId,
      actorEmail: req.account!.email,
      action: 'project.created',
      resourceType: 'project',
      resourceId: projectId,
      ipAddress: getClientIp(req),
      metadata: { name: parsed.data.name.trim(), environment: parsed.data.environment },
    });

    return res.status(201).json({
      project: {
        id: projectId,
        name: parsed.data.name.trim(),
        slug,
        environment: parsed.data.environment,
        public_client_id: clientId,
        status: 'active',
      },
    });
  });

  router.patch('/projects/:projectId', async (req, res) => {
    const project = await getOwnedProject(req.account!.id, req.params.projectId);
    if (!project) {
      return res.status(404).json({ error: 'not_found', message: 'Project not found.' });
    }
    const schema = z.object({
      name: z.string().min(2).max(80).optional(),
      environment: z.enum(['development', 'staging', 'production']).optional(),
      status: z.enum(['active', 'paused']).optional(),
      allowedDomains: z.array(z.string().max(200)).max(25).optional(),
      redirectUrls: z.array(z.string().max(300)).max(25).optional(),
      sessionTtlSeconds: z.number().int().min(300).max(86400).optional(),
      requireEmailVerification: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'validation_error', message: 'Invalid project settings.' });
    }

    const now = new Date().toISOString();
    await withTransaction(db, async (tx) => {
      await executeSql(
        tx,
        `UPDATE projects SET
          name = COALESCE(?, name),
          environment = COALESCE(?, environment),
          status = COALESCE(?, status),
          allowed_domains_json = COALESCE(?, allowed_domains_json),
          redirect_urls_json = COALESCE(?, redirect_urls_json),
          updated_at = ?
         WHERE id = ? AND owner_id = ?`,
        [
          parsed.data.name?.trim() ?? null,
          parsed.data.environment ?? null,
          parsed.data.status ?? null,
          parsed.data.allowedDomains ? JSON.stringify(parsed.data.allowedDomains) : null,
          parsed.data.redirectUrls ? JSON.stringify(parsed.data.redirectUrls) : null,
          now,
          project.id,
          req.account!.id,
        ]
      );

      if (parsed.data.sessionTtlSeconds !== undefined || parsed.data.requireEmailVerification !== undefined) {
        await executeSql(
          tx,
          `UPDATE project_credentials SET
            session_ttl_seconds = COALESCE(?, session_ttl_seconds),
            require_email_verification = COALESCE(?, require_email_verification),
            updated_at = ?
           WHERE project_id = ?`,
          [
            parsed.data.sessionTtlSeconds ?? null,
            parsed.data.requireEmailVerification === undefined ? null : parsed.data.requireEmailVerification ? 1 : 0,
            now,
            project.id,
          ]
        );
      }
    });

    await recordAuditEvent(db, {
      accountId: req.account!.id,
      projectId: project.id,
      actorEmail: req.account!.email,
      action: 'project.updated',
      resourceType: 'project',
      resourceId: project.id,
      ipAddress: getClientIp(req),
    });

    return res.json({ updated: true });
  });

  router.delete('/projects/:projectId', async (req, res) => {
    const project = await getOwnedProject(req.account!.id, req.params.projectId);
    if (!project) {
      return res.status(404).json({ error: 'not_found', message: 'Project not found.' });
    }
    if (req.body?.confirmation !== project.name) {
      return res.status(400).json({ error: 'confirmation_required', message: `Type "${project.name}" to confirm deletion.` });
    }
    const now = new Date().toISOString();
    await withTransaction(db, async (tx) => {
      await executeSql(tx, `UPDATE projects SET status = 'deleted', updated_at = ? WHERE id = ?`, [now, project.id]);
      await executeSql(tx, `UPDATE api_keys SET status = 'revoked', revoked_at = ? WHERE project_id = ?`, [now, project.id]);
    });
    await recordAuditEvent(db, {
      accountId: req.account!.id,
      projectId: project.id,
      actorEmail: req.account!.email,
      action: 'project.deleted',
      resourceType: 'project',
      resourceId: project.id,
      ipAddress: getClientIp(req),
    });
    return res.json({ deleted: true });
  });

  // API Keys
  router.get('/projects/:projectId/keys', async (req, res) => {
    const project = await getOwnedProject(req.account!.id, req.params.projectId);
    if (!project) return res.status(404).json({ error: 'not_found', message: 'Project not found.' });
    const keys = await queryAll(
      db,
      `SELECT id, name, key_prefix, permissions_json, status, request_count, last_used_at, revoked_at, created_at
       FROM api_keys WHERE project_id = ? ORDER BY created_at DESC`,
      [project.id]
    );
    return res.json({ keys });
  });

  router.post('/projects/:projectId/keys', async (req, res) => {
    const project = await getOwnedProject(req.account!.id, req.params.projectId);
    if (!project) return res.status(404).json({ error: 'not_found', message: 'Project not found.' });

    const schema = z.object({
      name: z.string().min(2).max(60),
      permissions: z
        .array(z.enum(['auth:read', 'auth:write', 'users:manage', 'projects:read', 'analytics:read']))
        .min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'validation_error', message: 'Valid key name and permissions required.' });
    }

    const secretKey = `sa_live_${generateOpaqueToken(28)}`;
    const prefix = `${secretKey.slice(0, 14)}...${secretKey.slice(-4)}`;
    const keyId = generateId('key');
    const now = new Date().toISOString();

    await executeSql(
      db,
      `INSERT INTO api_keys (id, project_id, name, key_prefix, key_hash, permissions_json, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
      [keyId, project.id, parsed.data.name.trim(), prefix, sha256(secretKey), JSON.stringify(parsed.data.permissions), now]
    );

    await recordAuditEvent(db, {
      accountId: req.account!.id,
      projectId: project.id,
      actorEmail: req.account!.email,
      action: 'api_key.created',
      resourceType: 'api_key',
      resourceId: keyId,
      ipAddress: getClientIp(req),
      metadata: { keyPrefix: prefix, permissions: parsed.data.permissions },
    });

    // Return plaintext secret ONCE on initial generation
    return res.status(201).json({
      key: {
        id: keyId,
        name: parsed.data.name.trim(),
        key_prefix: prefix,
        permissions: parsed.data.permissions,
        status: 'active',
        created_at: now,
      },
      secretKey,
    });
  });

  router.post('/projects/:projectId/keys/:keyId/rotate', async (req, res) => {
    const project = await getOwnedProject(req.account!.id, req.params.projectId);
    if (!project) return res.status(404).json({ error: 'not_found', message: 'Project not found.' });

    const existing = await queryOne<{ id: string; name: string; permissions_json: string }>(
      db,
      `SELECT id, name, permissions_json FROM api_keys WHERE id = ? AND project_id = ? AND status = 'active'`,
      [req.params.keyId, project.id]
    );
    if (!existing) return res.status(404).json({ error: 'not_found', message: 'Active API key not found.' });

    const now = new Date().toISOString();
    const secretKey = `sa_live_${generateOpaqueToken(28)}`;
    const prefix = `${secretKey.slice(0, 14)}...${secretKey.slice(-4)}`;
    const newKeyId = generateId('key');

    await withTransaction(db, async (tx) => {
      await executeSql(tx, `UPDATE api_keys SET status = 'revoked', revoked_at = ? WHERE id = ?`, [now, existing.id]);
      await executeSql(
        tx,
        `INSERT INTO api_keys (id, project_id, name, key_prefix, key_hash, permissions_json, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
        [newKeyId, project.id, `${existing.name} (Rotated)`, prefix, sha256(secretKey), existing.permissions_json, now]
      );
    });

    await recordAuditEvent(db, {
      accountId: req.account!.id,
      projectId: project.id,
      actorEmail: req.account!.email,
      action: 'api_key.rotated',
      resourceType: 'api_key',
      resourceId: newKeyId,
      ipAddress: getClientIp(req),
      metadata: { previousKeyId: existing.id, keyPrefix: prefix },
    });

    return res.json({
      newKeyId,
      key_prefix: prefix,
      secretKey,
    });
  });

  router.delete('/projects/:projectId/keys/:keyId', async (req, res) => {
    const project = await getOwnedProject(req.account!.id, req.params.projectId);
    if (!project) return res.status(404).json({ error: 'not_found', message: 'Project not found.' });

    const now = new Date().toISOString();
    await executeSql(
      db,
      `UPDATE api_keys SET status = 'revoked', revoked_at = ? WHERE id = ? AND project_id = ?`,
      [now, req.params.keyId, project.id]
    );
    await recordAuditEvent(db, {
      accountId: req.account!.id,
      projectId: project.id,
      actorEmail: req.account!.email,
      action: 'api_key.revoked',
      resourceType: 'api_key',
      resourceId: req.params.keyId,
      ipAddress: getClientIp(req),
    });
    return res.json({ revoked: true });
  });

  // Project End-Users Management
  router.get('/projects/:projectId/users', async (req, res) => {
    const project = await getOwnedProject(req.account!.id, req.params.projectId);
    if (!project) return res.status(404).json({ error: 'not_found', message: 'Project not found.' });

    const search = typeof req.query.q === 'string' ? `%${req.query.q.trim().toLowerCase()}%` : '%';
    const statusFilter = typeof req.query.status === 'string' && ['active', 'disabled'].includes(req.query.status)
      ? req.query.status
      : null;

    const users = await queryAll(
      db,
      `SELECT id, email, name, email_verified, status, role, last_login_at, created_at
       FROM project_users
       WHERE project_id = ? AND (LOWER(email) LIKE ? OR LOWER(name) LIKE ?)
       ${statusFilter ? 'AND status = ?' : ''}
       ORDER BY created_at DESC LIMIT 100`,
      statusFilter ? [project.id, search, search, statusFilter] : [project.id, search, search]
    );
    return res.json({ users });
  });

  router.patch('/projects/:projectId/users/:userId', async (req, res) => {
    const project = await getOwnedProject(req.account!.id, req.params.projectId);
    if (!project) return res.status(404).json({ error: 'not_found', message: 'Project not found.' });

    const schema = z.object({
      status: z.enum(['active', 'disabled']).optional(),
      role: z.string().min(1).max(32).optional(),
      revokeSessions: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'validation_error', message: 'Invalid user update.' });

    const now = new Date().toISOString();
    await executeSql(
      db,
      `UPDATE project_users SET
        status = COALESCE(?, status),
        role = COALESCE(?, role),
        updated_at = ?
       WHERE id = ? AND project_id = ?`,
      [parsed.data.status ?? null, parsed.data.role ?? null, now, req.params.userId, project.id]
    );

    if (parsed.data.status === 'disabled' || parsed.data.revokeSessions) {
      await executeSql(
        db,
        `UPDATE project_sessions SET revoked_at = ? WHERE project_user_id = ? AND project_id = ? AND revoked_at IS NULL`,
        [now, req.params.userId, project.id]
      );
    }

    await recordAuditEvent(db, {
      accountId: req.account!.id,
      projectId: project.id,
      actorEmail: req.account!.email,
      action: 'project_user.updated',
      resourceType: 'project_user',
      resourceId: req.params.userId,
      ipAddress: getClientIp(req),
      metadata: parsed.data,
    });
    return res.json({ updated: true });
  });

  router.delete('/projects/:projectId/users/:userId', async (req, res) => {
    const project = await getOwnedProject(req.account!.id, req.params.projectId);
    if (!project) return res.status(404).json({ error: 'not_found', message: 'Project not found.' });
    await executeSql(db, `DELETE FROM project_users WHERE id = ? AND project_id = ?`, [req.params.userId, project.id]);
    await recordAuditEvent(db, {
      accountId: req.account!.id,
      projectId: project.id,
      actorEmail: req.account!.email,
      action: 'project_user.deleted',
      resourceType: 'project_user',
      resourceId: req.params.userId,
      ipAddress: getClientIp(req),
    });
    return res.json({ deleted: true });
  });

  // File Storage (Backblaze B2 + Private Vault)
  router.post('/storage/test-b2', async (_req, res) => {
    const result = await testB2Connectivity();
    return res.json(result);
  });

  router.get('/projects/:projectId/files', async (req, res) => {
    const project = await getOwnedProject(req.account!.id, req.params.projectId);
    if (!project) return res.status(404).json({ error: 'not_found', message: 'Project not found.' });
    const files = await queryAll(
      db,
      `SELECT id, filename, storage_provider, mime_type, size_bytes, sha256_hash, created_at
       FROM project_files WHERE project_id = ? ORDER BY created_at DESC`,
      [project.id]
    );
    return res.json({ files });
  });

  router.post('/projects/:projectId/files', async (req, res) => {
    const project = await getOwnedProject(req.account!.id, req.params.projectId);
    if (!project) return res.status(404).json({ error: 'not_found', message: 'Project not found.' });

    const schema = z.object({
      filename: z.string().min(1).max(160),
      mimeType: z.string().min(3).max(100),
      contentBase64: z.string().min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'validation_error', message: 'Filename, mimeType, and base64 file payload are required.' });
    }

    if (!ALLOWED_MIME_TYPES.has(parsed.data.mimeType)) {
      return res.status(400).json({ error: 'unsupported_file_type', message: `Unsupported MIME type: ${parsed.data.mimeType}` });
    }

    const buffer = Buffer.from(parsed.data.contentBase64, 'base64');
    if (buffer.length === 0 || buffer.length > MAX_FILE_BYTES) {
      return res.status(400).json({ error: 'file_size_exceeded', message: 'File size must be between 1 byte and 10 MB.' });
    }

    const fileId = generateId('fil');
    const stored = await storeProjectFile({
      projectId: project.id,
      fileId,
      originalFilename: parsed.data.filename,
      mimeType: parsed.data.mimeType,
      buffer,
    });

    const now = new Date().toISOString();
    await executeSql(
      db,
      `INSERT INTO project_files (id, project_id, uploader_id, filename, storage_key, storage_provider, mime_type, size_bytes, sha256_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        fileId,
        project.id,
        req.account!.id,
        parsed.data.filename,
        stored.storageKey,
        stored.storageProvider,
        parsed.data.mimeType,
        buffer.length,
        stored.sha256Hash,
        now,
      ]
    );

    await recordAuditEvent(db, {
      accountId: req.account!.id,
      projectId: project.id,
      actorEmail: req.account!.email,
      action: 'project_file.uploaded',
      resourceType: 'file',
      resourceId: fileId,
      ipAddress: getClientIp(req),
      metadata: { filename: parsed.data.filename, sizeBytes: buffer.length, provider: stored.storageProvider },
    });

    return res.status(201).json({
      file: {
        id: fileId,
        filename: parsed.data.filename,
        storage_provider: stored.storageProvider,
        mime_type: parsed.data.mimeType,
        size_bytes: buffer.length,
        sha256_hash: stored.sha256Hash,
        created_at: now,
      },
    });
  });

  router.get('/projects/:projectId/files/:fileId/download', async (req, res) => {
    const project = await getOwnedProject(req.account!.id, req.params.projectId);
    if (!project) return res.status(404).json({ error: 'not_found', message: 'Project not found.' });

    const file = await queryOne<{
      id: string;
      filename: string;
      storage_key: string;
      storage_provider: string;
      mime_type: string;
    }>(db, `SELECT id, filename, storage_key, storage_provider, mime_type FROM project_files WHERE id = ? AND project_id = ?`, [
      req.params.fileId,
      project.id,
    ]);
    if (!file) return res.status(404).json({ error: 'not_found', message: 'File not found.' });

    const buffer = await readProjectFile({ storageKey: file.storage_key, storageProvider: file.storage_provider });
    res.setHeader('Content-Type', file.mime_type);
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename.replace(/"/g, '')}"`);
    return res.send(buffer);
  });

  router.delete('/projects/:projectId/files/:fileId', async (req, res) => {
    const project = await getOwnedProject(req.account!.id, req.params.projectId);
    if (!project) return res.status(404).json({ error: 'not_found', message: 'Project not found.' });

    const file = await queryOne<{ id: string; filename: string; storage_key: string; storage_provider: string }>(
      db,
      `SELECT id, filename, storage_key, storage_provider FROM project_files WHERE id = ? AND project_id = ?`,
      [req.params.fileId, project.id]
    );
    if (!file) return res.status(404).json({ error: 'not_found', message: 'File not found.' });

    await deleteStoredProjectFile({ storageKey: file.storage_key, storageProvider: file.storage_provider });
    await executeSql(db, `DELETE FROM project_files WHERE id = ? AND project_id = ?`, [file.id, project.id]);
    await recordAuditEvent(db, {
      accountId: req.account!.id,
      projectId: project.id,
      actorEmail: req.account!.email,
      action: 'project_file.deleted',
      resourceType: 'file',
      resourceId: file.id,
      ipAddress: getClientIp(req),
      metadata: { filename: file.filename },
    });
    return res.json({ deleted: true });
  });

  // Webhooks
  router.get('/projects/:projectId/webhooks', async (req, res) => {
    const project = await getOwnedProject(req.account!.id, req.params.projectId);
    if (!project) return res.status(404).json({ error: 'not_found', message: 'Project not found.' });

    const webhooks = await queryAll(
      db,
      `SELECT id, url, events_json, secret_prefix, status, created_at FROM webhooks WHERE project_id = ? ORDER BY created_at DESC`,
      [project.id]
    );
    const deliveries = await queryAll(
      db,
      `SELECT wd.id, wd.webhook_id, wd.event_type, wd.response_status, wd.attempt_count, wd.status, wd.error_message, wd.delivered_at, wd.created_at
       FROM webhook_deliveries wd JOIN webhooks w ON wd.webhook_id = w.id
       WHERE w.project_id = ? ORDER BY wd.created_at DESC LIMIT 30`,
      [project.id]
    );
    return res.json({ webhooks, deliveries });
  });

  router.post('/projects/:projectId/webhooks', async (req, res) => {
    const project = await getOwnedProject(req.account!.id, req.params.projectId);
    if (!project) return res.status(404).json({ error: 'not_found', message: 'Project not found.' });

    const schema = z.object({
      url: z.string().url().max(300),
      events: z.array(z.string()).min(1).max(20),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'validation_error', message: 'Valid HTTPS endpoint and events required.' });
    }
    const urlCheck = validateSafeWebhookUrl(parsed.data.url);
    if (!urlCheck.valid) {
      return res.status(400).json({ error: 'unsafe_webhook_url', message: urlCheck.reason });
    }

    const rawSecret = `whsec_${generateOpaqueToken(24)}`;
    const prefix = `${rawSecret.slice(0, 12)}...`;
    const hookId = generateId('whk');
    const now = new Date().toISOString();

    await executeSql(
      db,
      `INSERT INTO webhooks (id, project_id, url, events_json, secret_prefix, secret_hash, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
      [hookId, project.id, parsed.data.url, JSON.stringify(parsed.data.events), prefix, sha256(rawSecret), now]
    );

    await recordAuditEvent(db, {
      accountId: req.account!.id,
      projectId: project.id,
      actorEmail: req.account!.email,
      action: 'webhook.created',
      resourceType: 'webhook',
      resourceId: hookId,
      ipAddress: getClientIp(req),
      metadata: { url: parsed.data.url },
    });

    return res.status(201).json({
      webhook: { id: hookId, url: parsed.data.url, events: parsed.data.events, secret_prefix: prefix, status: 'active', created_at: now },
      signingSecret: rawSecret,
    });
  });

  router.post('/projects/:projectId/webhooks/:webhookId/test', async (req, res) => {
    const project = await getOwnedProject(req.account!.id, req.params.projectId);
    if (!project) return res.status(404).json({ error: 'not_found', message: 'Project not found.' });
    await dispatchProjectWebhooks(db, {
      projectId: project.id,
      eventType: 'webhook.test',
      data: { triggeredBy: req.account!.email, projectSlug: project.slug },
    });
    return res.json({ dispatched: true });
  });

  router.delete('/projects/:projectId/webhooks/:webhookId', async (req, res) => {
    const project = await getOwnedProject(req.account!.id, req.params.projectId);
    if (!project) return res.status(404).json({ error: 'not_found', message: 'Project not found.' });
    await executeSql(db, `UPDATE webhooks SET status = 'revoked' WHERE id = ? AND project_id = ?`, [
      req.params.webhookId,
      project.id,
    ]);
    return res.json({ revoked: true });
  });

  // Real Analytics
  router.get('/analytics', async (req, res) => {
    const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : null;
    const accountId = req.account!.id;

    const daily = await queryAll<{ day: string; total: number; succeeded: number; failed: number; avgLatency: number }>(
      db,
      `SELECT substr(r.created_at, 1, 10) as day,
              COUNT(*) as total,
              SUM(CASE WHEN r.success = 1 THEN 1 ELSE 0 END) as succeeded,
              SUM(CASE WHEN r.success = 0 THEN 1 ELSE 0 END) as failed,
              ROUND(AVG(r.latency_ms), 1) as avgLatency
       FROM auth_requests_log r
       JOIN projects p ON r.project_id = p.id
       WHERE p.owner_id = ? ${projectId ? 'AND p.id = ?' : ''}
       GROUP BY substr(r.created_at, 1, 10)
       ORDER BY day DESC LIMIT 14`,
      projectId ? [accountId, projectId] : [accountId]
    );

    const byEndpoint = await queryAll<{ endpoint: string; total: number; succeeded: number; avgLatency: number }>(
      db,
      `SELECT r.endpoint,
              COUNT(*) as total,
              SUM(CASE WHEN r.success = 1 THEN 1 ELSE 0 END) as succeeded,
              ROUND(AVG(r.latency_ms), 1) as avgLatency
       FROM auth_requests_log r
       JOIN projects p ON r.project_id = p.id
       WHERE p.owner_id = ? ${projectId ? 'AND p.id = ?' : ''}
       GROUP BY r.endpoint
       ORDER BY total DESC LIMIT 12`,
      projectId ? [accountId, projectId] : [accountId]
    );

    return res.json({ daily: daily.reverse(), byEndpoint });
  });

  // Audit & Email Logs
  router.get('/audit-logs', async (req, res) => {
    const logs = await queryAll(
      db,
      `SELECT id, project_id, actor_email, action, resource_type, resource_id, ip_address, metadata_json, created_at
       FROM audit_events WHERE account_id = ? ORDER BY created_at DESC LIMIT 60`,
      [req.account!.id]
    );
    return res.json({ logs });
  });

  router.get('/email-logs', async (req, res) => {
    const logs = await queryAll(
      db,
      `SELECT id, project_id, recipient_email, template_type, subject, provider, status, provider_message_id, error_message, created_at
       FROM email_delivery_logs WHERE account_id = ? ORDER BY created_at DESC LIMIT 40`,
      [req.account!.id]
    );
    return res.json({ logs });
  });

  router.post('/email/send-test', async (req, res) => {
    const schema = z.object({
      recipientEmail: z.string().email(),
      templateType: z.enum([
        'welcome',
        'verify_email',
        'reset_password',
        'login_notification',
        'security_alert',
        'project_invitation',
        'usage_notification',
      ]),
      projectName: z.string().max(80).optional(),
      gmailAccessToken: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'validation_error', message: 'Valid recipient email and template required.' });
    }
    const result = await dispatchTransactionalEmail(db, {
      accountId: req.account!.id,
      recipientEmail: parsed.data.recipientEmail,
      recipientName: req.account!.name,
      templateType: parsed.data.templateType as EmailTemplateType,
      projectName: parsed.data.projectName || 'Sandeep Auth',
      ipAddress: getClientIp(req),
      gmailAccessToken: parsed.data.gmailAccessToken,
    });
    return res.json(result);
  });

  // Billing & Subscriptions
  router.get('/billing', async (req, res) => {
    const plans = await queryAll(db, `SELECT * FROM subscription_plans ORDER BY price_monthly_cents ASC`);
    const current = await queryOne(
      db,
      `SELECT s.*, sp.name as plan_name, sp.price_monthly_cents, sp.project_limit, sp.api_request_limit, sp.storage_limit_bytes
       FROM subscriptions s JOIN subscription_plans sp ON s.plan_code = sp.code WHERE s.account_id = ?`,
      [req.account!.id]
    );
    const history = await queryAll(
      db,
      `SELECT * FROM billing_history WHERE account_id = ? ORDER BY created_at DESC LIMIT 20`,
      [req.account!.id]
    );
    return res.json({
      plans,
      current,
      history,
      stripeConfigured: Boolean(process.env.STRIPE_SECRET_KEY?.trim()),
    });
  });

  router.post('/billing/change-plan', async (req, res) => {
    const schema = z.object({ planCode: z.enum(['free', 'starter', 'growth', 'business']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'validation_error', message: 'Invalid subscription plan.' });
    }
    const plan = await queryOne<{ code: string; price_monthly_cents: number; name: string }>(
      db,
      `SELECT code, price_monthly_cents, name FROM subscription_plans WHERE code = ?`,
      [parsed.data.planCode]
    );
    if (!plan) return res.status(404).json({ error: 'not_found', message: 'Plan not found.' });

    const now = new Date().toISOString();
    // Free tier switch works directly
    if (plan.price_monthly_cents === 0) {
      await executeSql(
        db,
        `UPDATE subscriptions SET plan_code = 'free', status = 'active', updated_at = ? WHERE account_id = ?`,
        [now, req.account!.id]
      );
      await recordAuditEvent(db, {
        accountId: req.account!.id,
        actorEmail: req.account!.email,
        action: 'billing.plan_changed',
        resourceType: 'subscription',
        resourceId: 'free',
        ipAddress: getClientIp(req),
      });
      return res.json({ updated: true, planCode: 'free' });
    }

    // Paid tiers require verified payment gateway (Stripe) — never simulate fake payment success
    const stripeKey = process.env.STRIPE_SECRET_KEY?.trim();
    if (!stripeKey) {
      return res.status(402).json({
        error: 'payment_provider_required',
        message: 'Paid plan upgrades require a live STRIPE_SECRET_KEY payment provider configuration. Payment simulation is disabled.',
      });
    }

    const params = new URLSearchParams({
      mode: 'subscription',
      'line_items[0][price_data][currency]': 'usd',
      'line_items[0][price_data][product_data][name]': `Sandeep Auth ${plan.name}`,
      'line_items[0][price_data][unit_amount]': String(plan.price_monthly_cents),
      'line_items[0][price_data][recurring][interval]': 'month',
      'line_items[0][quantity]': '1',
      'metadata[account_id]': req.account!.id,
      'metadata[plan_code]': plan.code,
      success_url: `${process.env.APP_URL || 'https://auth.s-d.us.ci'}/dashboard?billing=success`,
      cancel_url: `${process.env.APP_URL || 'https://auth.s-d.us.ci'}/dashboard?billing=canceled`,
      customer_email: req.account!.email,
    });

    const stripeRes = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${stripeKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    });
    const session = (await stripeRes.json()) as { url?: string; error?: { message?: string } };
    if (!stripeRes.ok || !session.url) {
      return res.status(502).json({
        error: 'stripe_error',
        message: session.error?.message || 'Unable to create Stripe checkout session.',
      });
    }
    return res.json({ checkoutUrl: session.url });
  });

  return router;
}
