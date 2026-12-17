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
import { syncExpiredTrialAndAutoPay, TRIAL_DURATION_DAYS } from '../billingTrial.ts';
import {
  createGatewayOrder,
  detectGatewayMode,
  generateSafeOrderRef,
  logPaymentEvent,
  parseRupeesToPaise,
  pollGatewayOrderStatus,
  sanitizeIdempotencyKey,
  validateAmountMinor,
} from '../upiGateway.ts';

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
              COALESCE(pc.google_enabled, 1) as google_enabled,
              COALESCE(pc.email_password_enabled, 1) as email_password_enabled,
              COALESCE(pc.github_enabled, 0) as github_enabled,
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
      googleEnabled: z.boolean().optional(),
      emailPasswordEnabled: z.boolean().optional(),
      githubEnabled: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'validation_error', message: parsed.error.issues[0]?.message || 'Invalid project data' });
    }

    // Sync any expired trial before enforcing plan project limit
    await syncExpiredTrialAndAutoPay(db, req.account!.id);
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
    const googleEnabled = parsed.data.googleEnabled ?? true;
    const emailPasswordEnabled = parsed.data.emailPasswordEnabled ?? true;
    const githubEnabled = parsed.data.githubEnabled ?? false;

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
        `INSERT INTO project_credentials (project_id, public_client_id, google_enabled, email_password_enabled, github_enabled, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [projectId, clientId, googleEnabled ? 1 : 0, emailPasswordEnabled ? 1 : 0, githubEnabled ? 1 : 0, now]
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
      metadata: {
        name: parsed.data.name.trim(),
        environment: parsed.data.environment,
        googleEnabled,
        emailPasswordEnabled,
        githubEnabled,
      },
    });

    return res.status(201).json({
      project: {
        id: projectId,
        name: parsed.data.name.trim(),
        slug,
        environment: parsed.data.environment,
        public_client_id: clientId,
        google_enabled: googleEnabled ? 1 : 0,
        email_password_enabled: emailPasswordEnabled ? 1 : 0,
        github_enabled: githubEnabled ? 1 : 0,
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
      googleEnabled: z.boolean().optional(),
      emailPasswordEnabled: z.boolean().optional(),
      githubEnabled: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'validation_error', message: 'Invalid project settings.' });
    }

    const now = new Date().toISOString();
    const hasCredentialUpdates =
      parsed.data.sessionTtlSeconds !== undefined ||
      parsed.data.requireEmailVerification !== undefined ||
      parsed.data.googleEnabled !== undefined ||
      parsed.data.emailPasswordEnabled !== undefined ||
      parsed.data.githubEnabled !== undefined;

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

      if (hasCredentialUpdates) {
        const existingCreds = await queryOne<{ project_id: string }>(
          tx,
          `SELECT project_id FROM project_credentials WHERE project_id = ?`,
          [project.id]
        );
        if (!existingCreds) {
          await executeSql(
            tx,
            `INSERT INTO project_credentials (project_id, public_client_id, updated_at) VALUES (?, ?, ?)`,
            [project.id, `sa_client_${generateOpaqueToken(12)}`, now]
          );
        }
        await executeSql(
          tx,
          `UPDATE project_credentials SET
            session_ttl_seconds = COALESCE(?, session_ttl_seconds),
            require_email_verification = COALESCE(?, require_email_verification),
            google_enabled = COALESCE(?, google_enabled),
            email_password_enabled = COALESCE(?, email_password_enabled),
            github_enabled = COALESCE(?, github_enabled),
            updated_at = ?
           WHERE project_id = ?`,
          [
            parsed.data.sessionTtlSeconds ?? null,
            parsed.data.requireEmailVerification === undefined ? null : parsed.data.requireEmailVerification ? 1 : 0,
            parsed.data.googleEnabled === undefined ? null : parsed.data.googleEnabled ? 1 : 0,
            parsed.data.emailPasswordEnabled === undefined ? null : parsed.data.emailPasswordEnabled ? 1 : 0,
            parsed.data.githubEnabled === undefined ? null : parsed.data.githubEnabled ? 1 : 0,
            now,
            project.id,
          ]
        );
      }
    });

    const updatedCreds = await queryOne<{
      google_enabled: number;
      email_password_enabled: number;
      github_enabled: number;
    }>(
      db,
      `SELECT COALESCE(google_enabled, 1) as google_enabled,
              COALESCE(email_password_enabled, 1) as email_password_enabled,
              COALESCE(github_enabled, 0) as github_enabled
       FROM project_credentials WHERE project_id = ?`,
      [project.id]
    );

    await recordAuditEvent(db, {
      accountId: req.account!.id,
      projectId: project.id,
      actorEmail: req.account!.email,
      action: 'project.updated',
      resourceType: 'project',
      resourceId: project.id,
      ipAddress: getClientIp(req),
      metadata: {
        googleEnabled: Boolean(updatedCreds?.google_enabled ?? 1),
        emailPasswordEnabled: Boolean(updatedCreds?.email_password_enabled ?? 1),
        githubEnabled: Boolean(updatedCreds?.github_enabled ?? 0),
      },
    });

    return res.json({
      updated: true,
      authProviders: {
        google: Boolean(updatedCreds?.google_enabled ?? 1),
        emailPassword: Boolean(updatedCreds?.email_password_enabled ?? 1),
        github: Boolean(updatedCreds?.github_enabled ?? 0),
      },
    });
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
      `SELECT id, email, name, auth_provider, email_verified, status, role, last_login_at, created_at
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

  // Billing & Subscriptions (UPI Gateway + 3-Day Free Trial + Auto-Pay)
  router.get('/billing', async (req, res) => {
    await syncExpiredTrialAndAutoPay(db, req.account!.id);

    let recentlySettledOrder: Record<string, any> | null = null;
    const shouldSync = req.query.sync === '1' || req.query.sync === 'true';
    if (shouldSync) {
      const latestPending = await queryOne<{
        id: string;
        account_id: string;
        order_ref: string;
        gateway_order_id: string | null;
        gateway_order_ref: string | null;
        payment_type: string | null;
        status: string;
        amount_minor: number;
        currency: string;
        plan_code: string;
        transaction_id: string | null;
        checkout_url: string | null;
        verified_at: string | null;
      }>(
        db,
        `SELECT id, account_id, order_ref, gateway_order_id, gateway_order_ref, payment_type, status, amount_minor, currency, plan_code, transaction_id, checkout_url, verified_at
         FROM upi_payment_orders
         WHERE account_id = ? AND gateway_order_id IS NOT NULL AND status IN ('pending', 'pending_verification', 'needs_review')
         ORDER BY created_at DESC LIMIT 1`,
        [req.account!.id]
      );
      if (latestPending) {
        const synced = await syncSingleGatewayOrder(latestPending, getClientIp(req));
        if (synced.justSettled) {
          recentlySettledOrder = synced.order;
        }
      }
      if (!recentlySettledOrder) {
        const recentPaid = await queryOne<Record<string, any>>(
          db,
          `SELECT id, account_id, order_ref, gateway_order_id, gateway_order_ref, payment_type, status, amount_minor, currency, plan_code, transaction_id, checkout_url, verified_at, updated_at
           FROM upi_payment_orders
           WHERE account_id = ? AND status = 'paid' AND verified_at IS NOT NULL
           ORDER BY verified_at DESC LIMIT 1`,
          [req.account!.id]
        );
        if (recentPaid?.verified_at) {
          const ageMs = Date.now() - new Date(recentPaid.verified_at).getTime();
          if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= 10 * 60 * 1000) {
            recentlySettledOrder = recentPaid;
          }
        }
      }
    }

    const plans = await queryAll(db, `SELECT * FROM subscription_plans ORDER BY price_monthly_inr_paise ASC`);
    const current = await queryOne<{
      id: string;
      plan_code: string;
      status: string;
      is_trial: number;
      trial_used: number;
      trial_started_at: string | null;
      trial_ends_at: string | null;
      auto_pay_enabled: number;
      auto_pay_upi_id: string | null;
      auto_pay_mandate_ref: string | null;
      [key: string]: any;
    }>(
      db,
      `SELECT s.*, sp.name as plan_name, sp.price_monthly_cents, sp.price_monthly_inr_paise, sp.project_limit, sp.api_request_limit, sp.storage_limit_bytes
       FROM subscriptions s JOIN subscription_plans sp ON s.plan_code = sp.code WHERE s.account_id = ?`,
      [req.account!.id]
    );
    const history = await queryAll(
      db,
      `SELECT * FROM billing_history WHERE account_id = ? ORDER BY created_at DESC LIMIT 20`,
      [req.account!.id]
    );
    const orders = await queryAll(
      db,
      `SELECT id, plan_code, payment_type, order_ref, gateway_order_id, gateway_order_ref, gateway_mode, description, customer_name, expires_at, error_message, amount_minor, currency, checkout_url, upi_intent_url, status, is_autopay, mandate_ref, transaction_id, verified_at, created_at, updated_at
       FROM upi_payment_orders WHERE account_id = ? ORDER BY created_at DESC LIMIT 20`,
      [req.account!.id]
    );
    const upiKey = process.env.UPI_GATEWAY_API_KEY?.trim() || '';
    const upiConfigured = Boolean(process.env.UPI_GATEWAY_BASE_URL?.trim() && upiKey);
    const gatewayMode = upiConfigured ? detectGatewayMode(upiKey, process.env.UPI_GATEWAY_MODE) : 'unconfigured';
    const trialEligible = Boolean(
      current && !Number(current.trial_used) && !Number(current.is_trial) && current.plan_code === 'free'
    );

    return res.json({
      plans,
      current,
      history,
      orders,
      upiConfigured,
      gatewayMode,
      trialEligible,
      trialDays: TRIAL_DURATION_DAYS,
      recentlySettledOrder,
    });
  });

  async function settleVerifiedUpiOrder(params: {
    order: {
      id: string;
      account_id: string;
      plan_code: string;
      payment_type?: string | null;
      order_ref: string;
      amount_minor: number;
      currency: string;
    };
    verifiedBy: string;
    transactionId?: string | null;
    ipAddress?: string;
  }) {
    const now = new Date().toISOString();
    const durationMs =
      params.order.plan_code === 'prime_1h' ? 60 * 60 * 1000 : 30 * 24 * 3600 * 1000;
    const periodEnd = new Date(Date.now() + durationMs).toISOString();
    const invoiceNumber = `INV-${params.order.order_ref}`;
    const isCustomPayment = params.order.payment_type === 'custom_payment';
    await withTransaction(db, async (tx) => {
      await executeSql(
        tx,
        `UPDATE upi_payment_orders
         SET status = 'paid', transaction_id = COALESCE(?, transaction_id), verified_by = ?, verified_at = ?, updated_at = ?
         WHERE id = ? AND status != 'paid'`,
        [params.transactionId || null, params.verifiedBy, now, now, params.order.id]
      );
      if (!isCustomPayment) {
        await executeSql(
          tx,
          `UPDATE subscriptions
           SET plan_code = ?, status = 'active', is_trial = 0,
               trial_used = CASE WHEN ? = 'prime_1h' THEN trial_used ELSE 1 END,
               current_period_start = ?, current_period_end = ?, payment_provider = 'upi_gateway',
               external_ref = ?, updated_at = ?
           WHERE account_id = ?`,
          [
            params.order.plan_code,
            params.order.plan_code,
            now,
            periodEnd,
            params.order.order_ref,
            now,
            params.order.account_id,
          ]
        );
      }
      await executeSql(
        tx,
        `INSERT OR IGNORE INTO billing_history (id, account_id, plan_code, amount_cents, currency, status, invoice_number, created_at)
         VALUES (?, ?, ?, ?, ?, 'paid', ?, ?)`,
        [
          generateId('bil'),
          params.order.account_id,
          isCustomPayment ? 'custom_payment' : params.order.plan_code,
          params.order.amount_minor,
          params.order.currency,
          invoiceNumber,
          now,
        ]
      );
    });
    await recordAuditEvent(db, {
      accountId: params.order.account_id,
      actorEmail: params.verifiedBy,
      action: 'billing.upi_order_settled',
      resourceType: 'upi_payment_order',
      resourceId: params.order.id,
      ipAddress: params.ipAddress,
      metadata: {
        orderRef: params.order.order_ref,
        paymentType: params.order.payment_type || 'plan_upgrade',
        planCode: params.order.plan_code,
        amountMinor: params.order.amount_minor,
      },
    });
  }

  router.post('/billing/start-trial', async (req, res) => {
    await syncExpiredTrialAndAutoPay(db, req.account!.id);

    const schema = z.object({
      planCode: z.enum(['starter', 'growth', 'business']),
      autoPayEnabled: z.literal(true, {
        message: 'UPI Auto-Pay is required to start the 3-day free trial.',
      }),
      upiId: z
        .string()
        .trim()
        .min(5, 'A valid UPI ID (e.g. name@upi) is required for Auto-Pay on the 3-day free trial.')
        .max(120)
        .refine((val) => /^[a-zA-Z0-9._-]{2,}@[a-zA-Z0-9.-]{2,}$/.test(val), {
          message: 'A valid UPI ID (e.g. name@upi) is required for Auto-Pay on the 3-day free trial.',
        }),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'validation_error',
        message: parsed.error.issues[0]?.message || 'UPI Auto-Pay and a valid UPI ID are required for the 3-day free trial.',
      });
    }

    const currentSub = await queryOne<{
      id: string;
      plan_code: string;
      is_trial: number;
      trial_used: number;
      payment_provider: string | null;
    }>(
      db,
      `SELECT id, plan_code, is_trial, trial_used, payment_provider FROM subscriptions WHERE account_id = ?`,
      [req.account!.id]
    );
    if (!currentSub) {
      return res.status(404).json({ error: 'not_found', message: 'Subscription record not found.' });
    }
    if (Number(currentSub.trial_used) === 1 || Number(currentSub.is_trial) === 1) {
      return res.status(409).json({
        error: 'trial_already_used',
        message: 'Your 3-day free trial has already been used on this account.',
      });
    }
    if (currentSub.plan_code !== 'free' && currentSub.payment_provider === 'upi_gateway') {
      return res.status(409).json({
        error: 'already_subscribed',
        message: 'Your account already has an active paid subscription.',
      });
    }

    const plan = await queryOne<{ code: string; name: string; price_monthly_inr_paise: number }>(
      db,
      `SELECT code, name, price_monthly_inr_paise FROM subscription_plans WHERE code = ?`,
      [parsed.data.planCode]
    );
    if (!plan) return res.status(404).json({ error: 'not_found', message: 'Plan not found.' });

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const trialEndsAt = new Date(nowMs + TRIAL_DURATION_DAYS * 24 * 3600 * 1000).toISOString();
    const upiId = parsed.data.upiId.trim();
    const mandateRef = `MND-${generateOpaqueToken(5).replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8)}`;

    await executeSql(
      db,
      `UPDATE subscriptions
       SET plan_code = ?, status = 'active', is_trial = 1, trial_used = 1, trial_started_at = ?, trial_ends_at = ?,
           auto_pay_enabled = 1, auto_pay_upi_id = ?, auto_pay_mandate_ref = ?,
           current_period_start = ?, current_period_end = ?, payment_provider = 'free_trial', external_ref = ?, updated_at = ?
       WHERE account_id = ?`,
      [
        plan.code,
        nowIso,
        trialEndsAt,
        upiId,
        mandateRef,
        nowIso,
        trialEndsAt,
        mandateRef,
        nowIso,
        req.account!.id,
      ]
    );

    await recordAuditEvent(db, {
      accountId: req.account!.id,
      actorEmail: req.account!.email,
      action: 'billing.trial_started',
      resourceType: 'subscription',
      resourceId: currentSub.id,
      ipAddress: getClientIp(req),
      metadata: {
        planCode: plan.code,
        trialDays: TRIAL_DURATION_DAYS,
        trialEndsAt,
        autoPayEnabled: true,
        mandateRef,
      },
    });

    return res.status(201).json({
      trialStarted: true,
      planCode: plan.code,
      planName: plan.name,
      trialDays: TRIAL_DURATION_DAYS,
      trialEndsAt,
      autoPayEnabled: true,
      upiId,
      mandateRef,
    });
  });

  router.post('/billing/auto-pay', async (req, res) => {
    await syncExpiredTrialAndAutoPay(db, req.account!.id);

    const schema = z.object({
      autoPayEnabled: z.boolean(),
      upiId: z
        .string()
        .trim()
        .max(120)
        .optional()
        .refine((val) => !val || /^[a-zA-Z0-9._-]{2,}@[a-zA-Z0-9.-]{2,}$/.test(val), {
          message: 'Enter a valid UPI ID (e.g. name@upi).',
        }),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'validation_error',
        message: parsed.error.issues[0]?.message || 'Invalid auto-pay configuration.',
      });
    }

    const currentSub = await queryOne<{
      id: string;
      plan_code: string;
      is_trial: number;
      auto_pay_mandate_ref: string | null;
      auto_pay_upi_id: string | null;
    }>(
      db,
      `SELECT id, plan_code, is_trial, auto_pay_mandate_ref, auto_pay_upi_id FROM subscriptions WHERE account_id = ?`,
      [req.account!.id]
    );
    if (!currentSub) {
      return res.status(404).json({ error: 'not_found', message: 'Subscription not found.' });
    }

    if (Number(currentSub.is_trial) === 1 && !parsed.data.autoPayEnabled) {
      return res.status(400).json({
        error: 'autopay_required_for_trial',
        message: 'UPI Auto-Pay is required for the 3-day free trial. Switch to the Free plan to cancel your trial.',
      });
    }

    const nextUpiId = parsed.data.autoPayEnabled
      ? parsed.data.upiId?.trim() || currentSub.auto_pay_upi_id || null
      : null;

    if (parsed.data.autoPayEnabled && !nextUpiId) {
      return res.status(400).json({
        error: 'validation_error',
        message: 'Please provide a valid UPI ID (e.g. name@upi) to enable Auto-Pay.',
      });
    }

    const nowIso = new Date().toISOString();
    const autoPayEnabled = parsed.data.autoPayEnabled ? 1 : 0;
    const mandateRef = parsed.data.autoPayEnabled
      ? currentSub.auto_pay_mandate_ref ||
        `MND-${generateOpaqueToken(5).replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8)}`
      : null;

    await executeSql(
      db,
      `UPDATE subscriptions SET auto_pay_enabled = ?, auto_pay_upi_id = ?, auto_pay_mandate_ref = ?, updated_at = ? WHERE account_id = ?`,
      [autoPayEnabled, nextUpiId, mandateRef, nowIso, req.account!.id]
    );

    await recordAuditEvent(db, {
      accountId: req.account!.id,
      actorEmail: req.account!.email,
      action: parsed.data.autoPayEnabled ? 'billing.autopay_enabled' : 'billing.autopay_disabled',
      resourceType: 'subscription',
      resourceId: currentSub.id,
      ipAddress: getClientIp(req),
      metadata: { planCode: currentSub.plan_code, mandateRef },
    });

    return res.json({
      updated: true,
      autoPayEnabled: Boolean(autoPayEnabled),
      upiId: nextUpiId,
      mandateRef,
    });
  });

  router.post('/billing/change-plan', async (req, res) => {
    const schema = z.object({ planCode: z.enum(['free', 'prime_1h', 'starter', 'growth', 'business']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'validation_error', message: 'Invalid subscription plan.' });
    }
    const plan = await queryOne<{ code: string; price_monthly_inr_paise: number; name: string }>(
      db,
      `SELECT code, price_monthly_inr_paise, name FROM subscription_plans WHERE code = ?`,
      [parsed.data.planCode]
    );
    if (!plan) return res.status(404).json({ error: 'not_found', message: 'Plan not found.' });

    const now = new Date().toISOString();
    // Free tier switch works directly
    if (plan.price_monthly_inr_paise === 0) {
      await executeSql(
        db,
        `UPDATE subscriptions SET plan_code = 'free', status = 'active', is_trial = 0, auto_pay_enabled = 0, auto_pay_mandate_ref = NULL, updated_at = ? WHERE account_id = ?`,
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

    // Paid tiers create a real Sandeep UPI Gateway checkout order — never activates until verified settlement
    const localOrderId = generateId('ord');
    const orderRef = generateSafeOrderRef('SA');
    const clientIdem = sanitizeIdempotencyKey(
      typeof req.body?.idempotencyKey === 'string'
        ? req.body.idempotencyKey
        : typeof req.headers['idempotency-key'] === 'string'
          ? req.headers['idempotency-key']
          : null
    );
    const idempotencyKey = clientIdem || `sa_${localOrderId}`;
    const description =
      plan.code === 'prime_1h'
        ? 'Sandeep Auth Golden Prime (1 Hour Pass)'
        : `Sandeep Auth ${plan.name} Monthly Plan`;
    const customerName = req.account!.name || 'Developer Account';

    logPaymentEvent('payment.creation_initiated', {
      accountId: req.account!.id,
      paymentType: 'plan_upgrade',
      planCode: plan.code,
      amountMinor: plan.price_monthly_inr_paise,
    });

    if (clientIdem) {
      const existing = await queryOne<{
        id: string;
        plan_code: string;
        payment_type: string;
        order_ref: string;
        gateway_order_id: string | null;
        gateway_order_ref: string | null;
        gateway_mode: string | null;
        amount_minor: number;
        currency: string;
        status: string;
        checkout_url: string | null;
        upi_intent_url: string | null;
        expires_at: string | null;
        created_at: string;
        updated_at: string;
      }>(
        db,
        `SELECT id, plan_code, payment_type, order_ref, gateway_order_id, gateway_order_ref, gateway_mode, amount_minor, currency, status, checkout_url, upi_intent_url, expires_at, created_at, updated_at
         FROM upi_payment_orders WHERE idempotency_key = ? AND account_id = ?`,
        [clientIdem, req.account!.id]
      );
      if (existing) {
        if (existing.amount_minor !== plan.price_monthly_inr_paise || existing.plan_code !== plan.code) {
          return res.status(409).json({
            error: 'idempotency_conflict',
            message: 'Idempotency key already used for a different plan or payment amount.',
          });
        }
        return res.status(200).json({
          pendingOrder: {
            id: existing.id,
            orderRef: existing.order_ref,
            gatewayOrderId: existing.gateway_order_id,
            gatewayOrderRef: existing.gateway_order_ref,
            planCode: existing.plan_code,
            paymentType: existing.payment_type,
            amountMinor: existing.amount_minor,
            currency: existing.currency,
            status: existing.status,
            checkoutUrl: existing.checkout_url,
            upiIntentUrl: existing.upi_intent_url,
            expiresAt: existing.expires_at,
            mode: existing.gateway_mode,
          },
          checkoutUrl: existing.checkout_url,
          upiIntentUrl: existing.upi_intent_url,
          idempotentReplay: true,
          paymentWebhookUrl: '/api/webhooks/payments',
          message: `Existing UPI checkout order ${existing.order_ref} returned.`,
        });
      }
    }

    logPaymentEvent('payment.order_id_generated', {
      accountId: req.account!.id,
      localOrderId,
      orderRef,
      amountMinor: plan.price_monthly_inr_paise,
    });

    const gwRes = await createGatewayOrder({
      accountId: req.account!.id,
      localOrderId,
      orderRef,
      idempotencyKey,
      amountMinor: plan.price_monthly_inr_paise,
      description,
      customerName,
      expiresInMinutes: 60,
    });

    if (!gwRes.ok) {
      return res.status(gwRes.httpStatus).json({
        error: gwRes.code,
        message: gwRes.message,
      });
    }

    const gw = gwRes.data;
    const localInitialStatus = gw.status === 'pending_verification' ? 'pending_verification' : 'pending';

    try {
      await executeSql(
        db,
        `INSERT INTO upi_payment_orders
          (id, account_id, plan_code, payment_type, order_ref, gateway_order_id, gateway_order_ref, gateway_mode, description, customer_name, expires_at, idempotency_key, amount_minor, currency, checkout_url, upi_intent_url, status, created_at, updated_at)
         VALUES (?, ?, ?, 'plan_upgrade', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?)`,
        [
          localOrderId,
          req.account!.id,
          plan.code,
          orderRef,
          gw.gatewayOrderId,
          gw.gatewayOrderRef,
          gw.mode,
          description,
          customerName,
          gw.expiresAt,
          idempotencyKey,
          gw.amountMinor,
          gw.checkoutUrl,
          gw.upiIntentUrl,
          localInitialStatus,
          now,
          now,
        ]
      );
      logPaymentEvent('payment.database_saved', {
        accountId: req.account!.id,
        localOrderId,
        orderRef,
        gatewayOrderId: gw.gatewayOrderId,
        gatewayOrderRef: gw.gatewayOrderRef,
        amountMinor: gw.amountMinor,
        status: localInitialStatus,
      });
    } catch (err) {
      logPaymentEvent(
        'payment.creation_failed',
        {
          accountId: req.account!.id,
          localOrderId,
          orderRef,
          gatewayOrderId: gw.gatewayOrderId,
          reason: err instanceof Error ? err.message : 'database_insert_failed',
        },
        'error'
      );
      return res.status(500).json({
        error: 'database_error',
        message: 'Gateway order was created, but saving the payment record failed. Please retry.',
      });
    }

    await recordAuditEvent(db, {
      accountId: req.account!.id,
      actorEmail: req.account!.email,
      action: 'billing.upi_order_created',
      resourceType: 'upi_payment_order',
      resourceId: localOrderId,
      ipAddress: getClientIp(req),
      metadata: {
        orderRef,
        gatewayOrderId: gw.gatewayOrderId,
        gatewayOrderRef: gw.gatewayOrderRef,
        planCode: plan.code,
        amountMinor: gw.amountMinor,
        mode: gw.mode,
      },
    });

    return res.status(gw.idempotentReplay ? 200 : 201).json({
      pendingOrder: {
        id: localOrderId,
        orderRef,
        gatewayOrderId: gw.gatewayOrderId,
        gatewayOrderRef: gw.gatewayOrderRef,
        planCode: plan.code,
        paymentType: 'plan_upgrade',
        amountMinor: gw.amountMinor,
        currency: 'INR',
        status: localInitialStatus,
        checkoutUrl: gw.checkoutUrl,
        upiIntentUrl: gw.upiIntentUrl,
        expiresAt: gw.expiresAt,
        mode: gw.mode,
      },
      checkoutUrl: gw.checkoutUrl,
      upiIntentUrl: gw.upiIntentUrl,
      idempotentReplay: gw.idempotentReplay,
      paymentWebhookUrl: '/api/webhooks/payments',
      message: gw.checkoutUrl
        ? `UPI checkout order ${orderRef}${gw.gatewayOrderRef ? ` (${gw.gatewayOrderRef})` : ''} created. Complete payment on Sandeep UPI Gateway.`
        : `UPI payment order ${orderRef} created in ${gw.mode} mode.`,
    });
  });

  // Create preset or custom INR payment request via Sandeep UPI Gateway ("Pay Now")
  router.post('/billing/payments', async (req, res) => {
    const schema = z.object({
      amountRupees: z.union([z.number(), z.string()]).optional(),
      amountMinor: z.number().optional(),
      description: z.string().trim().max(120).optional(),
      customerName: z.string().trim().max(100).optional(),
      idempotencyKey: z.string().trim().max(100).optional(),
      expiresInMinutes: z.number().int().min(5).max(43200).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'validation_error',
        message: parsed.error.issues[0]?.message || 'Invalid payment request payload.',
      });
    }

    const body = parsed.data;
    if (body.amountMinor !== undefined && body.amountRupees !== undefined) {
      const minorCheck = validateAmountMinor(body.amountMinor);
      const rupeeCheck = parseRupeesToPaise(body.amountRupees);
      if (!minorCheck.ok) {
        return res.status(400).json({ error: 'invalid_amount', message: minorCheck.message });
      }
      if (!rupeeCheck.ok) {
        return res.status(400).json({ error: 'invalid_amount', message: rupeeCheck.message });
      }
      if (minorCheck.amountMinor !== rupeeCheck.amountMinor) {
        return res.status(400).json({
          error: 'amount_mismatch',
          message: 'Provided amountMinor and amountRupees do not match.',
        });
      }
    }

    let amountMinor: number;
    if (body.amountMinor !== undefined) {
      const check = validateAmountMinor(body.amountMinor);
      if (!check.ok) {
        return res.status(400).json({ error: 'invalid_amount', message: check.message });
      }
      amountMinor = check.amountMinor;
    } else if (body.amountRupees !== undefined) {
      const check = parseRupeesToPaise(body.amountRupees);
      if (!check.ok) {
        return res.status(400).json({ error: 'invalid_amount', message: check.message });
      }
      amountMinor = check.amountMinor;
    } else {
      return res.status(400).json({
        error: 'invalid_amount',
        message: 'Provide payment amount in rupees (amountRupees) or paise (amountMinor).',
      });
    }

    const headerIdem =
      typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined;
    const providedIdem = body.idempotencyKey ?? headerIdem;
    if (providedIdem && !sanitizeIdempotencyKey(providedIdem)) {
      return res.status(400).json({
        error: 'invalid_idempotency_key',
        message: 'Idempotency-Key must be 8-100 characters matching [A-Za-z0-9._:-].',
      });
    }
    const sanitizedClientIdem = sanitizeIdempotencyKey(providedIdem);

    if (sanitizedClientIdem) {
      const existing = await queryOne<{
        id: string;
        plan_code: string;
        payment_type: string;
        order_ref: string;
        gateway_order_id: string | null;
        gateway_order_ref: string | null;
        gateway_mode: string | null;
        description: string | null;
        customer_name: string | null;
        expires_at: string | null;
        amount_minor: number;
        currency: string;
        checkout_url: string | null;
        upi_intent_url: string | null;
        status: string;
        created_at: string;
        updated_at: string;
      }>(
        db,
        `SELECT id, plan_code, payment_type, order_ref, gateway_order_id, gateway_order_ref, gateway_mode, description, customer_name, expires_at, amount_minor, currency, checkout_url, upi_intent_url, status, created_at, updated_at
         FROM upi_payment_orders WHERE idempotency_key = ? AND account_id = ?`,
        [sanitizedClientIdem, req.account!.id]
      );
      if (existing) {
        if (existing.amount_minor !== amountMinor) {
          return res.status(409).json({
            error: 'idempotency_conflict',
            message: 'This Idempotency-Key was already used for a different payment amount.',
          });
        }
        return res.status(200).json({
          payment: {
            id: existing.id,
            orderRef: existing.order_ref,
            gatewayOrderId: existing.gateway_order_id,
            gatewayOrderRef: existing.gateway_order_ref,
            customerId: req.account!.id,
            customerName: existing.customer_name,
            description: existing.description,
            amountMinor: existing.amount_minor,
            amountRupees: (existing.amount_minor / 100).toFixed(2),
            currency: existing.currency,
            status: existing.status,
            paymentType: existing.payment_type,
            checkoutUrl: existing.checkout_url,
            upiIntentUrl: existing.upi_intent_url,
            expiresAt: existing.expires_at,
            mode: existing.gateway_mode,
            createdAt: existing.created_at,
            updatedAt: existing.updated_at,
          },
          checkoutUrl: existing.checkout_url,
          upiIntentUrl: existing.upi_intent_url,
          idempotentReplay: true,
          message: `Existing payment order ${existing.order_ref} returned.`,
        });
      }
    }

    const currentSub = await queryOne<{ plan_code: string }>(
      db,
      `SELECT plan_code FROM subscriptions WHERE account_id = ?`,
      [req.account!.id]
    );
    const fkPlanCode = currentSub?.plan_code || 'free';
    const localOrderId = generateId('pay');
    const orderRef = generateSafeOrderRef('SA');
    const idempotencyKey = sanitizedClientIdem || `sa_${localOrderId}`;
    const customerName = body.customerName?.trim() || req.account!.name || 'Customer';
    const description =
      body.description?.trim() || `Sandeep Auth UPI Payment (₹${(amountMinor / 100).toFixed(2)})`;

    logPaymentEvent('payment.creation_initiated', {
      accountId: req.account!.id,
      paymentType: 'custom_payment',
      amountMinor,
    });
    logPaymentEvent('payment.order_id_generated', {
      accountId: req.account!.id,
      localOrderId,
      orderRef,
      amountMinor,
    });

    const gwRes = await createGatewayOrder({
      accountId: req.account!.id,
      localOrderId,
      orderRef,
      idempotencyKey,
      amountMinor,
      description,
      customerName,
      expiresInMinutes: body.expiresInMinutes ?? 60,
    });

    if (!gwRes.ok) {
      return res.status(gwRes.httpStatus).json({
        error: gwRes.code,
        message: gwRes.message,
      });
    }

    const gw = gwRes.data;
    const now = new Date().toISOString();
    const localInitialStatus = gw.status === 'pending_verification' ? 'pending_verification' : 'pending';

    try {
      await executeSql(
        db,
        `INSERT INTO upi_payment_orders
          (id, account_id, plan_code, payment_type, order_ref, gateway_order_id, gateway_order_ref, gateway_mode, description, customer_name, expires_at, idempotency_key, amount_minor, currency, checkout_url, upi_intent_url, status, created_at, updated_at)
         VALUES (?, ?, ?, 'custom_payment', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?)`,
        [
          localOrderId,
          req.account!.id,
          fkPlanCode,
          orderRef,
          gw.gatewayOrderId,
          gw.gatewayOrderRef,
          gw.mode,
          description,
          customerName,
          gw.expiresAt,
          idempotencyKey,
          gw.amountMinor,
          gw.checkoutUrl,
          gw.upiIntentUrl,
          localInitialStatus,
          now,
          now,
        ]
      );
      logPaymentEvent('payment.database_saved', {
        accountId: req.account!.id,
        localOrderId,
        orderRef,
        gatewayOrderId: gw.gatewayOrderId,
        gatewayOrderRef: gw.gatewayOrderRef,
        amountMinor: gw.amountMinor,
        status: localInitialStatus,
      });
    } catch (err) {
      logPaymentEvent(
        'payment.creation_failed',
        {
          accountId: req.account!.id,
          localOrderId,
          orderRef,
          gatewayOrderId: gw.gatewayOrderId,
          reason: err instanceof Error ? err.message : 'database_insert_failed',
        },
        'error'
      );
      return res.status(500).json({
        error: 'database_error',
        message: 'Gateway order created, but failed to persist payment record in database.',
      });
    }

    await recordAuditEvent(db, {
      accountId: req.account!.id,
      actorEmail: req.account!.email,
      action: 'billing.upi_payment_created',
      resourceType: 'upi_payment_order',
      resourceId: localOrderId,
      ipAddress: getClientIp(req),
      metadata: {
        orderRef,
        gatewayOrderId: gw.gatewayOrderId,
        gatewayOrderRef: gw.gatewayOrderRef,
        amountMinor: gw.amountMinor,
        mode: gw.mode,
      },
    });

    return res.status(gw.idempotentReplay ? 200 : 201).json({
      payment: {
        id: localOrderId,
        orderRef,
        gatewayOrderId: gw.gatewayOrderId,
        gatewayOrderRef: gw.gatewayOrderRef,
        customerId: req.account!.id,
        customerName,
        description,
        amountMinor: gw.amountMinor,
        amountRupees: (gw.amountMinor / 100).toFixed(2),
        currency: 'INR',
        status: localInitialStatus,
        paymentType: 'custom_payment',
        checkoutUrl: gw.checkoutUrl,
        upiIntentUrl: gw.upiIntentUrl,
        expiresAt: gw.expiresAt,
        mode: gw.mode,
        createdAt: now,
        updatedAt: now,
      },
      checkoutUrl: gw.checkoutUrl,
      upiIntentUrl: gw.upiIntentUrl,
      idempotentReplay: gw.idempotentReplay,
      paymentWebhookUrl: '/api/webhooks/payments',
      message: gw.checkoutUrl
        ? `Payment request ${orderRef}${gw.gatewayOrderRef ? ` (${gw.gatewayOrderRef})` : ''} created for ₹${(gw.amountMinor / 100).toFixed(2)}.`
        : `Test payment order ${orderRef} created for ₹${(gw.amountMinor / 100).toFixed(2)} (${gw.mode} mode).`,
    });
  });

  // Developer submits UPI Transaction Reference / UTR ID to confirm payment for settlement verification
  router.post('/billing/orders/:orderId/confirm', async (req, res) => {
    const schema = z.object({
      transactionId: z
        .string()
        .trim()
        .min(6, 'Enter a valid UPI Transaction ID / UTR (minimum 6 characters).')
        .max(120),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'validation_error',
        message: parsed.error.issues[0]?.message || 'Valid UPI Transaction ID / UTR is required.',
      });
    }

    const order = await queryOne<{
      id: string;
      account_id: string;
      plan_code: string;
      payment_type: string | null;
      order_ref: string;
      gateway_order_id: string | null;
      amount_minor: number;
      currency: string;
      status: string;
    }>(
      db,
      `SELECT id, account_id, plan_code, payment_type, order_ref, gateway_order_id, amount_minor, currency, status
       FROM upi_payment_orders WHERE id = ? AND account_id = ?`,
      [req.params.orderId, req.account!.id]
    );
    if (!order) {
      return res.status(404).json({ error: 'not_found', message: 'Payment order not found.' });
    }
    if (order.status === 'paid') {
      return res.status(409).json({ error: 'already_paid', message: 'This payment order is already confirmed and paid.' });
    }

    const duplicateUtr = await queryOne<{ id: string }>(
      db,
      `SELECT id FROM upi_payment_orders WHERE transaction_id = ? AND id != ? AND status IN ('paid', 'needs_review')`,
      [parsed.data.transactionId, order.id]
    );
    if (duplicateUtr) {
      return res.status(409).json({
        error: 'duplicate_transaction_id',
        message: 'This UPI Transaction ID / UTR is already associated with another payment order.',
      });
    }

    const nowIso = new Date().toISOString();
    await executeSql(
      db,
      `UPDATE upi_payment_orders SET transaction_id = ?, status = 'needs_review', updated_at = ? WHERE id = ? AND status != 'paid'`,
      [parsed.data.transactionId, nowIso, order.id]
    );

    await recordAuditEvent(db, {
      accountId: req.account!.id,
      actorEmail: req.account!.email,
      action: 'billing.payment_reference_submitted',
      resourceType: 'upi_payment_order',
      resourceId: order.id,
      ipAddress: getClientIp(req),
      metadata: { orderRef: order.order_ref, transactionId: parsed.data.transactionId },
    });

    return res.json({
      submitted: true,
      orderId: order.id,
      orderRef: order.order_ref,
      transactionId: parsed.data.transactionId,
      status: 'needs_review',
      paid: false,
      message: `UPI reference ${parsed.data.transactionId} recorded for ${order.order_ref}. Verification is queued for settlement confirmation.`,
    });
  });

  async function syncSingleGatewayOrder(
    order: {
      id: string;
      account_id: string;
      order_ref: string;
      gateway_order_id: string | null;
      gateway_order_ref: string | null;
      payment_type: string | null;
      status: string;
      amount_minor: number;
      currency: string;
      plan_code: string;
      transaction_id: string | null;
      checkout_url: string | null;
      verified_at: string | null;
    },
    clientIp: string
  ) {
    let justSettled = false;

    if (order.gateway_order_id && order.status !== 'paid') {
      const poll = await pollGatewayOrderStatus(order.gateway_order_id);
      if (poll.ok) {
        const d = poll.data;
        if (d.gatewayOrderRef && !order.gateway_order_ref) {
          await executeSql(
            db,
            `UPDATE upi_payment_orders SET gateway_order_ref = ?, updated_at = ? WHERE id = ?`,
            [d.gatewayOrderRef, new Date().toISOString(), order.id]
          );
          order.gateway_order_ref = d.gatewayOrderRef;
        }

        if (['paid', 'succeeded', 'completed', 'settled'].includes(d.status)) {
          const amountMatches = d.amountMinor === null || d.amountMinor === order.amount_minor;
          if (amountMatches && d.currency === order.currency) {
            await settleVerifiedUpiOrder({
              order,
              verifiedBy: 'upi_gateway_verified',
              transactionId: d.providerTransactionId,
              ipAddress: clientIp,
            });
            order.status = 'paid';
            order.verified_at = d.paidAt || new Date().toISOString();
            if (d.providerTransactionId) order.transaction_id = d.providerTransactionId;
            justSettled = true;
          } else {
            await executeSql(
              db,
              `UPDATE upi_payment_orders SET status = 'needs_review', error_message = ?, updated_at = ? WHERE id = ? AND status != 'paid'`,
              ['Gateway amount or currency mismatch detected during status check.', new Date().toISOString(), order.id]
            );
            order.status = 'needs_review';
          }
        } else if (d.status === 'expired') {
          await executeSql(
            db,
            `UPDATE upi_payment_orders SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ? AND status != 'paid'`,
            ['Order expired on Sandeep UPI Gateway.', new Date().toISOString(), order.id]
          );
          order.status = 'failed';
        } else if (['pending', 'pending_verification', 'needs_review', 'failed'].includes(d.status)) {
          await executeSql(
            db,
            `UPDATE upi_payment_orders SET status = ?, transaction_id = COALESCE(?, transaction_id), updated_at = ? WHERE id = ? AND status != 'paid'`,
            [d.status, d.providerTransactionId, new Date().toISOString(), order.id]
          );
          order.status = d.status;
          if (d.providerTransactionId) order.transaction_id = d.providerTransactionId;
        }
      }
    }

    return { order, justSettled };
  }

  router.get('/billing/orders/by-ref/:orderRef/status', async (req, res) => {
    const ref = String(req.params.orderRef || '').trim();
    if (!ref) {
      return res.status(400).json({ error: 'validation_error', message: 'Order reference is required.' });
    }
    const order = await queryOne<{
      id: string;
      account_id: string;
      order_ref: string;
      gateway_order_id: string | null;
      gateway_order_ref: string | null;
      payment_type: string | null;
      status: string;
      amount_minor: number;
      currency: string;
      plan_code: string;
      transaction_id: string | null;
      checkout_url: string | null;
      verified_at: string | null;
    }>(
      db,
      `SELECT id, account_id, order_ref, gateway_order_id, gateway_order_ref, payment_type, status, amount_minor, currency, plan_code, transaction_id, checkout_url, verified_at
       FROM upi_payment_orders
       WHERE account_id = ? AND (order_ref = ? OR gateway_order_ref = ? OR gateway_order_id = ?)
       ORDER BY created_at DESC LIMIT 1`,
      [req.account!.id, ref, ref, ref]
    );
    if (!order) return res.status(404).json({ error: 'not_found', message: 'Order not found.' });

    const synced = await syncSingleGatewayOrder(order, getClientIp(req));
    return res.json(synced);
  });

  router.get('/billing/orders/:orderId/status', async (req, res) => {
    const order = await queryOne<{
      id: string;
      account_id: string;
      order_ref: string;
      gateway_order_id: string | null;
      gateway_order_ref: string | null;
      payment_type: string | null;
      status: string;
      amount_minor: number;
      currency: string;
      plan_code: string;
      transaction_id: string | null;
      checkout_url: string | null;
      verified_at: string | null;
    }>(
      db,
      `SELECT id, account_id, order_ref, gateway_order_id, gateway_order_ref, payment_type, status, amount_minor, currency, plan_code, transaction_id, checkout_url, verified_at
       FROM upi_payment_orders WHERE id = ? AND account_id = ?`,
      [req.params.orderId, req.account!.id]
    );
    if (!order) return res.status(404).json({ error: 'not_found', message: 'Order not found.' });

    const synced = await syncSingleGatewayOrder(order, getClientIp(req));
    return res.json(synced);
  });

  return router;
}
