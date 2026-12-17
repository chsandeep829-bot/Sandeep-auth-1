import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import type { Client } from '@libsql/client';
import { z } from 'zod';
import { executeSql, queryOne, withTransaction } from '../db.ts';
import { generateId, getClientIp } from '../security.ts';
import { recordAuditEvent } from '../audit.ts';

const paymentWebhookSchema = z.object({
  eventId: z.string().min(1).max(160),
  eventType: z.enum(['payment.succeeded', 'payment.failed', 'payment.pending']),
  orderRef: z.string().min(1).max(120),
  amountMinor: z.number().int().positive(),
  currency: z.literal('INR'),
  transactionId: z.string().min(1).max(160),
  providerCode: z.string().min(1).max(80).optional(),
  merchantAccountId: z.string().min(1).max(120).optional(),
});

function verifyPaymentSignature(rawBody: Buffer, sigHeader: string, webhookSecret: string): boolean {
  const normalized = sigHeader.trim();
  if (!/^sha256=[0-9a-f]{64}$/i.test(normalized)) {
    return false;
  }
  const providedHex = normalized.slice('sha256='.length).toLowerCase();
  const expectedHex = crypto
    .createHmac('sha256', webhookSecret)
    .update(rawBody.toString('utf8'), 'utf8')
    .digest('hex');

  const providedBuf = Buffer.from(providedHex, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  return providedBuf.length === expectedBuf.length && crypto.timingSafeEqual(providedBuf, expectedBuf);
}

export function createPaymentWebhookHandler(db: Client) {
  return async (req: Request, res: Response) => {
    const webhookSecret = process.env.PAYMENT_WEBHOOK_SECRET?.trim();
    if (!webhookSecret) {
      return res.status(503).json({
        error: 'missing_webhook_configuration',
        message: 'PAYMENT_WEBHOOK_SECRET must be configured.',
      });
    }

    const sigHeader = req.headers['x-payment-signature'];
    if (typeof sigHeader !== 'string' || !Buffer.isBuffer(req.body)) {
      return res.status(401).json({
        error: 'invalid_signature',
        message: 'Missing or invalid X-Payment-Signature header.',
      });
    }

    if (!verifyPaymentSignature(req.body, sigHeader, webhookSecret)) {
      return res.status(401).json({
        error: 'invalid_signature',
        message: 'X-Payment-Signature HMAC-SHA256 verification failed.',
      });
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(req.body.toString('utf8'));
    } catch {
      return res.status(400).json({ error: 'invalid_fields', message: 'Malformed JSON webhook body.' });
    }

    const parsed = paymentWebhookSchema.safeParse(rawJson);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'invalid_fields',
        message: parsed.error.issues[0]?.message || 'Invalid webhook payload fields.',
      });
    }

    const payload = parsed.data;

    const order = await queryOne<{
      id: string;
      account_id: string;
      plan_code: string;
      order_ref: string;
      amount_minor: number;
      currency: string;
      status: string;
    }>(
      db,
      `SELECT id, account_id, plan_code, order_ref, gateway_order_ref, amount_minor, currency, status
       FROM upi_payment_orders WHERE order_ref = ? OR gateway_order_ref = ?`,
      [payload.orderRef, payload.orderRef]
    );

    if (!order) {
      return res.status(404).json({ error: 'order_not_found', message: 'Payment order reference not found.' });
    }

    if (payload.amountMinor !== order.amount_minor || payload.currency !== order.currency) {
      return res.status(409).json({
        error: 'amount_currency_mismatch',
        message: 'Webhook amountMinor or currency does not match the stored order.',
      });
    }

    const existingEvent = await queryOne<{ recorded_status: string }>(
      db,
      `SELECT recorded_status FROM payment_webhook_events WHERE event_id = ?`,
      [payload.eventId]
    );
    if (existingEvent) {
      const statusCode = payload.eventType === 'payment.succeeded' ? 202 : 200;
      return res.status(statusCode).json({
        ok: true,
        received: true,
        duplicate: true,
        paid: false,
        status: existingEvent.recorded_status,
        orderRef: payload.orderRef,
        eventId: payload.eventId,
      });
    }

    const now = new Date().toISOString();
    // Payment webhook intake never auto-marks paid without verified settlement approval.
    const nextOrderStatus =
      order.status === 'paid'
        ? 'paid'
        : payload.eventType === 'payment.succeeded'
          ? 'needs_review'
          : payload.eventType === 'payment.failed'
            ? 'failed'
            : 'pending_verification';

    const recordedStatus =
      payload.eventType === 'payment.succeeded'
        ? 'needs_review'
        : payload.eventType === 'payment.failed'
          ? 'failed'
          : 'pending_verification';

    await withTransaction(db, async (tx) => {
      await executeSql(
        tx,
        `INSERT INTO payment_webhook_events (id, event_id, event_type, order_ref, amount_minor, currency, transaction_id, provider_code, merchant_account_id, recorded_status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          generateId('pwe'),
          payload.eventId,
          payload.eventType,
          payload.orderRef,
          payload.amountMinor,
          payload.currency,
          payload.transactionId,
          payload.providerCode ?? null,
          payload.merchantAccountId ?? null,
          recordedStatus,
          now,
        ]
      );

      await executeSql(
        tx,
        `UPDATE upi_payment_orders
         SET status = ?, provider_code = COALESCE(?, provider_code), transaction_id = ?, updated_at = ?
         WHERE id = ?`,
        [nextOrderStatus, payload.providerCode ?? null, payload.transactionId, now, order.id]
      );
    });

    await recordAuditEvent(db, {
      accountId: order.account_id,
      actorEmail: 'upi_payment_webhook',
      action: `billing.webhook_${recordedStatus}`,
      resourceType: 'upi_payment_order',
      resourceId: order.id,
      ipAddress: getClientIp(req),
      metadata: {
        eventId: payload.eventId,
        eventType: payload.eventType,
        orderRef: payload.orderRef,
        amountMinor: payload.amountMinor,
        paid: false,
      },
    });

    if (payload.eventType === 'payment.succeeded') {
      return res.status(202).json({
        ok: true,
        received: true,
        paid: false,
        status: 'needs_review',
        orderRef: payload.orderRef,
        eventId: payload.eventId,
      });
    }

    return res.status(200).json({
      ok: true,
      received: true,
      paid: false,
      status: recordedStatus,
      orderRef: payload.orderRef,
      eventId: payload.eventId,
    });
  };
}
