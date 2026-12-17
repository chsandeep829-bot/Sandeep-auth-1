import type { Client } from '@libsql/client';
import type { NextFunction, Request, Response } from 'express';
import { queryOne } from './db.ts';
import { isAllowlistedAdminEmail, sha256, verifyJwt } from './security.ts';

export interface AuthenticatedAccount {
  id: string;
  email: string;
  name: string;
  role: 'developer' | 'admin';
  status: string;
  email_verified: number;
  sessionId: string;
}

declare global {
  namespace Express {
    interface Request {
      account?: AuthenticatedAccount;
    }
  }
}

export function requireAccountAuth(db: Client) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'unauthorized', message: 'Missing Bearer authentication token.' });
    }
    const token = authHeader.slice('Bearer '.length).trim();
    const payload = verifyJwt(token);
    if (!payload || payload.typ !== 'account') {
      return res.status(401).json({ error: 'invalid_token', message: 'Authentication token is invalid or expired.' });
    }

    const session = await queryOne<{ id: string; revoked_at: string | null; expires_at: string }>(
      db,
      `SELECT id, revoked_at, expires_at FROM account_sessions WHERE id = ? AND account_id = ? AND token_hash = ?`,
      [payload.sid, payload.sub, sha256(token)]
    );

    if (!session || session.revoked_at || new Date(session.expires_at).getTime() <= Date.now()) {
      return res.status(401).json({ error: 'session_revoked', message: 'Session has expired or been revoked.' });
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
      [payload.sub]
    );

    if (!account || account.status !== 'active') {
      return res.status(403).json({ error: 'account_unavailable', message: 'Account is suspended or inactive.' });
    }

    const effectiveRole: 'developer' | 'admin' =
      account.role === 'admin' && isAllowlistedAdminEmail(account.email) ? 'admin' : 'developer';

    req.account = {
      id: account.id,
      email: account.email,
      name: account.name,
      role: effectiveRole,
      status: account.status,
      email_verified: account.email_verified,
      sessionId: session.id,
    };
    return next();
  };
}

export function requirePlatformAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.account) {
    return res.status(401).json({ error: 'unauthorized', message: 'Authentication required.' });
  }
  if (req.account.role !== 'admin' || !isAllowlistedAdminEmail(req.account.email)) {
    return res.status(403).json({ error: 'forbidden', message: 'Platform administrator privileges required.' });
  }
  return next();
}
