import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import type { Client } from '@libsql/client';
import { executeSql, queryOne, withTransaction } from '../db.ts';
import { generateId, getClientIp } from '../security.ts';
import { recordAuditEvent } from '../audit.ts';

function verifyStripeSignature(rawBody: Buffer, sigHeader: string, webhookSecret: string): boolean {
  const pairs = sigHeader.split(',').map((part) => part.trim().split('='));
  const timestamp = pairs.find(([k]) => k === 't')?.[1];
  const signatures = pairs.filter(([k]) => k === 'v1').map(([, v]) => v);
  if (!timestamp || signatures.length === 0) return false;

  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum)) return false;
  // Reject webhooks older/newer than 5 minutes to prevent replay attacks
  if (Math.abs(Math.floor(Date.now() / 1000) - tsNum) > 300) return false;

  const expected = crypto
    .createHmac('sha256', webhookSecret)
    .update(`${timestamp}.${rawBody.toString('utf8')}`)
    .digest('hex');
  const expectedBuf = Buffer.from(expected, 'hex');

  return signatures.some((sig) => {
    try {
      const providedBuf = Buffer.from(sig, 'hex');
      return providedBuf.length === expectedBuf.length && crypto.timingSafeEqual(providedBuf, expectedBuf);
    } catch {
      return false;
    }
  });
}

export function createStripeWebhookHandler(db: Client) {
  return async (req: Request, res: Response) => {
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
    if (!webhookSecret) {
      return res.status(503).json({
        error: 'webhook_not_configured',
        message: 'STRIPE_WEBHOOK_SECRET is not configured.',
      });
    }

    const sigHeader = req.headers['stripe-signature'];
    if (typeof sigHeader !== 'string' || !Buffer.isBuffer(req.body)) {
      return res.status(400).json({ error: 'invalid_signature', message: 'Missing Stripe-Signature header or raw body.' });
    }

    if (!verifyStripeSignature(req.body, sigHeader, webhookSecret)) {
      return res.status(400).json({ error: 'invalid_signature', message: 'Stripe webhook signature verification failed.' });
    }

    let event: {
      id: string;
      type: string;
      data?: {
        object?: {
          id?: string;
          amount_total?: number;
          currency?: string;
          payment_status?: string;
          metadata?: { account_id?: string; plan_code?: string };
        };
      };
    };
    try {
      event = JSON.parse(req.body.toString('utf8'));
    } catch {
      return res.status(400).json({ error: 'invalid_json', message: 'Malformed Stripe event payload.' });
    }

    if (event.type === 'checkout.session.completed') {
      const session = event.data?.object;
      const accountId = session?.metadata?.account_id;
      const planCode = session?.metadata?.plan_code;
      if (!accountId || !planCode || session?.payment_status !== 'paid') {
        return res.status(400).json({ error: 'invalid_checkout_metadata', message: 'Missing paid session metadata.' });
      }

      const plan = await queryOne<{ code: string; price_monthly_cents: number }>(
        db,
        `SELECT code, price_monthly_cents FROM subscription_plans WHERE code = ?`,
        [planCode]
      );
      if (!plan) {
        return res.status(400).json({ error: 'unknown_plan', message: 'Referenced plan does not exist.' });
      }
      if (session.amount_total !== plan.price_monthly_cents || (session.currency || 'usd').toLowerCase() !== 'usd') {
        return res.status(400).json({ error: 'amount_mismatch', message: 'Payment amount or currency mismatch.' });
      }

      const invoiceNum = `INV-${event.id}`;
      const existing = await queryOne<{ id: string }>(
        db,
        `SELECT id FROM billing_history WHERE invoice_number = ?`,
        [invoiceNum]
      );
      if (existing) {
        // Idempotent duplicate delivery handling
        return res.json({ received: true, duplicate: true });
      }

      const now = new Date().toISOString();
      const periodEnd = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
      await withTransaction(db, async (tx) => {
        await executeSql(
          tx,
          `UPDATE subscriptions SET plan_code = ?, status = 'active', current_period_start = ?, current_period_end = ?, payment_provider = 'stripe', external_ref = ?, updated_at = ? WHERE account_id = ?`,
          [plan.code, now, periodEnd, session.id || event.id, now, accountId]
        );
        await executeSql(
          tx,
          `INSERT INTO billing_history (id, account_id, plan_code, amount_cents, currency, status, invoice_number, created_at)
           VALUES (?, ?, ?, ?, 'usd', 'paid', ?, ?)`,
          [generateId('bil'), accountId, plan.code, plan.price_monthly_cents, invoiceNum, now]
        );
      });

      await recordAuditEvent(db, {
        accountId,
        actorEmail: 'stripe_webhook',
        action: 'billing.subscription_activated',
        resourceType: 'subscription',
        resourceId: plan.code,
        ipAddress: getClientIp(req),
        metadata: { invoiceNumber: invoiceNum, amountCents: plan.price_monthly_cents },
      });
    }

    return res.json({ received: true });
  };
}
