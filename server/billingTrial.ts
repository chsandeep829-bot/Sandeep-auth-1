import type { Client } from '@libsql/client';
import { executeSql, queryAll, queryOne, withTransaction } from './db.ts';
import { generateId } from './security.ts';
import { recordAuditEvent } from './audit.ts';
import { createGatewayOrder, generateSafeOrderRef, logPaymentEvent } from './upiGateway.ts';

export const TRIAL_DURATION_DAYS = 3;

interface ExpiredTrialRow {
  id: string;
  account_id: string;
  plan_code: string;
  trial_ends_at: string;
  auto_pay_enabled: number;
  auto_pay_upi_id: string | null;
  auto_pay_mandate_ref: string | null;
}

export async function syncExpiredTrialAndAutoPay(db: Client, accountId?: string): Promise<void> {
  const nowIso = new Date().toISOString();
  const expiredRows = await queryAll<ExpiredTrialRow>(
    db,
    accountId
      ? `SELECT id, account_id, plan_code, trial_ends_at, auto_pay_enabled, auto_pay_upi_id, auto_pay_mandate_ref
         FROM subscriptions
         WHERE account_id = ? AND is_trial = 1 AND trial_ends_at IS NOT NULL AND trial_ends_at <= ?`
      : `SELECT id, account_id, plan_code, trial_ends_at, auto_pay_enabled, auto_pay_upi_id, auto_pay_mandate_ref
         FROM subscriptions
         WHERE is_trial = 1 AND trial_ends_at IS NOT NULL AND trial_ends_at <= ?`,
    accountId ? [accountId, nowIso] : [nowIso]
  );

  for (const sub of expiredRows) {
    if (!sub.auto_pay_enabled) {
      await executeSql(
        db,
        `UPDATE subscriptions
         SET plan_code = 'free', status = 'active', is_trial = 0, trial_used = 1, payment_provider = NULL, external_ref = NULL, updated_at = ?
         WHERE id = ? AND is_trial = 1`,
        [nowIso, sub.id]
      );
      await recordAuditEvent(db, {
        accountId: sub.account_id,
        actorEmail: 'system_billing',
        action: 'billing.trial_expired_reverted_free',
        resourceType: 'subscription',
        resourceId: sub.id,
        metadata: { previousPlan: sub.plan_code, trialEndedAt: sub.trial_ends_at },
      });
      continue;
    }

    const plan = await queryOne<{ code: string; name: string; price_monthly_inr_paise: number }>(
      db,
      `SELECT code, name, price_monthly_inr_paise FROM subscription_plans WHERE code = ?`,
      [sub.plan_code]
    );
    const account = await queryOne<{ name: string }>(db, `SELECT name FROM accounts WHERE id = ?`, [sub.account_id]);
    // Gateway enforces Idempotency-Key matching /^[A-Za-z0-9._:-]{8,100}$/
    const idempotencyKey = `sa_autopay_${sub.id}_${sub.trial_ends_at.replace(/[^A-Za-z0-9._:-]/g, '')}`.slice(0, 96);

    const existingAutoOrder = await queryOne<{ id: string }>(
      db,
      `SELECT id FROM upi_payment_orders WHERE idempotency_key = ?`,
      [idempotencyKey]
    );

    if (existingAutoOrder || !plan || plan.price_monthly_inr_paise <= 0) {
      await executeSql(
        db,
        `UPDATE subscriptions SET plan_code = 'free', status = 'past_due', is_trial = 0, trial_used = 1, updated_at = ? WHERE id = ? AND is_trial = 1`,
        [nowIso, sub.id]
      );
      continue;
    }

    const localOrderId = generateId('ord');
    const orderRef = generateSafeOrderRef('SA-AUTO');
    const description = `Sandeep Auth ${plan.name} Auto-Pay Renewal`;
    const customerName = account?.name || 'Developer Account';

    logPaymentEvent('payment.creation_initiated', {
      accountId: sub.account_id,
      paymentType: 'autopay_renewal',
      planCode: plan.code,
      amountMinor: plan.price_monthly_inr_paise,
    });
    logPaymentEvent('payment.order_id_generated', {
      accountId: sub.account_id,
      localOrderId,
      orderRef,
      amountMinor: plan.price_monthly_inr_paise,
    });

    const gwRes = await createGatewayOrder({
      accountId: sub.account_id,
      localOrderId,
      orderRef,
      idempotencyKey,
      amountMinor: plan.price_monthly_inr_paise,
      description,
      customerName,
      expiresInMinutes: 1440,
    });

    const gatewayOrderId = gwRes.ok ? gwRes.data.gatewayOrderId : null;
    const gatewayOrderRef = gwRes.ok ? gwRes.data.gatewayOrderRef : null;
    const gatewayMode = gwRes.ok ? gwRes.data.mode : 'unconfigured';
    const checkoutUrl = gwRes.ok ? gwRes.data.checkoutUrl : null;
    const upiIntentUrl = gwRes.ok ? gwRes.data.upiIntentUrl : null;
    const expiresAt = gwRes.ok ? gwRes.data.expiresAt : null;
    const errorMessage = gwRes.ok ? null : gwRes.message;
    const initialStatus = gwRes.ok ? 'pending' : 'failed';

    await withTransaction(db, async (tx) => {
      await executeSql(
        tx,
        `INSERT OR IGNORE INTO upi_payment_orders
          (id, account_id, plan_code, payment_type, order_ref, gateway_order_id, gateway_order_ref, gateway_mode, description, customer_name, expires_at, error_message, idempotency_key, amount_minor, currency, checkout_url, upi_intent_url, status, is_autopay, mandate_ref, created_at, updated_at)
         VALUES (?, ?, ?, 'autopay_renewal', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, 1, ?, ?, ?)`,
        [
          localOrderId,
          sub.account_id,
          plan.code,
          orderRef,
          gatewayOrderId,
          gatewayOrderRef,
          gatewayMode,
          description,
          customerName,
          expiresAt,
          errorMessage,
          idempotencyKey,
          plan.price_monthly_inr_paise,
          checkoutUrl,
          upiIntentUrl,
          initialStatus,
          sub.auto_pay_mandate_ref,
          nowIso,
          nowIso,
        ]
      );

      await executeSql(
        tx,
        `UPDATE subscriptions
         SET plan_code = 'free', status = 'past_due', is_trial = 0, trial_used = 1, updated_at = ?
         WHERE id = ? AND is_trial = 1`,
        [nowIso, sub.id]
      );
    });

    await recordAuditEvent(db, {
      accountId: sub.account_id,
      actorEmail: 'system_billing',
      action: 'billing.autopay_renewal_initiated',
      resourceType: 'subscription',
      resourceId: sub.id,
      metadata: {
        targetPlan: plan.code,
        orderRef,
        gatewayOrderId,
        gatewayOrderRef,
        amountMinor: plan.price_monthly_inr_paise,
        mandateRef: sub.auto_pay_mandate_ref,
        gatewayMode,
        gatewayOk: gwRes.ok,
      },
    });
  }

  // Revert expired 1-hour Golden Prime passes back to Free automatically
  const expiredPrimeRows = await queryAll<{ id: string; account_id: string; current_period_end: string }>(
    db,
    accountId
      ? `SELECT id, account_id, current_period_end FROM subscriptions
         WHERE account_id = ? AND plan_code = 'prime_1h' AND is_trial = 0 AND current_period_end <= ?`
      : `SELECT id, account_id, current_period_end FROM subscriptions
         WHERE plan_code = 'prime_1h' AND is_trial = 0 AND current_period_end <= ?`,
    accountId ? [accountId, nowIso] : [nowIso]
  );

  for (const primeSub of expiredPrimeRows) {
    await executeSql(
      db,
      `UPDATE subscriptions
       SET plan_code = 'free', status = 'active', payment_provider = NULL, external_ref = NULL, updated_at = ?
       WHERE id = ? AND plan_code = 'prime_1h' AND current_period_end <= ?`,
      [nowIso, primeSub.id, nowIso]
    );
    await recordAuditEvent(db, {
      accountId: primeSub.account_id,
      actorEmail: 'system_billing',
      action: 'billing.prime_1h_expired_reverted_free',
      resourceType: 'subscription',
      resourceId: primeSub.id,
      metadata: { expiredAt: primeSub.current_period_end },
    });
  }
}
