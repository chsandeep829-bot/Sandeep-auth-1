import { Router, type Request, type Response, type NextFunction } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { Client } from '@libsql/client';
import { z } from 'zod';
import { executeSql, queryAll, queryOne, withTransaction } from '../db.ts';
import {
  createRateLimiter,
  generateId,
  generateOpaqueToken,
  getClientIp,
  hashPassword,
  OFFICIAL_DOMAIN,
  sha256,
  signJwt,
  verifyJwt,
  verifyPassword,
} from '../security.ts';
import { recordAuditEvent, recordAuthRequest } from '../audit.ts';
import { dispatchTransactionalEmail } from '../email.ts';
import { dispatchProjectWebhooks } from '../webhooks.ts';
import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };

function loadFirebaseWebApiKey(): string | null {
  if (firebaseConfig?.apiKey) return firebaseConfig.apiKey;
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(cfgPath)) return null;
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { apiKey?: string };
    return raw.apiKey || null;
  } catch {
    return null;
  }
}

interface ApiKeyContext {
  keyId: string;
  projectId: string;
  ownerId: string;
  permissions: string[];
  allowedDomains: string[];
  redirectUrls: string[];
  sessionTtlSeconds: number;
  requireEmailVerification: boolean;
  googleEnabled: boolean;
  emailPasswordEnabled: boolean;
  githubEnabled: boolean;
}

declare global {
  namespace Express {
    interface Request {
      apiKeyCtx?: ApiKeyContext;
      v1StartTime?: number;
    }
  }
}

