import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import net from 'node:net';

// Server-side admin allowlist enforced strictly on backend
export const ADMIN_ALLOWLIST_EMAIL = 'chsandeep829@gmail.com';
export const OFFICIAL_DOMAIN = 'https://auth.s-d.us.ci';

// Lazily create the local-development fallback key. Cloudflare Workers prohibit
// random-number generation during module initialization.
let ephemeralFallbackKey: string | undefined;

function getSigningSecret(): string {
  return process.env.SESSION_SECRET?.trim() || (ephemeralFallbackKey ??= crypto.randomBytes(32).toString('hex'));
}

export function isAllowlistedAdminEmail(email: string): boolean {
  return email.trim().toLowerCase() === ADMIN_ALLOWLIST_EMAIL;
}

export function generateId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(12).toString('hex')}`;
}

export function generateOpaqueToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string | null | undefined): boolean {
  if (!storedHash || !storedHash.startsWith('scrypt$')) return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3) return false;
  const [, salt, originalHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

export interface SignedTokenPayload {
  sub: string;
  email: string;
  role: string;
  sid: string;
  typ: 'account' | 'project_user';
  pid?: string;
  iat: number;
  exp: number;
}

export function signJwt(payload: Omit<SignedTokenPayload, 'iat' | 'exp'>, ttlSeconds = 3600): string {
  const now = Math.floor(Date.now() / 1000);
  const fullPayload: SignedTokenPayload = {
    ...payload,
    iat: now,
    exp: now + ttlSeconds,
  };
  const headerB64 = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const bodyB64 = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const signature = crypto
    .createHmac('sha256', getSigningSecret())
    .update(`${headerB64}.${bodyB64}`)
    .digest('base64url');
  return `${headerB64}.${bodyB64}.${signature}`;
}

export function verifyJwt(token: string): SignedTokenPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, bodyB64, sigB64] = parts;
    const expectedSig = crypto
      .createHmac('sha256', getSigningSecret())
      .update(`${headerB64}.${bodyB64}`)
      .digest();
    const providedSig = Buffer.from(sigB64, 'base64url');
    if (expectedSig.length !== providedSig.length || !crypto.timingSafeEqual(expectedSig, providedSig)) {
      return null;
    }
    const payload = JSON.parse(Buffer.from(bodyB64, 'base64url').toString('utf8')) as SignedTokenPayload;
    if (!payload || typeof payload.exp !== 'number') return null;
    if (Math.floor(Date.now() / 1000) >= payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

export function signWebhookPayload(secret: string, timestamp: string, payloadJson: string): string {
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${payloadJson}`)
    .digest('hex');
  return `t=${timestamp},v1=${sig}`;
}

// SSRF protection for outgoing webhook URLs
export function validateSafeWebhookUrl(rawUrl: string): { valid: boolean; reason?: string; parsed?: URL } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { valid: false, reason: 'Invalid URL format' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, reason: 'Only https:// or http:// URLs are permitted' };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === '169.254.169.254' ||
    hostname === 'metadata.google.internal'
  ) {
    return { valid: false, reason: 'Internal or loopback hostnames are blocked for security' };
  }

  const ipVersion = net.isIP(hostname);
  if (ipVersion === 4) {
    const octets = hostname.split('.').map(Number);
    if (
      octets[0] === 127 ||
      octets[0] === 10 ||
      octets[0] === 0 ||
      (octets[0] === 169 && octets[1] === 254) ||
      (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
      (octets[0] === 192 && octets[1] === 168)
    ) {
      return { valid: false, reason: 'Private or loopback IPv4 ranges are blocked' };
    }
  } else if (ipVersion === 6) {
    if (hostname === '::1' || hostname.startsWith('fc') || hostname.startsWith('fd') || hostname.startsWith('fe80')) {
      return { valid: false, reason: 'Private or loopback IPv6 ranges are blocked' };
    }
  }

  return { valid: true, parsed };
}

// Sliding-window in-memory rate limiter
interface RateBucket {
  count: number;
  resetAt: number;
}
const rateBuckets = new Map<string, RateBucket>();

export function createRateLimiter(options: { windowMs: number; max: number; keyPrefix: string }) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `${options.keyPrefix}:${ip}`;
    const now = Date.now();
    const existing = rateBuckets.get(key);
    if (!existing || now > existing.resetAt) {
      rateBuckets.set(key, { count: 1, resetAt: now + options.windowMs });
      return next();
    }
    if (existing.count >= options.max) {
      const retryAfter = Math.ceil((existing.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({
        error: 'rate_limit_exceeded',
        message: `Too many requests. Please try again in ${retryAfter}s.`,
      });
    }
    existing.count += 1;
    return next();
  };
}

export function getClientIp(req: Request): string {
  const cfIp = req.headers['cf-connecting-ip'];
  if (typeof cfIp === 'string' && cfIp.trim().length > 0) {
    return cfIp.trim();
  }
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || '127.0.0.1';
}
