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
  isAllowlistedAdminEmail,
  OFFICIAL_DOMAIN,
  sha256,
  signJwt,
  verifyPassword,
} from '../security.ts';
import { recordAuditEvent } from '../audit.ts';
import { dispatchTransactionalEmail } from '../email.ts';
import { requireAccountAuth } from '../middleware.ts';
import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };

function asyncRoute(fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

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

const registerSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(8).max(128),
  name: z.string().min(2).max(100),
  gmailAccessToken: z.string().optional(),
  rememberMe: z.boolean().optional(),
});

const loginSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(128),
  rememberMe: z.boolean().optional(),
});

const googleAuthSchema = z
  .object({
    accessToken: z.string().min(10).optional(),
    idToken: z.string().min(10).optional(),
    firebaseIdToken: z.string().min(10).optional(),
    rememberMe: z.boolean().optional(),
  })
  .refine((data) => Boolean(data.accessToken || data.idToken || data.firebaseIdToken), {
    message: 'Google access token or ID token is required.',
  });

const REFRESH_COOKIE_NAME = 'sa_refresh';
const SESSION_DURATION_MS = 30 * 24 * 3600 * 1000;

function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  if (!cookieHeader) return {};
  const out: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function isHttpsRequest(req: import('express').Request): boolean {
  const xfProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return req.secure || xfProto === 'https';
}

function setRefreshCookie(req: import('express').Request, res: import('express').Response, refreshToken: string) {
  const securePart = isHttpsRequest(req) ? '; SameSite=None; Secure' : '; SameSite=Lax';
  res.setHeader(
    'Set-Cookie',
    `${REFRESH_COOKIE_NAME}=${encodeURIComponent(refreshToken)}; Path=/api/account; HttpOnly; Max-Age=${Math.floor(SESSION_DURATION_MS / 1000)}${securePart}`
  );
}

function clearRefreshCookie(req: import('express').Request, res: import('express').Response) {
  const securePart = isHttpsRequest(req) ? '; SameSite=None; Secure' : '; SameSite=Lax';
  res.setHeader(
    'Set-Cookie',
    `${REFRESH_COOKIE_NAME}=; Path=/api/account; HttpOnly; Max-Age=0${securePart}`
  );
}