export function createV1Router(db: Client): Router {
  const router = Router();
  const v1Limiter = createRateLimiter({ windowMs: 60 * 1000, max: 120, keyPrefix: 'v1_api' });
  router.use(v1Limiter);

  // API key authentication + domain check + telemetry tracking
  router.use(async (req: Request, res: Response, next: NextFunction) => {
    req.v1StartTime = Date.now();
    const rawKey =
      (typeof req.headers['x-sandeep-key'] === 'string' && req.headers['x-sandeep-key'].trim()) ||
      (req.headers.authorization?.startsWith('Bearer sa_live_')
        ? req.headers.authorization.slice('Bearer '.length).trim()
        : '');

    if (!rawKey) {
      return res.status(401).json({
        error: 'missing_api_key',
        message: 'Provide a valid project API key via X-Sandeep-Key header or Authorization: Bearer sa_live_... token.',
      });
    }

    const row = await queryOne<{
      id: string;
      project_id: string;
      owner_id: string;
      permissions_json: string;
      status: string;
      project_status: string;
      allowed_domains_json: string;
      redirect_urls_json: string;
      session_ttl_seconds: number | null;
      require_email_verification: number | null;
      google_enabled: number | null;
      email_password_enabled: number | null;
      github_enabled: number | null;
    }>(
      db,
      `SELECT ak.id, ak.project_id, p.owner_id, ak.permissions_json, ak.status, p.status as project_status,
              p.allowed_domains_json, p.redirect_urls_json, pc.session_ttl_seconds, pc.require_email_verification,
              pc.google_enabled, pc.email_password_enabled, pc.github_enabled
       FROM api_keys ak
       JOIN projects p ON ak.project_id = p.id
       LEFT JOIN project_credentials pc ON p.id = pc.project_id
       WHERE ak.key_hash = ?`,
      [sha256(rawKey)]
    );

    if (!row || row.status !== 'active' || row.project_status !== 'active') {
      return res.status(401).json({
        error: 'invalid_api_key',
        message: 'Project API key is invalid, revoked, or belongs to a paused project.',
      });
    }

    let permissions: string[] = [];
    let allowedDomains: string[] = [];
    let redirectUrls: string[] = [];
    try {
      permissions = JSON.parse(row.permissions_json) as string[];
      allowedDomains = JSON.parse(row.allowed_domains_json) as string[];
      redirectUrls = JSON.parse(row.redirect_urls_json) as string[];
    } catch {
      permissions = [];
    }

    // Optional Origin domain check if configured strictly on project
    const originHeader = req.headers.origin;
    if (originHeader && allowedDomains.length > 0 && !allowedDomains.includes('*')) {
      const originHost = (() => {
        try {
          return new URL(originHeader).hostname.toLowerCase();
        } catch {
          return '';
        }
      })();
      const isLocalPreview =
        originHost === 'localhost' ||
        originHost === '127.0.0.1' ||
        originHost.endsWith('.run.app') ||
        originHost === 'auth.s-d.us.ci';
      const domainAllowed =
        isLocalPreview ||
        allowedDomains.some((d) => {
          const clean = d.replace(/^https?:\/\//, '').toLowerCase();
          return originHost === clean || originHost.endsWith(`.${clean}`);
        });
      if (!domainAllowed) {
        return res.status(403).json({
          error: 'origin_not_allowed',
          message: `Origin "${originHeader}" is not listed in this project's allowed domains.`,
        });
      }
    }

    req.apiKeyCtx = {
      keyId: row.id,
      projectId: row.project_id,
      ownerId: row.owner_id,
      permissions,
      allowedDomains,
      redirectUrls,
      sessionTtlSeconds: row.session_ttl_seconds || 3600,
      requireEmailVerification: row.require_email_verification !== 0,
      googleEnabled: row.google_enabled !== 0,
      emailPasswordEnabled: row.email_password_enabled !== 0,
      githubEnabled: row.github_enabled === 1,
    };

    const now = new Date().toISOString();
    executeSql(db, `UPDATE api_keys SET request_count = request_count + 1, last_used_at = ? WHERE id = ?`, [
      now,
      row.id,
    ]).catch(() => {});

    res.on('finish', () => {
      const latencyMs = Date.now() - (req.v1StartTime || Date.now());
      recordAuthRequest(db, {
        projectId: row.project_id,
        apiKeyId: row.id,
        endpoint: `/v1${req.path}`,
        method: req.method,
        statusCode: res.statusCode,
        success: res.statusCode >= 200 && res.statusCode < 400,
        latencyMs,
        ipAddress: getClientIp(req),
      }).catch(() => {});
    });

    return next();
  });

  function requirePerm(perm: string) {
    return (req: Request, res: Response, next: NextFunction) => {
      if (!req.apiKeyCtx?.permissions.includes(perm)) {
        return res.status(403).json({
          error: 'insufficient_scope',
          message: `API key lacks required permission "${perm}".`,
        });
      }
      return next();
    };
  }

  function validateRedirectUrl(ctx: ApiKeyContext, url?: string): boolean {
    if (!url) return true;
    if (ctx.redirectUrls.length === 0) return true;
    return ctx.redirectUrls.some((allowed) => url.startsWith(allowed));
  }

  // GET /v1/auth/providers — returns enabled authentication providers for this project
  router.get('/auth/providers', requirePerm('auth:read'), async (req, res) => {
    const ctx = req.apiKeyCtx!;
    return res.json({
      projectId: ctx.projectId,
      providers: {
        google: ctx.googleEnabled,
        emailPassword: ctx.emailPasswordEnabled,
        github: ctx.githubEnabled,
      },
      requireEmailVerification: ctx.requireEmailVerification,
    });
  });

  // POST /v1/auth/register
  router.post('/auth/register', requirePerm('auth:write'), async (req, res) => {
    const ctx = req.apiKeyCtx!;
    if (!ctx.emailPasswordEnabled) {
      return res.status(403).json({
        error: 'auth_method_disabled',
        message: 'Email and password sign-in is disabled for this project.',
      });
    }
    const schema = z.object({
      email: z.string().email().max(254),
      password: z.string().min(8).max(128),
      name: z.string().min(1).max(100),
      redirectUrl: z.string().url().optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'validation_error', message: parsed.error.issues[0]?.message || 'Invalid payload' });
    }
    if (!validateRedirectUrl(ctx, parsed.data.redirectUrl)) {
      return res.status(400).json({ error: 'invalid_redirect_url', message: 'Redirect URL is not allowlisted for this project.' });
    }

    const email = parsed.data.email.trim().toLowerCase();
    const existing = await queryOne<{ id: string }>(
      db,
      `SELECT id FROM project_users WHERE project_id = ? AND email = ?`,
      [ctx.projectId, email]
    );
    if (existing) {
      return res.status(409).json({ error: 'user_exists', message: 'A user with this email already exists in this project.' });
    }

    const userId = generateId('usr');
    const now = new Date().toISOString();
    const verifyToken = generateOpaqueToken(24);
    await withTransaction(db, async (tx) => {
      await executeSql(
        tx,
        `INSERT INTO project_users (id, project_id, email, name, password_hash, email_verified, status, role, metadata_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, 'active', 'user', ?, ?, ?)`,
        [
          userId,
          ctx.projectId,
          email,
          parsed.data.name.trim(),
          hashPassword(parsed.data.password),
          JSON.stringify(parsed.data.metadata || {}),
          now,
          now,
        ]
      );

      await executeSql(
        tx,
        `INSERT INTO project_action_tokens (id, project_id, project_user_id, type, token_hash, expires_at, created_at)
         VALUES (?, ?, ?, 'verify_email', ?, ?, ?)`,
        [generateId('ptok'), ctx.projectId, userId, sha256(verifyToken), new Date(Date.now() + 30 * 60 * 1000).toISOString(), now]
      );
    });

    const emailRes = await dispatchTransactionalEmail(db, {
      accountId: ctx.ownerId,
      projectId: ctx.projectId,
      recipientEmail: email,
      recipientName: parsed.data.name.trim(),
      templateType: 'verify_email',
      actionUrl: parsed.data.redirectUrl || `${OFFICIAL_DOMAIN}/verify-email?token=${encodeURIComponent(verifyToken)}`,
    });

    await dispatchProjectWebhooks(db, {
      projectId: ctx.projectId,
      eventType: 'user.registered',
      data: { userId, email, name: parsed.data.name.trim() },
    });

    return res.status(201).json({
      user: {
        id: userId,
        email,
        name: parsed.data.name.trim(),
        emailVerified: false,
        role: 'user',
        createdAt: now,
      },
      emailDelivery: emailRes,
    });
  });

  // POST /v1/auth/verify-email
  router.post('/auth/verify-email', requirePerm('auth:write'), async (req, res) => {
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (!token) return res.status(400).json({ error: 'validation_error', message: 'Verification token required.' });
    const ctx = req.apiKeyCtx!;

    const row = await queryOne<{ id: string; project_user_id: string; expires_at: string; used_at: string | null }>(
      db,
      `SELECT id, project_user_id, expires_at, used_at FROM project_action_tokens
       WHERE project_id = ? AND token_hash = ? AND type = 'verify_email'`,
      [ctx.projectId, sha256(token)]
    );
    if (!row || row.used_at || new Date(row.expires_at).getTime() <= Date.now()) {
      return res.status(400).json({ error: 'invalid_token', message: 'Verification token is invalid or expired.' });
    }
    const now = new Date().toISOString();
    await withTransaction(db, async (tx) => {
      await executeSql(tx, `UPDATE project_action_tokens SET used_at = ? WHERE id = ?`, [now, row.id]);
      await executeSql(tx, `UPDATE project_users SET email_verified = 1, updated_at = ? WHERE id = ?`, [
        now,
        row.project_user_id,
      ]);
    });
    await dispatchProjectWebhooks(db, {
      projectId: ctx.projectId,
      eventType: 'user.verified',
      data: { userId: row.project_user_id },
    });
    return res.json({ verified: true });
  });

  // POST /v1/auth/login
  router.post('/auth/login', requirePerm('auth:write'), async (req, res) => {
    const ctx = req.apiKeyCtx!;
    if (!ctx.emailPasswordEnabled) {
      return res.status(403).json({
        error: 'auth_method_disabled',
        message: 'Email and password sign-in is disabled for this project.',
      });
    }
    const schema = z.object({ email: z.string().email(), password: z.string().min(1) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'validation_error', message: 'Valid email and password required.' });
    }
    const email = parsed.data.email.trim().toLowerCase();

    const user = await queryOne<{
      id: string;
      email: string;
      name: string;
      password_hash: string;
      email_verified: number;
      status: string;
      role: string;
    }>(db, `SELECT id, email, name, password_hash, email_verified, status, role FROM project_users WHERE project_id = ? AND email = ?`, [
      ctx.projectId,
      email,
    ]);

    if (!user || !verifyPassword(parsed.data.password, user.password_hash)) {
      return res.status(401).json({ error: 'invalid_credentials', message: 'Invalid email or password.' });
    }
    if (user.status !== 'active') {
      return res.status(403).json({ error: 'user_disabled', message: 'User account is disabled.' });
    }
    if (ctx.requireEmailVerification && !user.email_verified) {
      return res.status(403).json({ error: 'email_not_verified', message: 'Please verify your email address before signing in.' });
    }

    const sessionId = generateId('pses');
    const accessToken = signJwt(
      { sub: user.id, email: user.email, role: user.role, sid: sessionId, typ: 'project_user', pid: ctx.projectId },
      ctx.sessionTtlSeconds
    );
    const refreshToken = generateOpaqueToken(36);
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();

    await withTransaction(db, async (tx) => {
      await executeSql(
        tx,
        `INSERT INTO project_sessions (id, project_id, project_user_id, token_hash, refresh_token_hash, ip_address, user_agent, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          sessionId,
          ctx.projectId,
          user.id,
          sha256(accessToken),
          sha256(refreshToken),
          getClientIp(req),
          String(req.headers['user-agent'] || 'SDK').slice(0, 200),
          expiresAt,
          now,
        ]
      );
      await executeSql(tx, `UPDATE project_users SET last_login_at = ?, updated_at = ? WHERE id = ?`, [now, now, user.id]);
    });

    await dispatchProjectWebhooks(db, {
      projectId: ctx.projectId,
      eventType: 'user.signed_in',
      data: { userId: user.id, email: user.email, sessionId },
    });

    return res.json({
      accessToken,
      refreshToken,
      expiresIn: ctx.sessionTtlSeconds,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        emailVerified: Boolean(user.email_verified),
        role: user.role,
      },
    });
  });

  // POST /v1/auth/oauth — verifies Google or GitHub OAuth token when that provider is enabled on the project
  router.post('/auth/oauth', requirePerm('auth:write'), async (req, res) => {
    const ctx = req.apiKeyCtx!;
    const schema = z
      .object({
        provider: z.enum(['google', 'github']),
        accessToken: z.string().min(10).optional(),
        idToken: z.string().min(10).optional(),
        firebaseIdToken: z.string().min(10).optional(),
      })
      .refine((d) => Boolean(d.accessToken || d.idToken || d.firebaseIdToken), {
        message: 'OAuth accessToken or idToken is required.',
      });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'validation_error', message: parsed.error.issues[0]?.message || 'Invalid OAuth payload.' });
    }

    const { provider } = parsed.data;
    if (provider === 'google' && !ctx.googleEnabled) {
      return res.status(403).json({
        error: 'auth_method_disabled',
        message: 'Google Sign-In is disabled for this project.',
      });
    }
    if (provider === 'github' && !ctx.githubEnabled) {
      return res.status(403).json({
        error: 'auth_method_disabled',
        message: 'GitHub Sign-In is disabled for this project.',
      });
    }

    let profileEmail = '';
    let profileName = '';
    let profileEmailVerified = false;

    try {
      if (provider === 'google') {
        if (parsed.data.accessToken) {
          const resp = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
            headers: { Authorization: `Bearer ${parsed.data.accessToken}` },
          });
          if (!resp.ok) {
            return res.status(401).json({ error: 'invalid_oauth_token', message: 'Failed to verify Google access token.' });
          }
          const info = (await resp.json()) as { email?: string; email_verified?: boolean; name?: string };
          profileEmail = info.email || '';
          profileName = info.name || '';
          profileEmailVerified = Boolean(info.email_verified);
        } else if (parsed.data.idToken) {
          const resp = await fetch(
            `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(parsed.data.idToken)}`
          );
          if (!resp.ok) {
            return res.status(401).json({ error: 'invalid_oauth_token', message: 'Failed to verify Google ID token.' });
          }
          const info = (await resp.json()) as { email?: string; email_verified?: boolean | string; name?: string };
          profileEmail = info.email || '';
          profileName = info.name || '';
          profileEmailVerified = info.email_verified === true || info.email_verified === 'true';
        } else if (parsed.data.firebaseIdToken) {
          const firebaseApiKey = loadFirebaseWebApiKey();
          if (!firebaseApiKey) {
            return res.status(503).json({ error: 'oauth_unavailable', message: 'Firebase configuration missing.' });
          }
          const resp = await fetch(
            `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseApiKey)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ idToken: parsed.data.firebaseIdToken }),
            }
          );
          if (!resp.ok) {
            return res.status(401).json({ error: 'invalid_oauth_token', message: 'Failed to verify Firebase Google token.' });
          }
          const lookup = (await resp.json()) as {
            users?: Array<{ email?: string; emailVerified?: boolean; displayName?: string }>;
          };
          const u = lookup.users?.[0];
          profileEmail = u?.email || '';
          profileName = u?.displayName || '';
          profileEmailVerified = Boolean(u?.emailVerified);
        }
      } else {
        if (!parsed.data.accessToken) {
          return res.status(400).json({ error: 'validation_error', message: 'GitHub accessToken is required.' });
        }
        const ghResp = await fetch('https://api.github.com/user', {
          headers: {
            Authorization: `Bearer ${parsed.data.accessToken}`,
            Accept: 'application/vnd.github+json',
            'User-Agent': 'Sandeep-Auth',
          },
        });
        if (!ghResp.ok) {
          return res.status(401).json({ error: 'invalid_oauth_token', message: 'Failed to verify GitHub access token.' });
        }
        const ghUser = (await ghResp.json()) as { email?: string | null; name?: string | null; login?: string };
        profileName = ghUser.name || ghUser.login || '';
        if (ghUser.email) {
          profileEmail = ghUser.email;
          profileEmailVerified = true;
        } else {
          const emailsResp = await fetch('https://api.github.com/user/emails', {
            headers: {
              Authorization: `Bearer ${parsed.data.accessToken}`,
              Accept: 'application/vnd.github+json',
              'User-Agent': 'Sandeep-Auth',
            },
          });
          if (emailsResp.ok) {
            const emails = (await emailsResp.json()) as Array<{ email: string; primary?: boolean; verified?: boolean }>;
            const preferred = emails.find((e) => e.primary && e.verified) || emails.find((e) => e.verified) || emails[0];
            if (preferred?.email) {
              profileEmail = preferred.email;
              profileEmailVerified = Boolean(preferred.verified);
            }
          }
        }
      }
    } catch {
      return res.status(502).json({ error: 'oauth_verification_failed', message: `Could not reach ${provider} identity endpoint.` });
    }

    if (!profileEmail) {
      return res.status(400).json({ error: 'missing_email', message: `${provider} account did not provide an email address.` });
    }

    const email = profileEmail.trim().toLowerCase();
    const displayName = (profileName || email.split('@')[0]).trim();
    const now = new Date().toISOString();

    let user = await queryOne<{
      id: string;
      email: string;
      name: string;
      email_verified: number;
      status: string;
      role: string;
    }>(
      db,
      `SELECT id, email, name, email_verified, status, role FROM project_users WHERE project_id = ? AND email = ?`,
      [ctx.projectId, email]
    );

    let isNewUser = false;
    if (!user) {
      isNewUser = true;
      const userId = generateId('usr');
      await executeSql(
        db,
        `INSERT INTO project_users (id, project_id, email, name, password_hash, auth_provider, email_verified, status, role, metadata_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 'user', '{}', ?, ?)`,
        [
          userId,
          ctx.projectId,
          email,
          displayName,
          `!oauth:${generateOpaqueToken(16)}`,
          provider,
          profileEmailVerified ? 1 : 0,
          now,
          now,
        ]
      );
      user = {
        id: userId,
        email,
        name: displayName,
        email_verified: profileEmailVerified ? 1 : 0,
        status: 'active',
        role: 'user',
      };
    }

    if (user.status !== 'active') {
      return res.status(403).json({ error: 'user_disabled', message: 'User account is disabled.' });
    }

    const sessionId = generateId('pses');
    const accessToken = signJwt(
      { sub: user.id, email: user.email, role: user.role, sid: sessionId, typ: 'project_user', pid: ctx.projectId },
      ctx.sessionTtlSeconds
    );
    const refreshToken = generateOpaqueToken(36);
    const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();

    await withTransaction(db, async (tx) => {
      await executeSql(
        tx,
        `INSERT INTO project_sessions (id, project_id, project_user_id, token_hash, refresh_token_hash, ip_address, user_agent, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          sessionId,
          ctx.projectId,
          user!.id,
          sha256(accessToken),
          sha256(refreshToken),
          getClientIp(req),
          String(req.headers['user-agent'] || 'SDK').slice(0, 200),
          expiresAt,
          now,
        ]
      );
      await executeSql(
        tx,
        `UPDATE project_users SET last_login_at = ?, email_verified = CASE WHEN email_verified = 0 AND ? = 1 THEN 1 ELSE email_verified END, updated_at = ? WHERE id = ?`,
        [now, profileEmailVerified ? 1 : 0, now, user!.id]
      );
    });

    if (isNewUser) {
      await dispatchProjectWebhooks(db, {
        projectId: ctx.projectId,
        eventType: 'user.registered',
        data: { userId: user.id, email: user.email, name: user.name, provider },
      });
    }
    await dispatchProjectWebhooks(db, {
      projectId: ctx.projectId,
      eventType: 'user.signed_in',
      data: { userId: user.id, email: user.email, sessionId, provider },
    });

    return res.json({
      accessToken,
      refreshToken,
      expiresIn: ctx.sessionTtlSeconds,
      provider,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        emailVerified: Boolean(user.email_verified || profileEmailVerified),
        role: user.role,
      },
    });
  });

  // POST /v1/auth/refresh
  router.post('/auth/refresh', requirePerm('auth:write'), async (req, res) => {
    const refreshToken = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken.trim() : '';
    if (!refreshToken) return res.status(400).json({ error: 'validation_error', message: 'refreshToken required.' });
    const ctx = req.apiKeyCtx!;

    const session = await queryOne<{
      id: string;
      project_user_id: string;
      expires_at: string;
      revoked_at: string | null;
    }>(
      db,
      `SELECT id, project_user_id, expires_at, revoked_at FROM project_sessions
       WHERE project_id = ? AND refresh_token_hash = ?`,
      [ctx.projectId, sha256(refreshToken)]
    );
    if (!session || session.revoked_at || new Date(session.expires_at).getTime() <= Date.now()) {
      return res.status(401).json({ error: 'invalid_refresh_token', message: 'Refresh token is invalid or expired.' });
    }
    const user = await queryOne<{ id: string; email: string; role: string; status: string }>(
      db,
      `SELECT id, email, role, status FROM project_users WHERE id = ? AND project_id = ?`,
      [session.project_user_id, ctx.projectId]
    );
    if (!user || user.status !== 'active') {
      return res.status(403).json({ error: 'user_disabled', message: 'User unavailable.' });
    }
    const nextAccessToken = signJwt(
      { sub: user.id, email: user.email, role: user.role, sid: session.id, typ: 'project_user', pid: ctx.projectId },
      ctx.sessionTtlSeconds
    );
    const nextRefreshToken = generateOpaqueToken(36);
    await executeSql(
      db,
      `UPDATE project_sessions SET token_hash = ?, refresh_token_hash = ? WHERE id = ?`,
      [sha256(nextAccessToken), sha256(nextRefreshToken), session.id]
    );
    return res.json({ accessToken: nextAccessToken, refreshToken: nextRefreshToken, expiresIn: ctx.sessionTtlSeconds });
  });

  // POST /v1/auth/logout
  router.post('/auth/logout', requirePerm('auth:write'), async (req, res) => {
    const userToken = typeof req.body?.accessToken === 'string' ? req.body.accessToken.trim() : '';
    const payload = userToken ? verifyJwt(userToken) : null;
    if (!payload || payload.typ !== 'project_user' || payload.pid !== req.apiKeyCtx!.projectId) {
      return res.status(401).json({ error: 'invalid_user_token', message: 'Valid user accessToken required.' });
    }
    await executeSql(db, `UPDATE project_sessions SET revoked_at = ? WHERE id = ? AND project_id = ?`, [
      new Date().toISOString(),
      payload.sid,
      req.apiKeyCtx!.projectId,
    ]);
    return res.json({ loggedOut: true });
  });

  // POST /v1/auth/forgot-password
  router.post('/auth/forgot-password', requirePerm('auth:write'), async (req, res) => {
    const ctx = req.apiKeyCtx!;
    if (!ctx.emailPasswordEnabled) {
      return res.status(403).json({
        error: 'auth_method_disabled',
        message: 'Email and password sign-in is disabled for this project.',
      });
    }
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!email) return res.status(400).json({ error: 'validation_error', message: 'Email required.' });
    const user = await queryOne<{ id: string; name: string }>(
      db,
      `SELECT id, name FROM project_users WHERE project_id = ? AND email = ? AND status = 'active'`,
      [ctx.projectId, email]
    );
    if (user) {
      const token = generateOpaqueToken(24);
      const now = new Date().toISOString();
      await executeSql(
        db,
        `INSERT INTO project_action_tokens (id, project_id, project_user_id, type, token_hash, expires_at, created_at)
         VALUES (?, ?, ?, 'reset_password', ?, ?, ?)`,
        [generateId('ptok'), ctx.projectId, user.id, sha256(token), new Date(Date.now() + 15 * 60 * 1000).toISOString(), now]
      );
      await dispatchTransactionalEmail(db, {
        accountId: ctx.ownerId,
        projectId: ctx.projectId,
        recipientEmail: email,
        recipientName: user.name,
        templateType: 'reset_password',
        actionUrl: `${OFFICIAL_DOMAIN}/forgot-password?token=${encodeURIComponent(token)}`,
      });
    }
    return res.json({ message: 'If the user exists, reset instructions were queued for email delivery.' });
  });

  // POST /v1/auth/reset-password
  router.post('/auth/reset-password', requirePerm('auth:write'), async (req, res) => {
    const ctx = req.apiKeyCtx!;
    if (!ctx.emailPasswordEnabled) {
      return res.status(403).json({
        error: 'auth_method_disabled',
        message: 'Email and password sign-in is disabled for this project.',
      });
    }
    const schema = z.object({ token: z.string().min(8), newPassword: z.string().min(8).max(128) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'validation_error', message: 'Valid token and password required.' });
    const row = await queryOne<{ id: string; project_user_id: string; expires_at: string; used_at: string | null }>(
      db,
      `SELECT id, project_user_id, expires_at, used_at FROM project_action_tokens
       WHERE project_id = ? AND token_hash = ? AND type = 'reset_password'`,
      [ctx.projectId, sha256(parsed.data.token)]
    );
    if (!row || row.used_at || new Date(row.expires_at).getTime() <= Date.now()) {
      return res.status(400).json({ error: 'invalid_token', message: 'Reset token invalid or expired.' });
    }
    const now = new Date().toISOString();
    await withTransaction(db, async (tx) => {
      await executeSql(tx, `UPDATE project_action_tokens SET used_at = ? WHERE id = ?`, [now, row.id]);
      await executeSql(tx, `UPDATE project_users SET password_hash = ?, updated_at = ? WHERE id = ?`, [
        hashPassword(parsed.data.newPassword),
        now,
        row.project_user_id,
      ]);
      await executeSql(tx, `UPDATE project_sessions SET revoked_at = ? WHERE project_user_id = ? AND revoked_at IS NULL`, [
        now,
        row.project_user_id,
      ]);
    });
    return res.json({ reset: true });
  });

  // GET /v1/auth/me (validates end-user token passed via X-User-Token header)
  router.get('/auth/me', requirePerm('auth:read'), async (req, res) => {
    const userToken = typeof req.headers['x-user-token'] === 'string' ? req.headers['x-user-token'].trim() : '';
    const payload = userToken ? verifyJwt(userToken) : null;
    if (!payload || payload.typ !== 'project_user' || payload.pid !== req.apiKeyCtx!.projectId) {
      return res.status(401).json({ error: 'invalid_user_token', message: 'Provide a valid end-user token via X-User-Token.' });
    }
    const session = await queryOne<{ revoked_at: string | null }>(
      db,
      `SELECT revoked_at FROM project_sessions WHERE id = ? AND project_id = ? AND token_hash = ?`,
      [payload.sid, req.apiKeyCtx!.projectId, sha256(userToken)]
    );
    if (!session || session.revoked_at) {
      return res.status(401).json({ error: 'session_revoked', message: 'End-user session revoked.' });
    }
    const user = await queryOne<{ id: string; email: string; name: string; email_verified: number; role: string; metadata_json: string }>(
      db,
      `SELECT id, email, name, email_verified, role, metadata_json FROM project_users WHERE id = ? AND project_id = ?`,
      [payload.sub, req.apiKeyCtx!.projectId]
    );
    if (!user) return res.status(404).json({ error: 'not_found', message: 'User not found.' });
    return res.json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        emailVerified: Boolean(user.email_verified),
        role: user.role,
        metadata: JSON.parse(user.metadata_json || '{}'),
      },
    });
  });

  // PATCH /v1/auth/me
  router.patch('/auth/me', requirePerm('auth:write'), async (req, res) => {
    const userToken = typeof req.headers['x-user-token'] === 'string' ? req.headers['x-user-token'].trim() : '';
    const payload = userToken ? verifyJwt(userToken) : null;
    if (!payload || payload.typ !== 'project_user' || payload.pid !== req.apiKeyCtx!.projectId) {
      return res.status(401).json({ error: 'invalid_user_token', message: 'Provide a valid end-user token via X-User-Token.' });
    }
    const schema = z.object({
      name: z.string().min(1).max(100).optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'validation_error', message: 'Invalid update payload.' });
    await executeSql(
      db,
      `UPDATE project_users SET name = COALESCE(?, name), metadata_json = COALESCE(?, metadata_json), updated_at = ?
       WHERE id = ? AND project_id = ?`,
      [
        parsed.data.name?.trim() ?? null,
        parsed.data.metadata ? JSON.stringify(parsed.data.metadata) : null,
        new Date().toISOString(),
        payload.sub,
        req.apiKeyCtx!.projectId,
      ]
    );
    return res.json({ updated: true });
  });

  // GET /v1/projects
  router.get('/projects', requirePerm('projects:read'), async (req, res) => {
    const project = await queryOne(
      db,
      `SELECT id, name, slug, environment, status, allowed_domains_json, redirect_urls_json, created_at
       FROM projects WHERE id = ?`,
      [req.apiKeyCtx!.projectId]
    );
    return res.json({ project });
  });

  // GET /v1/keys
  router.get('/keys', requirePerm('projects:read'), async (req, res) => {
    const keys = await queryAll(
      db,
      `SELECT id, name, key_prefix, permissions_json, status, request_count, last_used_at, created_at
       FROM api_keys WHERE project_id = ?`,
      [req.apiKeyCtx!.projectId]
    );
    return res.json({ keys });
  });

  // GET /v1/analytics
  router.get('/analytics', requirePerm('analytics:read'), async (req, res) => {
    const summary = await queryOne(
      db,
      `SELECT COUNT(*) as totalRequests,
              SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END) as successfulRequests,
              SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END) as failedRequests,
              ROUND(AVG(latency_ms), 1) as avgLatencyMs
       FROM auth_requests_log WHERE project_id = ?`,
      [req.apiKeyCtx!.projectId]
    );
    await recordAuditEvent(db, {
      accountId: req.apiKeyCtx!.ownerId,
      projectId: req.apiKeyCtx!.projectId,
      actorEmail: `api_key:${req.apiKeyCtx!.keyId}`,
      action: 'v1.analytics_queried',
      resourceType: 'analytics',
      ipAddress: getClientIp(req),
    });
    return res.json({ projectId: req.apiKeyCtx!.projectId, summary });
  });

  return router;
}
