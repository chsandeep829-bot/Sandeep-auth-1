import { Router } from 'express';
import type { Client } from '@libsql/client';
import { z } from 'zod';
import { executeSql, queryAll, queryOne } from '../db.ts';
import { requireAccountAuth, requirePlatformAdmin } from '../middleware.ts';
import { recordAuditEvent } from '../audit.ts';
import { getClientIp, isAllowlistedAdminEmail } from '../security.ts';

export function createAdminRouter(db: Client): Router {
  const router = Router();
  router.use(requireAccountAuth(db), requirePlatformAdmin);

  router.get('/overview', async (_req, res) => {
    const accounts = await queryOne<{ total: number; active: number; suspended: number }>(
      db,
      `SELECT COUNT(*) as total,
              SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) as active,
              SUM(CASE WHEN status = 'suspended' THEN 1 ELSE 0 END) as suspended
       FROM accounts WHERE status != 'deleted'`
    );
    const projects = await queryOne<{ total: number; active: number }>(
      db,
      `SELECT COUNT(*) as total, SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) as active
       FROM projects WHERE status != 'deleted'`
    );
    const endUsers = await queryOne<{ total: number }>(db, `SELECT COUNT(*) as total FROM project_users`);
    const requests = await queryOne<{ total: number; failed: number }>(
      db,
      `SELECT COUNT(*) as total, SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END) as failed FROM auth_requests_log`
    );
    const emails = await queryOne<{ total: number; sent: number }>(
      db,
      `SELECT COUNT(*) as total, SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) as sent FROM email_delivery_logs`
    );

    return res.json({
      stats: {
        totalAccounts: Number(accounts?.total || 0),
        activeAccounts: Number(accounts?.active || 0),
        suspendedAccounts: Number(accounts?.suspended || 0),
        totalProjects: Number(projects?.total || 0),
        activeProjects: Number(projects?.active || 0),
        totalEndUsers: Number(endUsers?.total || 0),
        totalAuthRequests: Number(requests?.total || 0),
        failedAuthRequests: Number(requests?.failed || 0),
        totalEmails: Number(emails?.total || 0),
        sentEmails: Number(emails?.sent || 0),
      },
    });
  });

  router.get('/users', async (_req, res) => {
    const users = await queryAll(
      db,
      `SELECT a.id, a.email, a.name, a.role, a.status, a.email_verified, a.auth_provider, a.last_login_at, a.created_at,
              s.plan_code,
              (SELECT COUNT(*) FROM projects p WHERE p.owner_id = a.id AND p.status != 'deleted') as project_count
       FROM accounts a
       LEFT JOIN subscriptions s ON a.id = s.account_id
       WHERE a.status != 'deleted'
       ORDER BY a.created_at DESC LIMIT 100`
    );
    return res.json({ users });
  });

  router.patch('/users/:accountId', async (req, res) => {
    const schema = z.object({
      status: z.enum(['active', 'suspended']),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'validation_error', message: 'Valid account status required.' });
    }
    const target = await queryOne<{ id: string; email: string }>(
      db,
      `SELECT id, email FROM accounts WHERE id = ?`,
      [req.params.accountId]
    );
    if (!target) return res.status(404).json({ error: 'not_found', message: 'Account not found.' });
    if (isAllowlistedAdminEmail(target.email) && parsed.data.status === 'suspended') {
      return res.status(400).json({ error: 'cannot_suspend_owner', message: 'Platform owner account cannot be suspended.' });
    }
    const now = new Date().toISOString();
    await executeSql(db, `UPDATE accounts SET status = ?, updated_at = ? WHERE id = ?`, [
      parsed.data.status,
      now,
      target.id,
    ]);
    if (parsed.data.status === 'suspended') {
      await executeSql(db, `UPDATE account_sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL`, [
        now,
        target.id,
      ]);
    }
    await recordAuditEvent(db, {
      accountId: req.account!.id,
      actorEmail: req.account!.email,
      action: `admin.account_${parsed.data.status}`,
      resourceType: 'account',
      resourceId: target.id,
      ipAddress: getClientIp(req),
      metadata: { targetEmail: target.email },
    });
    return res.json({ updated: true });
  });

  router.get('/projects', async (_req, res) => {
    const projects = await queryAll(
      db,
      `SELECT p.id, p.name, p.slug, p.environment, p.status, p.created_at, a.email as owner_email,
              (SELECT COUNT(*) FROM project_users pu WHERE pu.project_id = p.id) as user_count,
              (SELECT COUNT(*) FROM auth_requests_log r WHERE r.project_id = p.id) as request_count
       FROM projects p
       JOIN accounts a ON p.owner_id = a.id
       WHERE p.status != 'deleted'
       ORDER BY p.created_at DESC LIMIT 100`
    );
    return res.json({ projects });
  });

  router.patch('/projects/:projectId', async (req, res) => {
    const schema = z.object({ status: z.enum(['active', 'paused']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'validation_error', message: 'Valid status required.' });
    await executeSql(db, `UPDATE projects SET status = ?, updated_at = ? WHERE id = ?`, [
      parsed.data.status,
      new Date().toISOString(),
      req.params.projectId,
    ]);
    await recordAuditEvent(db, {
      accountId: req.account!.id,
      projectId: req.params.projectId,
      actorEmail: req.account!.email,
      action: `admin.project_${parsed.data.status}`,
      resourceType: 'project',
      resourceId: req.params.projectId,
      ipAddress: getClientIp(req),
    });
    return res.json({ updated: true });
  });

  router.get('/audit-events', async (_req, res) => {
    const events = await queryAll(
      db,
      `SELECT id, account_id, project_id, actor_email, action, resource_type, resource_id, ip_address, metadata_json, created_at
       FROM audit_events ORDER BY created_at DESC LIMIT 100`
    );
    return res.json({ events });
  });

  router.get('/settings', async (_req, res) => {
    const settings = await queryAll(db, `SELECT key, value_json, updated_by, updated_at FROM platform_settings`);
    const plans = await queryAll(db, `SELECT * FROM subscription_plans ORDER BY price_monthly_cents ASC`);
    return res.json({ settings, plans });
  });

  router.patch('/settings', async (req, res) => {
    const schema = z.object({
      registrationEnabled: z.boolean().optional(),
      maintenanceEnabled: z.boolean().optional(),
      maintenanceMessage: z.string().max(240).optional(),
      requestsPerMinute: z.number().int().min(10).max(5000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'validation_error', message: 'Invalid settings.' });
    const now = new Date().toISOString();
    if (parsed.data.registrationEnabled !== undefined) {
      await executeSql(
        db,
        `UPDATE platform_settings SET value_json = ?, updated_by = ?, updated_at = ? WHERE key = 'registration_enabled'`,
        [JSON.stringify({ enabled: parsed.data.registrationEnabled }), req.account!.email, now]
      );
    }
    if (parsed.data.maintenanceEnabled !== undefined) {
      await executeSql(
        db,
        `UPDATE platform_settings SET value_json = ?, updated_by = ?, updated_at = ? WHERE key = 'maintenance_mode'`,
        [
          JSON.stringify({ enabled: parsed.data.maintenanceEnabled, message: parsed.data.maintenanceMessage || '' }),
          req.account!.email,
          now,
        ]
      );
    }
    if (parsed.data.requestsPerMinute !== undefined) {
      await executeSql(
        db,
        `UPDATE platform_settings SET value_json = ?, updated_by = ?, updated_at = ? WHERE key = 'default_rate_limit_rpm'`,
        [JSON.stringify({ requestsPerMinute: parsed.data.requestsPerMinute }), req.account!.email, now]
      );
    }
    await recordAuditEvent(db, {
      accountId: req.account!.id,
      actorEmail: req.account!.email,
      action: 'admin.settings_updated',
      resourceType: 'platform_settings',
      ipAddress: getClientIp(req),
      metadata: parsed.data,
    });
    return res.json({ updated: true });
  });

  return router;
}