export function createAccountRouter(db: Client): Router {
  const router = Router();
  const authLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 30, keyPrefix: 'acct_auth' });

  async function issueAccountSession(
    account: { id: string; email: string; role: string },
    req: import('express').Request
  ) {
    const sessionId = generateId('ses');
    const refreshToken = generateOpaqueToken(36);
    const effectiveRole = account.role === 'admin' && isAllowlistedAdminEmail(account.email) ? 'admin' : 'developer';
    const accessToken = signJwt(
      {
        sub: account.id,
        email: account.email,
        role: effectiveRole,
        sid: sessionId,
        typ: 'account',
      },
      3600
    );
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + SESSION_DURATION_MS).toISOString();

    await executeSql(
      db,
      `INSERT INTO account_sessions (id, account_id, token_hash, refresh_token_hash, user_agent, ip_address, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        sessionId,
        account.id,
        sha256(accessToken),
        sha256(refreshToken),
        String(req.headers['user-agent'] || 'Unknown').slice(0, 240),
        getClientIp(req),
        expiresAt,
        now,
      ]
    );

    return { accessToken, refreshToken, sessionId, expiresAt };
  }

  router.post('/register', authLimiter, asyncRoute(async (req, res) => {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'validation_error', message: parsed.error.issues[0]?.message || 'Invalid input' });
    }

    const regSetting = await queryOne<{ value_json: string }>(
      db,
      `SELECT value_json FROM platform_settings WHERE key = 'registration_enabled'`
    );
    if (regSetting) {
      const cfg = JSON.parse(regSetting.value_json) as { enabled: boolean };
      if (!cfg.enabled) {
        return res.status(403).json({ error: 'registration_disabled', message: 'New registrations are currently paused by the platform administrator.' });
      }
    }

    const email = parsed.data.email.trim().toLowerCase();
    const existing = await queryOne<{ id: string }>(db, `SELECT id FROM accounts WHERE email = ?`, [email]);
    if (existing) {
      return res.status(409).json({ error: 'email_exists', message: 'An account with this email already exists.' });
    }

    const accountId = generateId('acc');
    const now = new Date().toISOString();
    const role = isAllowlistedAdminEmail(email) ? 'admin' : 'developer';
    const passwordHash = hashPassword(parsed.data.password);

    const verifyToken = generateOpaqueToken(24);
    const periodEnd = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();

    await withTransaction(db, async (tx) => {
      await executeSql(
        tx,
        `INSERT INTO accounts (id, email, name, password_hash, auth_provider, role, status, email_verified, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'password', ?, 'active', 0, ?, ?)`,
        [accountId, email, parsed.data.name.trim(), passwordHash, role, now, now]
      );

      await executeSql(
        tx,
        `INSERT INTO user_preferences (account_id, theme, email_notifications, security_alerts, updated_at) VALUES (?, 'dark', 1, 1, ?)`,
        [accountId, now]
      );

      await executeSql(
        tx,
        `INSERT INTO subscriptions (id, account_id, plan_code, status, current_period_start, current_period_end, updated_at)
         VALUES (?, ?, 'free', 'active', ?, ?, ?)`,
        [generateId('sub'), accountId, now, periodEnd, now]
      );

      await executeSql(
        tx,
        `INSERT INTO action_tokens (id, account_id, type, token_hash, expires_at, created_at)
         VALUES (?, ?, 'verify_email', ?, ?, ?)`,
        [generateId('tok'), accountId, sha256(verifyToken), new Date(Date.now() + 30 * 60 * 1000).toISOString(), now]
      );
    });

    const verifyUrl = `${OFFICIAL_DOMAIN}/verify-email?token=${encodeURIComponent(verifyToken)}`;
    const emailResult = await dispatchTransactionalEmail(db, {
      accountId,
      recipientEmail: email,
      recipientName: parsed.data.name.trim(),
      templateType: 'verify_email',
      actionUrl: verifyUrl,
      gmailAccessToken: parsed.data.gmailAccessToken,
    });

    await recordAuditEvent(db, {
      accountId,
      actorEmail: email,
      action: 'account.registered',
      resourceType: 'account',
      resourceId: accountId,
      ipAddress: getClientIp(req),
      metadata: { role, emailDelivered: emailResult.delivered },
    });

    const session = await issueAccountSession({ id: accountId, email, role }, req);
    if (parsed.data.rememberMe !== false) {
      setRefreshCookie(req, res, session.refreshToken);
    }

    return res.status(201).json({
      account: {
        id: accountId,
        email,
        name: parsed.data.name.trim(),
        role,
        emailVerified: false,
      },
      ...session,
      emailDelivery: emailResult,
    });
  }));

  router.post('/login', authLimiter, asyncRoute(async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'validation_error', message: 'Valid email and password are required.' });
    }

    const email = parsed.data.email.trim().toLowerCase();
    const account = await queryOne<{
      id: string;
      email: string;
      name: string;
      password_hash: string | null;
      role: string;
      status: string;
      email_verified: number;
    }>(db, `SELECT id, email, name, password_hash, role, status, email_verified FROM accounts WHERE email = ?`, [email]);

    if (!account || !verifyPassword(parsed.data.password, account.password_hash)) {
      return res.status(401).json({ error: 'invalid_credentials', message: 'Invalid email or password.' });
    }

    if (account.status !== 'active') {
      return res.status(403).json({ error: 'account_suspended', message: 'This account has been suspended or deleted.' });
    }

    const now = new Date().toISOString();
    const effectiveRole = isAllowlistedAdminEmail(account.email) ? 'admin' : 'developer';
    await executeSql(db, `UPDATE accounts SET last_login_at = ?, role = ?, updated_at = ? WHERE id = ?`, [
      now,
      effectiveRole,
      now,
      account.id,
    ]);

    const session = await issueAccountSession({ id: account.id, email: account.email, role: effectiveRole }, req);
    if (parsed.data.rememberMe !== false) {
      setRefreshCookie(req, res, session.refreshToken);
    }

    await recordAuditEvent(db, {
      accountId: account.id,
      actorEmail: account.email,
      action: 'account.login',
      resourceType: 'session',
      resourceId: session.sessionId,
      ipAddress: getClientIp(req),
    });

    return res.json({
      account: {
        id: account.id,
        email: account.email,
        name: account.name,
        role: effectiveRole,
        emailVerified: Boolean(account.email_verified),
      },
      ...session,
    });
  }));

  // Google Workspace / Firebase OAuth sign-in verified server-side against Google identity endpoints
  router.post('/google-auth', authLimiter, asyncRoute(async (req, res) => {
    const parsed = googleAuthSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'validation_error', message: 'Google access token is required.' });
    }

    let googleProfile: { email?: string; email_verified?: boolean | string; name?: string } | null = null;
    let lastVerifyStatus: 401 | 502 | 503 = 401;
    let lastVerifyMessage = 'Failed to verify Google session token.';
    let reachedEndpoint = false;

    // Try each supplied Google credential in order (accessToken -> idToken -> firebaseIdToken)
    if (!googleProfile && parsed.data.accessToken) {
      try {
        const resp = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { Authorization: `Bearer ${parsed.data.accessToken}` },
        });
        reachedEndpoint = true;
        if (resp.ok) {
          const info = (await resp.json()) as { email?: string; email_verified?: boolean; name?: string };
          if (info.email) {
            googleProfile = info;
          }
        } else {
          lastVerifyStatus = 401;
          lastVerifyMessage = 'Failed to verify Google session token.';
        }
      } catch {
        lastVerifyStatus = 502;
        lastVerifyMessage = 'Could not reach Google identity endpoint.';
      }
    }

    if (!googleProfile && parsed.data.idToken) {
      try {
        const resp = await fetch(
          `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(parsed.data.idToken)}`
        );
        reachedEndpoint = true;
        if (resp.ok) {
          const info = (await resp.json()) as {
            email?: string;
            email_verified?: boolean | string;
            name?: string;
          };
          if (info.email) {
            googleProfile = {
              email: info.email,
              email_verified: info.email_verified === true || info.email_verified === 'true',
              name: info.name,
            };
          }
        } else {
          lastVerifyStatus = 401;
          lastVerifyMessage = 'Failed to verify Google ID token.';
        }
      } catch {
        lastVerifyStatus = 502;
        lastVerifyMessage = 'Could not reach Google identity endpoint.';
      }
    }

    if (!googleProfile && parsed.data.firebaseIdToken) {
      const firebaseApiKey = loadFirebaseWebApiKey();
      if (!firebaseApiKey) {
        if (!reachedEndpoint) {
          return res.status(503).json({ error: 'google_auth_unavailable', message: 'Firebase client configuration missing.' });
        }
      } else {
        try {
          const resp = await fetch(
            `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseApiKey)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ idToken: parsed.data.firebaseIdToken }),
            }
          );
          reachedEndpoint = true;
          if (resp.ok) {
            const lookup = (await resp.json()) as {
              users?: Array<{ email?: string; emailVerified?: boolean; displayName?: string }>;
            };
            const u = lookup.users?.[0];
            if (u?.email) {
              googleProfile = {
                email: u.email,
                email_verified: Boolean(u.emailVerified),
                name: u.displayName,
              };
            }
          } else {
            lastVerifyStatus = 401;
            lastVerifyMessage = 'Failed to verify Firebase Google token.';
          }
        } catch {
          lastVerifyStatus = 502;
          lastVerifyMessage = 'Could not reach Google identity endpoint.';
        }
      }
    }

    if (!googleProfile) {
      return res.status(lastVerifyStatus).json({
        error: lastVerifyStatus === 502 ? 'google_verification_failed' : 'invalid_google_token',
        message: lastVerifyMessage,
      });
    }

    if (!googleProfile.email) {
      return res.status(400).json({ error: 'missing_email', message: 'Google profile did not include an email address.' });
    }

    const email = googleProfile.email.trim().toLowerCase();
    const displayName = (googleProfile.name || email.split('@')[0]).trim();
    const role = isAllowlistedAdminEmail(email) ? 'admin' : 'developer';
    const now = new Date().toISOString();

    let account = await queryOne<{
      id: string;
      email: string;
      name: string;
      role: string;
      status: string;
      email_verified: number;
    }>(db, `SELECT id, email, name, role, status, email_verified FROM accounts WHERE email = ?`, [email]);

    if (!account) {
      const accountId = generateId('acc');
      const periodEnd = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
      const verifiedInt = googleProfile.email_verified ? 1 : 0;

      try {
        await withTransaction(db, async (tx) => {
          await executeSql(
            tx,
            `INSERT INTO accounts (id, email, name, password_hash, auth_provider, role, status, email_verified, last_login_at, created_at, updated_at)
             VALUES (?, ?, ?, NULL, 'google', ?, 'active', ?, ?, ?, ?)`,
            [accountId, email, displayName, role, verifiedInt, now, now, now]
          );
          await executeSql(
            tx,
            `INSERT OR IGNORE INTO user_preferences (account_id, theme, email_notifications, security_alerts, updated_at) VALUES (?, 'dark', 1, 1, ?)`,
            [accountId, now]
          );
          await executeSql(
            tx,
            `INSERT OR IGNORE INTO subscriptions (id, account_id, plan_code, status, current_period_start, current_period_end, updated_at)
             VALUES (?, ?, 'free', 'active', ?, ?, ?)`,
            [generateId('sub'), accountId, now, periodEnd, now]
          );
        });
      } catch (txErr) {
        // Fallback if remote stateless HTTP/Worker transport rejects interactive transaction or hits race
        const existingAfterRace = await queryOne<{
          id: string;
          email: string;
          name: string;
          role: string;
          status: string;
          email_verified: number;
        }>(db, `SELECT id, email, name, role, status, email_verified FROM accounts WHERE email = ?`, [email]);
        if (existingAfterRace) {
          account = existingAfterRace;
        } else {
          await executeSql(
            db,
            `INSERT OR IGNORE INTO accounts (id, email, name, password_hash, auth_provider, role, status, email_verified, last_login_at, created_at, updated_at)
             VALUES (?, ?, ?, NULL, 'google', ?, 'active', ?, ?, ?, ?)`,
            [accountId, email, displayName, role, verifiedInt, now, now, now]
          );
          await executeSql(
            db,
            `INSERT OR IGNORE INTO user_preferences (account_id, theme, email_notifications, security_alerts, updated_at) VALUES (?, 'dark', 1, 1, ?)`,
            [accountId, now]
          );
          await executeSql(
            db,
            `INSERT OR IGNORE INTO subscriptions (id, account_id, plan_code, status, current_period_start, current_period_end, updated_at)
             VALUES (?, ?, 'free', 'active', ?, ?, ?)`,
            [generateId('sub'), accountId, now, periodEnd, now]
          );
          if (!txErr) {
            // noop
          }
        }
      }

      if (!account) {
        account = {
          id: accountId,
          email,
          name: displayName,
          role,
          status: 'active',
          email_verified: verifiedInt,
        };
      }
    }

    if (account.status !== 'active') {
      return res.status(403).json({ error: 'account_suspended', message: 'This account has been suspended.' });
    }

    await executeSql(
      db,
      `UPDATE accounts
       SET last_login_at = ?,
           role = ?,
           email_verified = CASE WHEN email_verified = 1 OR ? = 1 THEN 1 ELSE 0 END,
           updated_at = ?
       WHERE id = ?`,
      [now, role, googleProfile.email_verified ? 1 : 0, now, account.id]
    );

    const session = await issueAccountSession({ id: account.id, email: account.email, role }, req);
    if (parsed.data.rememberMe !== false) {
      setRefreshCookie(req, res, session.refreshToken);
    }

    await recordAuditEvent(db, {
      accountId: account.id,
      actorEmail: account.email,
      action: 'account.google_login',
      resourceType: 'session',
      resourceId: session.sessionId,
      ipAddress: getClientIp(req),
      metadata: { role },
    }).catch(() => {});

    return res.json({
      account: {
        id: account.id,
        email: account.email,
        name: account.name,
        role,
        emailVerified: Boolean(account.email_verified || googleProfile.email_verified),
      },
      ...session,
    });
  }));

  router.post('/refresh', asyncRoute(async (req, res) => {
    const cookies = parseCookieHeader(req.headers.cookie);
    const bodyToken = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken.trim() : '';
    const refreshToken = bodyToken || cookies[REFRESH_COOKIE_NAME] || '';
    if (!refreshToken) {
      return res.status(401).json({ error: 'no_refresh_token', message: 'Refresh token is required.' });
    }
    const session = await queryOne<{
      id: string;
      account_id: string;
      expires_at: string;
      revoked_at: string | null;
    }>(db, `SELECT id, account_id, expires_at, revoked_at FROM account_sessions WHERE refresh_token_hash = ?`, [
      sha256(refreshToken),
    ]);
    if (!session || session.revoked_at || new Date(session.expires_at).getTime() <= Date.now()) {
      clearRefreshCookie(req, res);
      return res.status(401).json({ error: 'invalid_refresh_token', message: 'Refresh token is invalid or expired.' });
    }
    const account = await queryOne<{
      id: string;
      email: string;
      name: string;
      role: string;
      status: string;
      email_verified: number;
    }>(
      db,
      `SELECT id, email, name, role, status, email_verified FROM accounts WHERE id = ?`,
      [session.account_id]
    );
    if (!account || account.status !== 'active') {
      clearRefreshCookie(req, res);
      return res.status(403).json({ error: 'account_unavailable', message: 'Account unavailable.' });
    }
    const effectiveRole = isAllowlistedAdminEmail(account.email) ? 'admin' : 'developer';
    const nextAccessToken = signJwt(
      { sub: account.id, email: account.email, role: effectiveRole, sid: session.id, typ: 'account' },
      3600
    );
    const nextRefresh = generateOpaqueToken(36);
    const nextExpiresAt = new Date(Date.now() + SESSION_DURATION_MS).toISOString();
    await executeSql(
      db,
      `UPDATE account_sessions SET token_hash = ?, refresh_token_hash = ?, expires_at = ? WHERE id = ?`,
      [sha256(nextAccessToken), sha256(nextRefresh), nextExpiresAt, session.id]
    );
    setRefreshCookie(req, res, nextRefresh);
    return res.json({
      accessToken: nextAccessToken,
      refreshToken: nextRefresh,
      sessionId: session.id,
      expiresAt: nextExpiresAt,
      account: {
        id: account.id,
        email: account.email,
        name: account.name,
        role: effectiveRole,
        emailVerified: Boolean(account.email_verified),
      },
    });
  }));

  router.post('/verify-email', async (req, res) => {
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (!token) {
      return res.status(400).json({ error: 'validation_error', message: 'Verification token is required.' });
    }
    const row = await queryOne<{ id: string; account_id: string; expires_at: string; used_at: string | null }>(
      db,
      `SELECT id, account_id, expires_at, used_at FROM action_tokens WHERE token_hash = ? AND type = 'verify_email'`,
      [sha256(token)]
    );
    if (!row || row.used_at || new Date(row.expires_at).getTime() <= Date.now()) {
      return res.status(400).json({ error: 'invalid_token', message: 'Verification link is invalid or expired.' });
    }
    const now = new Date().toISOString();
    await withTransaction(db, async (tx) => {
      await executeSql(tx, `UPDATE action_tokens SET used_at = ? WHERE id = ?`, [now, row.id]);
      await executeSql(tx, `UPDATE accounts SET email_verified = 1, updated_at = ? WHERE id = ?`, [now, row.account_id]);
    });
    const acct = await queryOne<{ email: string }>(db, `SELECT email FROM accounts WHERE id = ?`, [row.account_id]);
    await recordAuditEvent(db, {
      accountId: row.account_id,
      actorEmail: acct?.email || 'unknown',
      action: 'account.email_verified',
      resourceType: 'account',
      resourceId: row.account_id,
      ipAddress: getClientIp(req),
    });
    return res.json({ verified: true, message: 'Email address verified successfully.' });
  });

  router.post('/forgot-password', authLimiter, async (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const gmailAccessToken = typeof req.body?.gmailAccessToken === 'string' ? req.body.gmailAccessToken : undefined;
    if (!email) {
      return res.status(400).json({ error: 'validation_error', message: 'Email is required.' });
    }
    const account = await queryOne<{ id: string; name: string; status: string }>(
      db,
      `SELECT id, name, status FROM accounts WHERE email = ?`,
      [email]
    );
    if (account && account.status === 'active') {
      const resetToken = generateOpaqueToken(24);
      const now = new Date().toISOString();
      await executeSql(
        db,
        `INSERT INTO action_tokens (id, account_id, type, token_hash, expires_at, created_at)
         VALUES (?, ?, 'reset_password', ?, ?, ?)`,
        [generateId('tok'), account.id, sha256(resetToken), new Date(Date.now() + 15 * 60 * 1000).toISOString(), now]
      );
      const resetUrl = `${OFFICIAL_DOMAIN}/forgot-password?token=${encodeURIComponent(resetToken)}`;
      await dispatchTransactionalEmail(db, {
        accountId: account.id,
        recipientEmail: email,
        recipientName: account.name,
        templateType: 'reset_password',
        actionUrl: resetUrl,
        gmailAccessToken,
      });
      await recordAuditEvent(db, {
        accountId: account.id,
        actorEmail: email,
        action: 'account.password_reset_requested',
        resourceType: 'account',
        resourceId: account.id,
        ipAddress: getClientIp(req),
      });
    }
    return res.json({
      message: 'If an active account matches that email, password reset instructions have been queued for email delivery.',
    });
  });

  router.post('/reset-password', authLimiter, async (req, res) => {
    const schema = z.object({ token: z.string().min(8), newPassword: z.string().min(8).max(128) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'validation_error', message: 'Valid token and password (min 8 chars) required.' });
    }
    const row = await queryOne<{ id: string; account_id: string; expires_at: string; used_at: string | null }>(
      db,
      `SELECT id, account_id, expires_at, used_at FROM action_tokens WHERE token_hash = ? AND type = 'reset_password'`,
      [sha256(parsed.data.token)]
    );
    if (!row || row.used_at || new Date(row.expires_at).getTime() <= Date.now()) {
      return res.status(400).json({ error: 'invalid_token', message: 'Reset token is invalid or expired.' });
    }
    const now = new Date().toISOString();
    await withTransaction(db, async (tx) => {
      await executeSql(tx, `UPDATE action_tokens SET used_at = ? WHERE id = ?`, [now, row.id]);
      await executeSql(tx, `UPDATE accounts SET password_hash = ?, updated_at = ? WHERE id = ?`, [
        hashPassword(parsed.data.newPassword),
        now,
        row.account_id,
      ]);
      await executeSql(tx, `UPDATE account_sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL`, [
        now,
        row.account_id,
      ]);
    });
    const acct = await queryOne<{ email: string }>(db, `SELECT email FROM accounts WHERE id = ?`, [row.account_id]);
    await recordAuditEvent(db, {
      accountId: row.account_id,
      actorEmail: acct?.email || 'unknown',
      action: 'account.password_reset_completed',
      resourceType: 'account',
      resourceId: row.account_id,
      ipAddress: getClientIp(req),
    });
    return res.json({ reset: true, message: 'Password updated and existing sessions revoked.' });
  });

  // Protected account management endpoints
  router.use(requireAccountAuth(db));

  router.post('/logout', async (req, res) => {
    const now = new Date().toISOString();
    await executeSql(db, `UPDATE account_sessions SET revoked_at = ? WHERE id = ?`, [now, req.account!.sessionId]);
    clearRefreshCookie(req, res);
    await recordAuditEvent(db, {
      accountId: req.account!.id,
      actorEmail: req.account!.email,
      action: 'account.logout',
      resourceType: 'session',
      resourceId: req.account!.sessionId,
      ipAddress: getClientIp(req),
    });
    return res.json({ loggedOut: true });
  });

  router.get('/me', async (req, res) => {
    const prefs = await queryOne<{ theme: string; email_notifications: number; security_alerts: number }>(
      db,
      `SELECT theme, email_notifications, security_alerts FROM user_preferences WHERE account_id = ?`,
      [req.account!.id]
    );
    const sub = await queryOne<{
      plan_code: string;
      status: string;
      current_period_end: string;
      name: string;
      project_limit: number;
      monthly_mau_limit: number;
      api_request_limit: number;
      storage_limit_bytes: number;
    }>(
      db,
      `SELECT s.plan_code, s.status, s.current_period_end, p.name, p.project_limit, p.monthly_mau_limit, p.api_request_limit, p.storage_limit_bytes
       FROM subscriptions s JOIN subscription_plans p ON s.plan_code = p.code WHERE s.account_id = ?`,
      [req.account!.id]
    );
    return res.json({
      account: {
        id: req.account!.id,
        email: req.account!.email,
        name: req.account!.name,
        role: req.account!.role,
        emailVerified: Boolean(req.account!.email_verified),
      },
      preferences: prefs || { theme: 'dark', email_notifications: 1, security_alerts: 1 },
      subscription: sub,
    });
  });

  router.patch('/me', async (req, res) => {
    const schema = z.object({
      name: z.string().min(2).max(100).optional(),
      theme: z.enum(['light', 'dark']).optional(),
      emailNotifications: z.boolean().optional(),
      securityAlerts: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'validation_error', message: 'Invalid profile update payload.' });
    }
    const now = new Date().toISOString();
    if (parsed.data.name) {
      await executeSql(db, `UPDATE accounts SET name = ?, updated_at = ? WHERE id = ?`, [
        parsed.data.name.trim(),
        now,
        req.account!.id,
      ]);
    }
    if (parsed.data.theme || parsed.data.emailNotifications !== undefined || parsed.data.securityAlerts !== undefined) {
      await executeSql(
        db,
        `UPDATE user_preferences SET
          theme = COALESCE(?, theme),
          email_notifications = COALESCE(?, email_notifications),
          security_alerts = COALESCE(?, security_alerts),
          updated_at = ?
         WHERE account_id = ?`,
        [
          parsed.data.theme ?? null,
          parsed.data.emailNotifications === undefined ? null : parsed.data.emailNotifications ? 1 : 0,
          parsed.data.securityAlerts === undefined ? null : parsed.data.securityAlerts ? 1 : 0,
          now,
          req.account!.id,
        ]
      );
    }
    return res.json({ updated: true });
  });

  router.post('/resend-verification', async (req, res) => {
    const verifyToken = generateOpaqueToken(24);
    const now = new Date().toISOString();
    await executeSql(
      db,
      `INSERT INTO action_tokens (id, account_id, type, token_hash, expires_at, created_at)
       VALUES (?, ?, 'verify_email', ?, ?, ?)`,
      [generateId('tok'), req.account!.id, sha256(verifyToken), new Date(Date.now() + 30 * 60 * 1000).toISOString(), now]
    );
    const emailRes = await dispatchTransactionalEmail(db, {
      accountId: req.account!.id,
      recipientEmail: req.account!.email,
      recipientName: req.account!.name,
      templateType: 'verify_email',
      actionUrl: `${OFFICIAL_DOMAIN}/verify-email?token=${encodeURIComponent(verifyToken)}`,
      gmailAccessToken: typeof req.body?.gmailAccessToken === 'string' ? req.body.gmailAccessToken : undefined,
    });
    return res.json({
      emailDelivery: emailRes,
    });
  });

  router.post('/change-password', async (req, res) => {
    const schema = z.object({ currentPassword: z.string().optional(), newPassword: z.string().min(8).max(128) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'validation_error', message: 'New password must be at least 8 characters.' });
    }
    const acct = await queryOne<{ password_hash: string | null }>(db, `SELECT password_hash FROM accounts WHERE id = ?`, [
      req.account!.id,
    ]);
    if (acct?.password_hash && !verifyPassword(parsed.data.currentPassword || '', acct.password_hash)) {
      return res.status(401).json({ error: 'invalid_password', message: 'Current password is incorrect.' });
    }
    const now = new Date().toISOString();
    await executeSql(db, `UPDATE accounts SET password_hash = ?, updated_at = ? WHERE id = ?`, [
      hashPassword(parsed.data.newPassword),
      now,
      req.account!.id,
    ]);
    await recordAuditEvent(db, {
      accountId: req.account!.id,
      actorEmail: req.account!.email,
      action: 'account.password_changed',
      resourceType: 'account',
      resourceId: req.account!.id,
      ipAddress: getClientIp(req),
    });
    return res.json({ updated: true });
  });

  router.post('/change-email', async (req, res) => {
    const schema = z.object({ newEmail: z.string().email().max(254), gmailAccessToken: z.string().optional() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'validation_error', message: 'Valid new email required.' });
    }
    const nextEmail = parsed.data.newEmail.trim().toLowerCase();
    const taken = await queryOne<{ id: string }>(db, `SELECT id FROM accounts WHERE email = ?`, [nextEmail]);
    if (taken) {
      return res.status(409).json({ error: 'email_exists', message: 'Email address is already in use.' });
    }
    const token = generateOpaqueToken(24);
    const now = new Date().toISOString();
    await executeSql(
      db,
      `INSERT INTO action_tokens (id, account_id, type, token_hash, payload_json, expires_at, created_at)
       VALUES (?, ?, 'change_email', ?, ?, ?, ?)`,
      [
        generateId('tok'),
        req.account!.id,
        sha256(token),
        JSON.stringify({ newEmail: nextEmail }),
        new Date(Date.now() + 30 * 60 * 1000).toISOString(),
        now,
      ]
    );
    const emailRes = await dispatchTransactionalEmail(db, {
      accountId: req.account!.id,
      recipientEmail: nextEmail,
      recipientName: req.account!.name,
      templateType: 'verify_email',
      actionUrl: `${OFFICIAL_DOMAIN}/verify-email?token=${encodeURIComponent(token)}`,
      gmailAccessToken: parsed.data.gmailAccessToken,
    });
    return res.json({
      emailDelivery: emailRes,
    });
  });

  router.post('/confirm-email-change', async (req, res) => {
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    const row = await queryOne<{ id: string; payload_json: string | null; expires_at: string; used_at: string | null }>(
      db,
      `SELECT id, payload_json, expires_at, used_at FROM action_tokens WHERE account_id = ? AND token_hash = ? AND type = 'change_email'`,
      [req.account!.id, sha256(token)]
    );
    if (!row || row.used_at || new Date(row.expires_at).getTime() <= Date.now() || !row.payload_json) {
      return res.status(400).json({ error: 'invalid_token', message: 'Email change token is invalid or expired.' });
    }
    const { newEmail } = JSON.parse(row.payload_json) as { newEmail: string };
    const now = new Date().toISOString();
    await withTransaction(db, async (tx) => {
      await executeSql(tx, `UPDATE action_tokens SET used_at = ? WHERE id = ?`, [now, row.id]);
      await executeSql(tx, `UPDATE accounts SET email = ?, email_verified = 1, updated_at = ? WHERE id = ?`, [
        newEmail,
        now,
        req.account!.id,
      ]);
    });
    await recordAuditEvent(db, {
      accountId: req.account!.id,
      actorEmail: newEmail,
      action: 'account.email_changed',
      resourceType: 'account',
      resourceId: req.account!.id,
      ipAddress: getClientIp(req),
    });
    return res.json({ email: newEmail, updated: true });
  });

  router.get('/sessions', async (req, res) => {
    const sessions = await queryAll(
      db,
      `SELECT id, user_agent, ip_address, expires_at, revoked_at, created_at
       FROM account_sessions WHERE account_id = ? ORDER BY created_at DESC LIMIT 25`,
      [req.account!.id]
    );
    return res.json({
      sessions: sessions.map((s) => ({
        ...s,
        isCurrent: s.id === req.account!.sessionId,
      })),
    });
  });

  router.delete('/sessions/:sessionId', async (req, res) => {
    const now = new Date().toISOString();
    await executeSql(
      db,
      `UPDATE account_sessions SET revoked_at = ? WHERE id = ? AND account_id = ?`,
      [now, req.params.sessionId, req.account!.id]
    );
    await recordAuditEvent(db, {
      accountId: req.account!.id,
      actorEmail: req.account!.email,
      action: 'account.session_revoked',
      resourceType: 'session',
      resourceId: req.params.sessionId,
      ipAddress: getClientIp(req),
    });
    return res.json({ revoked: true });
  });

  router.delete('/me', async (req, res) => {
    if (req.body?.confirmation !== 'DELETE MY ACCOUNT') {
      return res.status(400).json({ error: 'confirmation_required', message: 'Type "DELETE MY ACCOUNT" to confirm.' });
    }
    const now = new Date().toISOString();
    await withTransaction(db, async (tx) => {
      await executeSql(tx, `UPDATE account_sessions SET revoked_at = ? WHERE account_id = ?`, [now, req.account!.id]);
      await executeSql(
        tx,
        `UPDATE accounts SET status = 'deleted', deleted_at = ?, updated_at = ? WHERE id = ?`,
        [now, now, req.account!.id]
      );
    });
    clearRefreshCookie(req, res);
    await recordAuditEvent(db, {
      accountId: req.account!.id,
      actorEmail: req.account!.email,
      action: 'account.deleted',
      resourceType: 'account',
      resourceId: req.account!.id,
      ipAddress: getClientIp(req),
    });
    return res.json({ deleted: true });
  });

  return router;
}
