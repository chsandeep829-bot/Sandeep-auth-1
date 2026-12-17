import type { Client } from '@libsql/client';
import { executeSql, queryAll } from './db.ts';
import { generateId, signWebhookPayload, validateSafeWebhookUrl } from './security.ts';

interface WebhookRow {
  id: string;
  project_id: string;
  url: string;
  events_json: string;
  secret_hash: string;
  status: string;
}

export async function dispatchProjectWebhooks(
  db: Client,
  params: {
    projectId: string;
    eventType: string;
    data: Record<string, unknown>;
  }
): Promise<void> {
  const hooks = await queryAll<WebhookRow>(
    db,
    `SELECT id, project_id, url, events_json, secret_hash, status FROM webhooks WHERE project_id = ? AND status = 'active'`,
    [params.projectId]
  );

  for (const hook of hooks) {
    let subscribed: string[] = [];
    try {
      subscribed = JSON.parse(hook.events_json) as string[];
    } catch {
      subscribed = [];
    }
    if (!subscribed.includes(params.eventType) && !subscribed.includes('*')) {
      continue;
    }

    const urlCheck = validateSafeWebhookUrl(hook.url);
    const payloadObj = {
      id: generateId('evt'),
      type: params.eventType,
      project_id: params.projectId,
      created_at: new Date().toISOString(),
      data: params.data,
    };
    const payloadJson = JSON.stringify(payloadObj);

    if (!urlCheck.valid) {
      await executeSql(
        db,
        `INSERT INTO webhook_deliveries (id, webhook_id, event_type, payload_json, response_status, attempt_count, status, error_message, delivered_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          generateId('whd'),
          hook.id,
          params.eventType,
          payloadJson,
          null,
          1,
          'failed',
          urlCheck.reason || 'Blocked unsafe URL',
          null,
          new Date().toISOString(),
        ]
      );
      continue;
    }

    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = signWebhookPayload(hook.secret_hash, timestamp, payloadJson);

    let delivered = false;
    let statusCode: number | null = null;
    let errorMsg: string | null = null;
    let attempts = 0;

    for (let attempt = 1; attempt <= 2; attempt++) {
      attempts = attempt;
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4000);
        const res = await fetch(hook.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'SandeepAuth-Webhooks/1.0',
            'X-Sandeep-Signature': signature,
            'X-Sandeep-Event': params.eventType,
          },
          body: payloadJson,
          signal: controller.signal,
        });
        clearTimeout(timer);
        statusCode = res.status;
        if (res.ok) {
          delivered = true;
          errorMsg = null;
          break;
        }
        errorMsg = `HTTP ${res.status}`;
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : 'Delivery failed';
      }
    }

    await executeSql(
      db,
      `INSERT INTO webhook_deliveries (id, webhook_id, event_type, payload_json, response_status, attempt_count, status, error_message, delivered_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        generateId('whd'),
        hook.id,
        params.eventType,
        payloadJson,
        statusCode,
        attempts,
        delivered ? 'delivered' : 'failed',
        errorMsg,
        delivered ? new Date().toISOString() : null,
        new Date().toISOString(),
      ]
    );
  }
}
