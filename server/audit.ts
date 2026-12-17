import type { Client } from '@libsql/client';
import { executeSql } from './db.ts';
import { generateId } from './security.ts';

export async function recordAuditEvent(
  db: Client,
  params: {
    accountId?: string | null;
    projectId?: string | null;
    actorEmail: string;
    action: string;
    resourceType: string;
    resourceId?: string | null;
    ipAddress?: string;
    metadata?: Record<string, unknown>;
  }
): Promise<void> {
  const safeMeta = params.metadata ? sanitizeMetadata(params.metadata) : {};
  await executeSql(
    db,
    `INSERT INTO audit_events (id, account_id, project_id, actor_email, action, resource_type, resource_id, ip_address, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      generateId('aud'),
      params.accountId ?? null,
      params.projectId ?? null,
      params.actorEmail,
      params.action,
      params.resourceType,
      params.resourceId ?? null,
      params.ipAddress ?? null,
      JSON.stringify(safeMeta),
      new Date().toISOString(),
    ]
  );
}

export async function recordAuthRequest(
  db: Client,
  params: {
    projectId: string;
    apiKeyId?: string | null;
    endpoint: string;
    method: string;
    statusCode: number;
    success: boolean;
    latencyMs: number;
    ipAddress?: string;
  }
): Promise<void> {
  await executeSql(
    db,
    `INSERT INTO auth_requests_log (id, project_id, api_key_id, endpoint, method, status_code, success, latency_ms, ip_address, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      generateId('req'),
      params.projectId,
      params.apiKeyId ?? null,
      params.endpoint,
      params.method,
      params.statusCode,
      params.success ? 1 : 0,
      Math.max(1, Math.round(params.latencyMs)),
      params.ipAddress ?? null,
      new Date().toISOString(),
    ]
  );
}

// Strip any accidental secret fields before persisting audit metadata
const SENSITIVE_KEYS = new Set([
  'password',
  'passwordHash',
  'secret',
  'secretKey',
  'accessToken',
  'refreshToken',
  'token',
  'apiKey',
]);

function sanitizeMetadata(meta: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    if (SENSITIVE_KEYS.has(key)) continue;
    clean[key] = value;
  }
  return clean;
}
