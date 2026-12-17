import { Router } from 'express';
import type { Client } from '@libsql/client';
import { z } from 'zod';
import { executeSql, queryAll, queryOne } from '../db.ts';
import { createRateLimiter, generateId, OFFICIAL_DOMAIN } from '../security.ts';
import { isB2Configured } from '../storage.ts';
import { runLowLatencyAuthAssistant, summarizeSecurityEventsLowLatency } from '../gemini.ts';
import { requireAccountAuth } from '../middleware.ts';

export function createPublicRouter(db: Client): Router {
  const router = Router();
  const aiLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 20, keyPrefix: 'ai_assist' });
  const contactLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 10, keyPrefix: 'contact' });

  router.get('/health', async (_req, res) => {
    const start = Date.now();
    await db.execute('SELECT 1;');
    return res.json({
      status: 'operational',
      service: 'Sandeep Auth',
      company: 'Sandeep Developments',
      domain: OFFICIAL_DOMAIN,
      dbLatencyMs: Date.now() - start,
      timestamp: new Date().toISOString(),
    });
  });

  router.get('/status', async (_req, res) => {
    const dbStart = Date.now();
    let dbOk = true;
    try {
      await db.execute('SELECT 1;');
    } catch {
      dbOk = false;
    }
    const dbLatencyMs = Date.now() - dbStart;
    const migrations = await queryAll<{ version: string; applied_at: string }>(
      db,
      `SELECT version, applied_at FROM schema_migrations ORDER BY version DESC`
    );
    const totalReq = await queryOne<{ cnt: number; avgLat: number }>(
      db,
      `SELECT COUNT(*) as cnt, ROUND(AVG(latency_ms), 1) as avgLat FROM auth_requests_log`
    );

    return res.json({
      overall: dbOk ? 'operational' : 'degraded',
      domain: OFFICIAL_DOMAIN,
      components: [
        {
          name: 'Authentication API (/v1/auth)',
          status: dbOk ? 'operational' : 'degraded',
          detail: `Avg recorded latency ${totalReq?.avgLat ?? 0} ms across ${totalReq?.cnt ?? 0} requests`,
        },
        {
          name: 'Turso / libSQL Database',
          status: dbOk ? 'operational' : 'outage',
          detail: `Query ping ${dbLatencyMs} ms (${migrations.length} migrations applied)`,
        },
        {
          name: 'File Vault & Backblaze B2',
          status: 'operational',
          detail: isB2Configured() ? 'Backblaze B2 bucket active' : 'Private server vault active (B2 keys optional)',
        },
        {
          name: 'Transactional Email Delivery',
          status: 'operational',
          detail: 'Gmail Workspace (gmail_workspace) OAuth integration active',
        },
        {
          name: 'Low-Latency AI Developer Assistant',
          status: process.env.GEMINI_API_KEY ? 'operational' : 'degraded',
          detail: 'Powered by Gemini 3.5 Flash Lite',
        },
      ],
      checkedAt: new Date().toISOString(),
    });
  });

  router.get('/plans', async (_req, res) => {
    const plans = await queryAll(db, `SELECT * FROM subscription_plans ORDER BY price_monthly_inr_paise ASC`);
    return res.json({ plans });
  });

  router.get('/projects/:clientId/auth-methods', async (req, res) => {
    const clientId = String(req.params.clientId || '').trim();
    if (!clientId) {
      return res.status(400).json({ error: 'validation_error', message: 'Public client ID is required.' });
    }
    const row = await queryOne<{
      id: string;
      name: string;
      environment: string;
      status: string;
      google_enabled: number | null;
      email_password_enabled: number | null;
      github_enabled: number | null;
    }>(
      db,
      `SELECT p.id, p.name, p.environment, p.status,
              pc.google_enabled, pc.email_password_enabled, pc.github_enabled
       FROM project_credentials pc
       JOIN projects p ON pc.project_id = p.id
       WHERE pc.public_client_id = ? AND p.status != 'deleted'`,
      [clientId]
    );
    if (!row || row.status !== 'active') {
      return res.status(404).json({ error: 'not_found', message: 'Active project not found for client ID.' });
    }
    return res.json({
      projectId: row.id,
      name: row.name,
      environment: row.environment,
      providers: {
        google: row.google_enabled !== 0,
        emailPassword: row.email_password_enabled !== 0,
        github: row.github_enabled === 1,
      },
    });
  });

  router.post('/contact', contactLimiter, async (req, res) => {
    const schema = z.object({
      name: z.string().min(2).max(100),
      email: z.string().email().max(254),
      company: z.string().max(120).optional(),
      subject: z.string().min(3).max(150),
      message: z.string().min(10).max(3000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'validation_error', message: parsed.error.issues[0]?.message || 'Invalid contact form' });
    }
    const id = generateId('cnt');
    await executeSql(
      db,
      `INSERT INTO contact_submissions (id, name, email, company, subject, message, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        parsed.data.name.trim(),
        parsed.data.email.trim().toLowerCase(),
        parsed.data.company?.trim() || null,
        parsed.data.subject.trim(),
        parsed.data.message.trim(),
        new Date().toISOString(),
      ]
    );
    return res.status(201).json({ id, submitted: true, message: 'Message received by Sandeep Developments.' });
  });

  // Low-latency Gemini 3.5 Flash Lite Developer Assistant
  router.post('/ai/assist', aiLimiter, async (req, res) => {
    const schema = z.object({
      prompt: z.string().min(3).max(1500),
      context: z.string().max(2500).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'validation_error', message: 'Please enter a valid question (3-1500 chars).' });
    }
    try {
      const result = await runLowLatencyAuthAssistant(parsed.data);
      return res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'AI assistant request failed.';
      return res.status(502).json({ error: 'ai_error', message });
    }
  });

  // Authenticated security audit log summarizer via Gemini 3.5 Flash Lite
  router.post('/ai/summarize-audit', requireAccountAuth(db), aiLimiter, async (req, res) => {
    const logs = await queryAll<{ action: string; actor_email: string; ip_address: string; created_at: string }>(
      db,
      `SELECT action, actor_email, ip_address, created_at FROM audit_events WHERE account_id = ? ORDER BY created_at DESC LIMIT 25`,
      [req.account!.id]
    );
    if (logs.length === 0) {
      return res.json({
        text: 'No audit events recorded yet for this account. Create a project, generate an API key, or trigger an auth flow to see live insights.',
        model: 'gemini-3.5-flash-lite',
        latencyMs: 0,
      });
    }
    const formatted = logs
      .map((l) => `${l.created_at} | ${l.action} | actor=${l.actor_email} | ip=${l.ip_address || 'n/a'}`)
      .join('\n');
    try {
      const result = await summarizeSecurityEventsLowLatency(formatted);
      return res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Audit summary failed.';
      return res.status(502).json({ error: 'ai_error', message });
    }
  });

  return router;
}
