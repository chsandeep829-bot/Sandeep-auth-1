import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.ts';
import { executeSql, queryAll, queryOne } from '../server/db.ts';
import { dispatchTransactionalEmail } from '../server/email.ts';
import {
  createRateLimiter,
  generateId,
  hashPassword,
  sha256,
  validateSafeWebhookUrl,
  verifyPassword,
} from '../server/security.ts';

const tmpDbPath = path.join(os.tmpdir(), `sandeep-auth-test-${Date.now()}.db`);

async function requestJson(
  baseUrl: string,
  method: string,
  route: string,
  body?: unknown,
  headers: Record<string, string> = {}
) {
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json()) as Record<string, any>;
  return { status: res.status, data };
}

function signPaymentWebhookPayload(rawPayload: string, secret: string): string {
  const hex = crypto.createHmac('sha256', secret).update(rawPayload, 'utf8').digest('hex');
  return `sha256=${hex}`;
}

test('Password hashing uses scrypt with per-user salt and timingSafeEqual', () => {
  const h1 = hashPassword('CorrectHorseBattery99!');
  const h2 = hashPassword('CorrectHorseBattery99!');
  assert.notEqual(h1, h2);
  assert.equal(verifyPassword('CorrectHorseBattery99!', h1), true);
  assert.equal(verifyPassword('WrongPassword', h1), false);
});

test('SSRF validator blocks internal, loopback, and metadata URLs', () => {
  assert.equal(validateSafeWebhookUrl('http://127.0.0.1:8080/hook').valid, false);
  assert.equal(validateSafeWebhookUrl('http://localhost/hook').valid, false);
  assert.equal(validateSafeWebhookUrl('http://169.254.169.254/latest/meta-data').valid, false);
  assert.equal(validateSafeWebhookUrl('http://10.0.0.5/hook').valid, false);
  assert.equal(validateSafeWebhookUrl('https://webhooks.example.com/sandeep-auth').valid, true);
});

test('Sliding-window rate limiter enforces max threshold with HTTP 429', async () => {
  const miniApp = express();
  miniApp.use('/limited', createRateLimiter({ windowMs: 60_000, max: 2, keyPrefix: 'unit_rl' }), (_req, res) => {
    res.json({ ok: true });
  });
  const server = http.createServer(miniApp);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    assert.equal((await fetch(`${baseUrl}/limited`)).status, 200);
    assert.equal((await fetch(`${baseUrl}/limited`)).status, 200);
    const blocked = await fetch(`${baseUrl}/limited`);
    assert.equal(blocked.status, 429);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Full security, token hygiene, gmail_workspace, UPI Gateway, file storage, isolation, and admin settlement suite', async () => {
  const prevWebhookSecret = process.env.PAYMENT_WEBHOOK_SECRET;

  delete process.env.PAYMENT_WEBHOOK_SECRET;

  const { app, db } = await createApp(`file:${tmpDbPath}`);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 0. Verify gmail_workspace transactional email dispatch & unconfigured fallback
    const originalFetch = globalThis.fetch;
    const capturedGmailRequests: Array<{ url: string; auth: string | null; body: Record<string, any> }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      if (urlStr === 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send') {
        const headers = new Headers(init?.headers);
        capturedGmailRequests.push({
          url: urlStr,
          auth: headers.get('Authorization'),
          body: JSON.parse(String(init?.body || '{}')),
        });
        return new Response(JSON.stringify({ id: 'gmail_msg_777' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      const mailResult = await dispatchTransactionalEmail(db, {
        recipientEmail: 'alice@example.com',
        templateType: 'verify_email',
        recipientName: 'Alice <Dev>',
        actionUrl: 'https://auth.s-d.us.ci/verify-email?token=one_time_tok',
        projectName: 'Sandeep Auth',
        gmailAccessToken: 'ya29.test_gmail_access_token',
      });
      assert.equal(mailResult.delivered, true);
      assert.equal(mailResult.provider, 'gmail_workspace');
      assert.equal(mailResult.status, 'sent');
      assert.equal(mailResult.messageId, 'gmail_msg_777');
      assert.equal(capturedGmailRequests.length, 1);
      assert.equal(capturedGmailRequests[0].auth, 'Bearer ya29.test_gmail_access_token');
      assert.ok(capturedGmailRequests[0].body.raw);

      const unconfiguredMail = await dispatchTransactionalEmail(db, {
        recipientEmail: 'alice@example.com',
        templateType: 'welcome',
      });
      assert.equal(unconfiguredMail.delivered, false);
      assert.equal(unconfiguredMail.provider, 'gmail_workspace');
      assert.equal(unconfiguredMail.status, 'unconfigured');
    } finally {
      globalThis.fetch = originalFetch;
    }

    // 1. User A registers — verify no plaintext verificationTokenHint is ever leaked in HTTP JSON
    const regA = await requestJson(baseUrl, 'POST', '/api/account/register', {
      email: 'alice@example.com',
      password: 'StrongPassword123!',
      name: 'Alice Developer',
    });
    assert.equal(regA.status, 201);
    assert.equal(regA.data.account.role, 'developer');
    assert.equal(regA.data.verificationTokenHint, undefined);
    const aliceId = regA.data.account.id as string;

    // Seed a known verification token hash (simulating inbox delivery) and verify
    const aliceVerifyToken = 'test_alice_verify_token_123456';
    await executeSql(
      db,
      `INSERT INTO action_tokens (id, account_id, type, token_hash, expires_at, created_at)
       VALUES (?, ?, 'verify_email', ?, ?, ?)`,
      [
        generateId('tok'),
        aliceId,
        sha256(aliceVerifyToken),
        new Date(Date.now() + 600_000).toISOString(),
        new Date().toISOString(),
      ]
    );
    const verA = await requestJson(baseUrl, 'POST', '/api/account/verify-email', {
      token: aliceVerifyToken,
    });
    assert.equal(verA.status, 200);
    assert.equal(verA.data.verified, true);

    // Reusing single-use token must fail
    const verAReplay = await requestJson(baseUrl, 'POST', '/api/account/verify-email', {
      token: aliceVerifyToken,
    });
    assert.equal(verAReplay.status, 400);

    // Forgot-password must never leak resetTokenHint
    const forgotA = await requestJson(baseUrl, 'POST', '/api/account/forgot-password', {
      email: 'alice@example.com',
    });
    assert.equal(forgotA.status, 200);
    assert.equal(forgotA.data.resetTokenHint, undefined);

    // 3. User A logs in and persists refresh session across reloads
    const loginRaw = await fetch(`${baseUrl}/api/account/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'alice@example.com',
        password: 'StrongPassword123!',
      }),
    });
    assert.equal(loginRaw.status, 200);
    const setCookieHeader = loginRaw.headers.get('set-cookie') || '';
    assert.ok(setCookieHeader.includes('sa_refresh='));
    const cookiePair = setCookieHeader.split(';')[0];
    const loginAData = (await loginRaw.json()) as Record<string, any>;
    let tokenA = loginAData.accessToken as string;
    assert.ok(tokenA);

    // Cookie-only refresh restores account + rotated tokens cleanly
    const cookieRefresh = await requestJson(
      baseUrl,
      'POST',
      '/api/account/refresh',
      {},
      { Cookie: cookiePair }
    );
    assert.equal(cookieRefresh.status, 200);
    assert.equal(cookieRefresh.data.account.email, 'alice@example.com');
    assert.ok(cookieRefresh.data.accessToken);
    assert.ok(cookieRefresh.data.refreshToken);
    tokenA = cookieRefresh.data.accessToken as string;

    // 4. User A creates a project
    const projA = await requestJson(
      baseUrl,
      'POST',
      '/api/dashboard/projects',
      { name: 'Acme Web App', environment: 'production' },
      { Authorization: `Bearer ${tokenA}` }
    );
    assert.equal(projA.status, 201);
    const projectId = projA.data.project.id as string;

    // 5. User A creates a scoped API key (without analytics:read)
    const keyLimited = await requestJson(
      baseUrl,
      'POST',
      `/api/dashboard/projects/${projectId}/keys`,
      { name: 'Auth Only Key', permissions: ['auth:read', 'auth:write'] },
      { Authorization: `Bearer ${tokenA}` }
    );
    assert.equal(keyLimited.status, 201);
    const apiKey = keyLimited.data.secretKey as string;
    assert.ok(apiKey.startsWith('sa_live_'));

    const deniedAnalytics = await requestJson(baseUrl, 'GET', '/v1/analytics', undefined, {
      'X-Sandeep-Key': apiKey,
    });
    assert.equal(deniedAnalytics.status, 403);

    // 6 & 7. SDK end-user registers — verify no verificationToken leaked in HTTP JSON
    const endReg = await requestJson(
      baseUrl,
      'POST',
      '/v1/auth/register',
      { email: 'enduser@acme.test', password: 'EndUserPass123!', name: 'End User' },
      { 'X-Sandeep-Key': apiKey }
    );
    assert.equal(endReg.status, 201);
    assert.equal(endReg.data.verificationToken, undefined);
    const endUserId = endReg.data.user.id as string;

    // Seed end-user verify token hash, verify, and log in
    const endVerifyToken = 'test_enduser_verify_token_123456';
    await executeSql(
      db,
      `INSERT INTO project_action_tokens (id, project_id, project_user_id, type, token_hash, expires_at, created_at)
       VALUES (?, ?, ?, 'verify_email', ?, ?, ?)`,
      [
        generateId('ptok'),
        projectId,
        endUserId,
        sha256(endVerifyToken),
        new Date(Date.now() + 600_000).toISOString(),
        new Date().toISOString(),
      ]
    );

    const endVer = await requestJson(
      baseUrl,
      'POST',
      '/v1/auth/verify-email',
      { token: endVerifyToken },
      { 'X-Sandeep-Key': apiKey }
    );
    assert.equal(endVer.status, 200);

    const endLogin = await requestJson(
      baseUrl,
      'POST',
      '/v1/auth/login',
      { email: 'enduser@acme.test', password: 'EndUserPass123!' },
      { 'X-Sandeep-Key': apiKey }
    );
    assert.equal(endLogin.status, 200);
    const endUserToken = endLogin.data.accessToken as string;

    const endMe = await requestJson(baseUrl, 'GET', '/v1/auth/me', undefined, {
      'X-Sandeep-Key': apiKey,
      'X-User-Token': endUserToken,
    });
    assert.equal(endMe.status, 200);
    assert.equal(endMe.data.user.email, 'enduser@acme.test');

    // File Storage validation, upload, download, and delete
    const rejectedMime = await requestJson(
      baseUrl,
      'POST',
      `/api/dashboard/projects/${projectId}/files`,
      {
        filename: 'payload.exe',
        mimeType: 'application/x-msdownload',
        contentBase64: Buffer.from('MZ').toString('base64'),
      },
      { Authorization: `Bearer ${tokenA}` }
    );
    assert.equal(rejectedMime.status, 400);

    const uploadedFile = await requestJson(
      baseUrl,
      'POST',
      `/api/dashboard/projects/${projectId}/files`,
      {
        filename: 'readme.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from('Sandeep Auth file vault check').toString('base64'),
      },
      { Authorization: `Bearer ${tokenA}` }
    );
    assert.equal(uploadedFile.status, 201);
    const fileId = uploadedFile.data.file.id as string;

    const downloadRes = await fetch(`${baseUrl}/api/dashboard/projects/${projectId}/files/${fileId}/download`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(downloadRes.status, 200);
    assert.equal(await downloadRes.text(), 'Sandeep Auth file vault check');

    const delFile = await requestJson(
      baseUrl,
      'DELETE',
      `/api/dashboard/projects/${projectId}/files/${fileId}`,
      undefined,
      { Authorization: `Bearer ${tokenA}` }
    );
    assert.equal(delFile.status, 200);

    // UPI Gateway billing, MacroDroid notification intake, Payment Webhook, and Admin settlement verification
    const starterPlan = await queryOne<{ price_monthly_inr_paise: number }>(
      db,
      `SELECT price_monthly_inr_paise FROM subscription_plans WHERE code = 'starter'`
    );
    assert.ok(starterPlan);
    assert.equal(starterPlan.price_monthly_inr_paise, 49900);

    // When UPI_GATEWAY_BASE_URL / UPI_GATEWAY_API_KEY are unset, payment creation rejects with 503 (never creates fake checkout)
    const missingConfigCheckout = await requestJson(
      baseUrl,
      'POST',
      '/api/dashboard/billing/change-plan',
      { planCode: 'starter' },
      { Authorization: `Bearer ${tokenA}` }
    );
    assert.equal(missingConfigCheckout.status, 503);
    assert.equal(missingConfigCheckout.data.error, 'upi_gateway_not_configured');

    // Configure local Sandeep UPI Gateway spec server for plan upgrade + UTR confirmation
    const gwOrders = new Map<string, any>();
    const gwByIdem = new Map<string, any>();
    const specApp = express();
    specApp.use(express.json());
    specApp.post('/api/v1/live/orders', (req, res) => {
      if (req.headers.authorization !== 'Bearer UPI_GATEWAY_LIVE_SPEC_KEY_1234567890') {
        return res.status(401).json({ error: 'A valid, active live API key is required.' });
      }
      const idem = String(req.headers['idempotency-key'] || '');
      if (idem && gwByIdem.has(idem)) {
        return res.status(200).json({ order: gwByIdem.get(idem), idempotentReplay: true });
      }
      const id = generateId('gw_ord');
      const orderRef = `MBG-${id.slice(-10).toUpperCase()}`;
      const order = {
        id,
        orderRef,
        amountMinor: req.body.amountMinor,
        currency: 'INR',
        status: 'pending',
        checkoutUrl: `https://upi-gateway.example.test/checkout/tok_${id}?sig=abc123`,
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        mode: 'live_upi_intent',
        paymentInitiated: false,
        verification: 'notification_reconciliation_only',
      };
      gwOrders.set(id, order);
      if (idem) gwByIdem.set(idem, order);
      return res.status(201).json({ order, idempotentReplay: false });
    });
    specApp.get('/api/v1/live/orders', (req, res) => {
      const id = String(req.query.id || '');
      const ord = gwOrders.get(id);
      if (!ord) return res.status(404).json({ error: 'Order not found.' });
      return res.json({ order: ord });
    });
    const specServer = http.createServer(specApp);
    await new Promise<void>((resolve) => specServer.listen(0, '127.0.0.1', () => resolve()));
    const specAddr = specServer.address() as { port: number };
    const prevGwBase = process.env.UPI_GATEWAY_BASE_URL;
    const prevGwKey = process.env.UPI_GATEWAY_API_KEY;
    process.env.UPI_GATEWAY_BASE_URL = `http://127.0.0.1:${specAddr.port}`;
    process.env.UPI_GATEWAY_API_KEY = 'UPI_GATEWAY_LIVE_SPEC_KEY_1234567890';

    let createdCheckout: { status: number; data: Record<string, any> };
    try {
      createdCheckout = await requestJson(
        baseUrl,
        'POST',
        '/api/dashboard/billing/change-plan',
        { planCode: 'starter' },
        { Authorization: `Bearer ${tokenA}` }
      );
    } finally {
      await new Promise<void>((resolve) => specServer.close(() => resolve()));
      if (prevGwBase === undefined) delete process.env.UPI_GATEWAY_BASE_URL;
      else process.env.UPI_GATEWAY_BASE_URL = prevGwBase;
      if (prevGwKey === undefined) delete process.env.UPI_GATEWAY_API_KEY;
      else process.env.UPI_GATEWAY_API_KEY = prevGwKey;
    }

    assert.equal(createdCheckout.status, 201);
    assert.equal(createdCheckout.data.pendingOrder.status, 'pending');
    assert.equal(createdCheckout.data.pendingOrder.amountMinor, starterPlan.price_monthly_inr_paise);
    assert.ok(String(createdCheckout.data.pendingOrder.gatewayOrderRef).startsWith('MBG-'));
    assert.ok(String(createdCheckout.data.checkoutUrl).includes('/checkout/tok_'));
    const directOrderId = createdCheckout.data.pendingOrder.id as string;

    // Developer submits UTR payment reference for confirmation -> needs_review (not auto-paid)
    const confirmUtrRes = await requestJson(
      baseUrl,
      'POST',
      `/api/dashboard/billing/orders/${directOrderId}/confirm`,
      { transactionId: 'UTR9988776655' },
      { Authorization: `Bearer ${tokenA}` }
    );
    assert.equal(confirmUtrRes.status, 200);
    assert.equal(confirmUtrRes.data.status, 'needs_review');
    assert.equal(confirmUtrRes.data.paid, false);

    // Subscription remains on free until settlement is confirmed
    const subStillFree = await queryOne<{ plan_code: string }>(
      db,
      `SELECT plan_code FROM subscriptions WHERE account_id = ?`,
      [aliceId]
    );
    assert.equal(subStillFree?.plan_code, 'free');

    // Seed an additional UPI checkout order for webhook + Admin settlement tests (matches gateway_order_ref too!)
    const orderId = generateId('upi');
    const orderRef = 'SA-ORDER9001';
    const gatewayOrderRef = 'MBG-GW9001TEST';
    const nowIso = new Date().toISOString();
    await executeSql(
      db,
      `INSERT INTO upi_payment_orders (id, account_id, plan_code, payment_type, order_ref, gateway_order_id, gateway_order_ref, idempotency_key, amount_minor, currency, checkout_url, status, created_at, updated_at)
       VALUES (?, ?, 'starter', 'plan_upgrade', ?, ?, ?, ?, ?, 'INR', ?, 'pending', ?, ?)`,
      [orderId, aliceId, orderRef, 'gw_ord_9001', gatewayOrderRef, 'idem_test_9001', starterPlan.price_monthly_inr_paise, 'https://pay.example/checkout/SA-ORDER9001', nowIso, nowIso]
    );

    // Webhook returns 503 when PAYMENT_WEBHOOK_SECRET is missing
    const unconfigWebhookRes = await fetch(`${baseUrl}/api/webhooks/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Payment-Signature': `sha256=${'0'.repeat(64)}` },
      body: JSON.stringify({ eventId: 'evt_unconf' }),
    });
    assert.equal(unconfigWebhookRes.status, 503);

    // Configure webhook secret
    process.env.PAYMENT_WEBHOOK_SECRET = 'upi_whsec_test_secret';

    // Payment Webhook verification checks (works cleanly without providerCode or merchantAccountId)
    const validPaymentPayload = JSON.stringify({
      eventId: 'evt_upi_001',
      eventType: 'payment.succeeded',
      orderRef,
      amountMinor: starterPlan.price_monthly_inr_paise,
      currency: 'INR',
      transactionId: 'UTR420099118822',
    });

    // Invalid signature -> 401
    const badSigRes = await fetch(`${baseUrl}/api/webhooks/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Payment-Signature': `sha256=${'a'.repeat(64)}` },
      body: validPaymentPayload,
    });
    assert.equal(badSigRes.status, 401);

    // Order not found -> 404
    const notFoundPayload = JSON.stringify({
      eventId: 'evt_upi_missing_order',
      eventType: 'payment.succeeded',
      orderRef: 'SA-DOESNOTEXIST',
      amountMinor: starterPlan.price_monthly_inr_paise,
      currency: 'INR',
      transactionId: 'UTR000',
    });
    const notFoundRes = await fetch(`${baseUrl}/api/webhooks/payments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Payment-Signature': signPaymentWebhookPayload(notFoundPayload, process.env.PAYMENT_WEBHOOK_SECRET!),
      },
      body: notFoundPayload,
    });
    assert.equal(notFoundRes.status, 404);

    // Amount/currency mismatch -> 409
    const mismatchAmountPayload = JSON.stringify({
      eventId: 'evt_upi_bad_amt',
      eventType: 'payment.succeeded',
      orderRef,
      amountMinor: 100,
      currency: 'INR',
      transactionId: 'UTR111',
    });
    const badAmtRes = await fetch(`${baseUrl}/api/webhooks/payments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Payment-Signature': signPaymentWebhookPayload(mismatchAmountPayload, process.env.PAYMENT_WEBHOOK_SECRET!),
      },
      body: mismatchAmountPayload,
    });
    assert.equal(badAmtRes.status, 409);

    // Valid payment.succeeded -> 202 Accepted, paid: false, status: 'needs_review' (NOT auto-upgraded!)
    const validSig = signPaymentWebhookPayload(validPaymentPayload, process.env.PAYMENT_WEBHOOK_SECRET!);
    const goodWebhookRes = await fetch(`${baseUrl}/api/webhooks/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Payment-Signature': validSig },
      body: validPaymentPayload,
    });
    assert.equal(goodWebhookRes.status, 202);
    const goodWebhookJson = (await goodWebhookRes.json()) as { paid?: boolean; status?: string };
    assert.equal(goodWebhookJson.paid, false);
    assert.equal(goodWebhookJson.status, 'needs_review');

    // Subscription must remain on 'free' until admin verifies settlement
    const subBeforeAdmin = await queryOne<{ plan_code: string }>(
      db,
      `SELECT plan_code FROM subscriptions WHERE account_id = ?`,
      [aliceId]
    );
    assert.equal(subBeforeAdmin?.plan_code, 'free');

    // Duplicate eventId replay must be idempotent
    const replayRes = await fetch(`${baseUrl}/api/webhooks/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Payment-Signature': validSig },
      body: validPaymentPayload,
    });
    assert.equal(replayRes.status, 202);
    const replayJson = (await replayRes.json()) as { duplicate?: boolean; paid?: boolean };
    assert.equal(replayJson.duplicate, true);
    assert.equal(replayJson.paid, false);

    // 8. User A reviews real analytics
    const dashOverview = await requestJson(baseUrl, 'GET', '/api/dashboard/overview', undefined, {
      Authorization: `Bearer ${tokenA}`,
    });
    assert.equal(dashOverview.status, 200);
    assert.equal(dashOverview.data.metrics.totalProjects, 1);
    assert.equal(dashOverview.data.metrics.totalUsers, 1);
    assert.ok(dashOverview.data.metrics.authRequests >= 4);

    // Cross-account isolation, duplicate change-email 409, 3-day free trial + auto-pay checks
    const regB = await requestJson(baseUrl, 'POST', '/api/account/register', {
      email: 'bob@example.com',
      password: 'BobPassword123!',
      name: 'Bob Intruder',
    });
    const bobId = regB.data.account.id as string;
    const tokenB = regB.data.accessToken as string;

    // Duplicate email change request returns 409 cleanly
    const dupEmailChange = await requestJson(
      baseUrl,
      'POST',
      '/api/account/change-email',
      { newEmail: 'alice@example.com' },
      { Authorization: `Bearer ${tokenB}` }
    );
    assert.equal(dupEmailChange.status, 409);

    // 3-day free trial REQUIRES Auto-Pay enabled + a valid UPI ID
    const trialNoAutoPay = await requestJson(
      baseUrl,
      'POST',
      '/api/dashboard/billing/start-trial',
      { planCode: 'starter', autoPayEnabled: false, upiId: 'bob@upi' },
      { Authorization: `Bearer ${tokenB}` }
    );
    assert.equal(trialNoAutoPay.status, 400);

    const trialNoUpi = await requestJson(
      baseUrl,
      'POST',
      '/api/dashboard/billing/start-trial',
      { planCode: 'starter', autoPayEnabled: true },
      { Authorization: `Bearer ${tokenB}` }
    );
    assert.equal(trialNoUpi.status, 400);

    // Start 3-day free trial with mandatory UPI Auto-Pay + UPI ID
    const startTrialRes = await requestJson(
      baseUrl,
      'POST',
      '/api/dashboard/billing/start-trial',
      { planCode: 'starter', autoPayEnabled: true, upiId: 'bob@upi' },
      { Authorization: `Bearer ${tokenB}` }
    );
    assert.equal(startTrialRes.status, 201);
    assert.equal(startTrialRes.data.trialStarted, true);
    assert.equal(startTrialRes.data.trialDays, 3);
    assert.equal(startTrialRes.data.autoPayEnabled, true);
    assert.equal(startTrialRes.data.upiId, 'bob@upi');

    // Disabling Auto-Pay during an active 3-day trial is blocked
    const disableTrialAutoPay = await requestJson(
      baseUrl,
      'POST',
      '/api/dashboard/billing/auto-pay',
      { autoPayEnabled: false },
      { Authorization: `Bearer ${tokenB}` }
    );
    assert.equal(disableTrialAutoPay.status, 400);

    // Second trial attempt rejected with 409
    const secondTrialRes = await requestJson(
      baseUrl,
      'POST',
      '/api/dashboard/billing/start-trial',
      { planCode: 'growth', autoPayEnabled: true, upiId: 'bob@upi' },
      { Authorization: `Bearer ${tokenB}` }
    );
    assert.equal(secondTrialRes.status, 409);

    // Expire Bob's 3-day trial and verify Auto-Pay triggers pending UPI Gateway renewal order
    const pastTrialIso = new Date(Date.now() - 60_000).toISOString();
    await executeSql(
      db,
      `UPDATE subscriptions SET trial_ends_at = ? WHERE account_id = ?`,
      [pastTrialIso, bobId]
    );
    const prevUpiBase = process.env.UPI_GATEWAY_BASE_URL;
    const prevUpiKey = process.env.UPI_GATEWAY_API_KEY;
    process.env.UPI_GATEWAY_BASE_URL = 'https://upi-gateway.test';
    process.env.UPI_GATEWAY_API_KEY = 'UPI_GATEWAY_LIVE_TEST_AUTOPAY_KEY_123456';
    const origFetchForAutoPay = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      if (urlStr === 'https://upi-gateway.test/api/v1/live/orders') {
        return new Response(
          JSON.stringify({
            order: {
              id: 'gw_autopay_ord_001',
              orderRef: 'MBG-AUTOPAY01',
              amountMinor: starterPlan.price_monthly_inr_paise,
              currency: 'INR',
              status: 'pending',
              checkoutUrl: 'https://upi-gateway.test/checkout/gw_autopay_ord_001',
            },
            idempotentReplay: false,
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return origFetchForAutoPay(input, init);
    }) as typeof fetch;

    try {
      const bobBillingAfterExpiry = await requestJson(baseUrl, 'GET', '/api/dashboard/billing', undefined, {
        Authorization: `Bearer ${tokenB}`,
      });
      assert.equal(bobBillingAfterExpiry.status, 200);
      assert.equal(bobBillingAfterExpiry.data.current.plan_code, 'free');
      assert.equal(bobBillingAfterExpiry.data.current.is_trial, 0);
      assert.equal(bobBillingAfterExpiry.data.current.status, 'past_due');
      assert.equal(bobBillingAfterExpiry.data.trialEligible, false);
      assert.equal(bobBillingAfterExpiry.data.orders.length, 1);
      assert.equal(bobBillingAfterExpiry.data.orders[0].is_autopay, 1);
      assert.equal(bobBillingAfterExpiry.data.orders[0].status, 'pending');
      assert.equal(bobBillingAfterExpiry.data.orders[0].amount_minor, starterPlan.price_monthly_inr_paise);
      assert.equal(bobBillingAfterExpiry.data.orders[0].gateway_order_ref, 'MBG-AUTOPAY01');

      // Authoritative gateway status poll returning 'paid' settles Bob's Auto-Pay order cleanly
      const bobOrderId = bobBillingAfterExpiry.data.orders[0].id as string;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = typeof input === 'string' ? input : input.toString();
        if (urlStr.startsWith('https://upi-gateway.test/api/v1/live/orders?id=')) {
          return new Response(
            JSON.stringify({
              order: {
                id: 'gw_autopay_ord_001',
                orderRef: 'MBG-AUTOPAY01',
                status: 'paid',
                amountMinor: starterPlan.price_monthly_inr_paise,
                currency: 'INR',
                providerTransactionId: 'UTR_AUTOPAY_777888',
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return origFetchForAutoPay(input, init);
      }) as typeof fetch;

      const bobStatusPoll = await requestJson(
        baseUrl,
        'GET',
        `/api/dashboard/billing/orders/${bobOrderId}/status`,
        undefined,
        { Authorization: `Bearer ${tokenB}` }
      );
      assert.equal(bobStatusPoll.status, 200);
      assert.equal(bobStatusPoll.data.order.status, 'paid');
      assert.equal(bobStatusPoll.data.order.transaction_id, 'UTR_AUTOPAY_777888');
    } finally {
      globalThis.fetch = origFetchForAutoPay;
      if (prevUpiBase === undefined) delete process.env.UPI_GATEWAY_BASE_URL;
      else process.env.UPI_GATEWAY_BASE_URL = prevUpiBase;
      if (prevUpiKey === undefined) delete process.env.UPI_GATEWAY_API_KEY;
      else process.env.UPI_GATEWAY_API_KEY = prevUpiKey;
    }

    const crossProjectRead = await requestJson(
      baseUrl,
      'GET',
      `/api/dashboard/projects/${projectId}/keys`,
      undefined,
      { Authorization: `Bearer ${tokenB}` }
    );
    assert.equal(crossProjectRead.status, 404);

    const adminAttemptByBob = await requestJson(baseUrl, 'GET', '/api/admin/overview', undefined, {
      Authorization: `Bearer ${tokenB}`,
    });
    assert.equal(adminAttemptByBob.status, 403);

    const regOwner = await requestJson(baseUrl, 'POST', '/api/account/register', {
      email: 'ChSandeep829@gmail.com',
      password: 'OwnerStrongPassword123!',
      name: 'Sandeep Owner',
    });
    assert.equal(regOwner.status, 201);
    assert.equal(regOwner.data.account.role, 'admin');
    const adminOverview = await requestJson(baseUrl, 'GET', '/api/admin/overview', undefined, {
      Authorization: `Bearer ${regOwner.data.accessToken}`,
    });
    assert.equal(adminOverview.status, 200);
    assert.equal(adminOverview.data.stats.totalAccounts, 3);

    // Allowlisted Admin approves UPI settlement -> upgrades Alice's subscription & creates INR invoice
    const approveRes = await requestJson(
      baseUrl,
      'POST',
      `/api/admin/billing/orders/${orderId}/resolve`,
      { action: 'approve', transactionId: 'UTR420099118822' },
      { Authorization: `Bearer ${regOwner.data.accessToken}` }
    );
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.data.resolved, true);
    assert.equal(approveRes.data.status, 'paid');
    assert.equal(approveRes.data.planCode, 'starter');

    const subAfterAdmin = await queryOne<{ plan_code: string; payment_provider: string }>(
      db,
      `SELECT plan_code, payment_provider FROM subscriptions WHERE account_id = ?`,
      [aliceId]
    );
    assert.equal(subAfterAdmin?.plan_code, 'starter');
    assert.equal(subAfterAdmin?.payment_provider, 'upi_gateway');

    const invoices = await queryAll<{ currency: string; amount_cents: number }>(
      db,
      `SELECT currency, amount_cents FROM billing_history WHERE account_id = ?`,
      [aliceId]
    );
    assert.equal(invoices.length, 1);
    assert.equal(invoices[0].currency, 'INR');
    assert.equal(invoices[0].amount_cents, starterPlan.price_monthly_inr_paise);

    // 9 & 10. User A logs out, old token rejected, and signs in again
    const logoutA = await requestJson(
      baseUrl,
      'POST',
      '/api/account/logout',
      {},
      { Authorization: `Bearer ${tokenA}` }
    );
    assert.equal(logoutA.status, 200);

    const afterLogoutMe = await requestJson(baseUrl, 'GET', '/api/account/me', undefined, {
      Authorization: `Bearer ${tokenA}`,
    });
    assert.equal(afterLogoutMe.status, 401);

    const reLoginA = await requestJson(baseUrl, 'POST', '/api/account/login', {
      email: 'alice@example.com',
      password: 'StrongPassword123!',
    });
    assert.equal(reLoginA.status, 200);
  } finally {
    const restore = (k: string, v: string | undefined) => {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    };
    restore('PAYMENT_WEBHOOK_SECRET', prevWebhookSecret);

    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
  }
});

test('Sandeep UPI Gateway full payment creation flow, amounts (₹1–₹25,000), idempotency, failure handling, and verification', async () => {
  const gwTmpDb = path.join(os.tmpdir(), `sandeep-upi-test-${Date.now()}.db`);
  const prevEnv = {
    BASE: process.env.UPI_GATEWAY_BASE_URL,
    KEY: process.env.UPI_GATEWAY_API_KEY,
    WEBHOOK: process.env.PAYMENT_WEBHOOK_SECRET,
    TIMEOUT: process.env.UPI_GATEWAY_TIMEOUT_MS,
  };

  let gwModeBehaviour: 'normal' | 'reject_400' | 'slow' | 'bad_json' = 'normal';
  const gatewayOrders = new Map<string, any>();
  const gatewayByIdem = new Map<string, any>();
  const receivedBodies: any[] = [];

  const gwApp = express();
  gwApp.use(express.json());
  const handleCreate = (mode: 'live' | 'test') => async (req: express.Request, res: express.Response) => {
    if (gwModeBehaviour === 'reject_400') {
      return res.status(400).json({ error: 'Merchant UPI configuration missing on gateway.' });
    }
    if (gwModeBehaviour === 'slow') {
      await new Promise((r) => setTimeout(r, 250));
    }
    if (gwModeBehaviour === 'bad_json') {
      res.status(200).setHeader('Content-Type', 'application/json');
      return res.send('not-valid-json{{{');
    }

    const expectedPrefix = mode === 'live' ? 'Bearer UPI_GATEWAY_LIVE_' : 'Bearer UPI_GATEWAY_TEST_';
    if (!String(req.headers.authorization || '').startsWith(expectedPrefix)) {
      return res.status(401).json({ error: `A valid, active ${mode} API key is required.` });
    }

    receivedBodies.push({ mode, body: req.body });
    const amountMinor = Number(req.body.amountMinor);
    if (!Number.isInteger(amountMinor) || amountMinor < 100 || amountMinor > 100_000_000) {
      return res.status(400).json({ error: 'amountMinor must be between 100 and 100000000.' });
    }

    const idem = String(req.headers['idempotency-key'] || '');
    if (idem && gatewayByIdem.has(idem)) {
      return res.status(200).json({ order: gatewayByIdem.get(idem), idempotentReplay: true });
    }

    const id = generateId(`gw_${mode}`);
    const orderRef = `MBG-${id.slice(-10).toUpperCase()}`;
    const order = {
      id,
      orderRef,
      amountMinor,
      currency: 'INR',
      status: mode === 'live' ? 'pending' : 'test_created',
      checkoutUrl: mode === 'live' ? `https://upi-gateway.example.test/checkout/${id}?sig=ok` : null,
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      mode: mode === 'live' ? 'live_upi_intent' : 'test',
      paymentInitiated: false,
      verification: 'notification_reconciliation_only',
    };
    gatewayOrders.set(id, order);
    if (idem) gatewayByIdem.set(idem, order);
    return res.status(201).json({ order, idempotentReplay: false });
  };

  gwApp.post('/api/v1/live/orders', handleCreate('live'));
  gwApp.post('/api/v1/orders', handleCreate('test'));
  gwApp.get('/api/v1/live/orders', (req, res) => {
    const id = String(req.query.id || '');
    const ord = gatewayOrders.get(id);
    if (!ord) return res.status(404).json({ error: 'Order not found' });
    return res.json({ order: ord });
  });

  const gwHttp = http.createServer(gwApp);
  await new Promise<void>((resolve) => gwHttp.listen(0, '127.0.0.1', () => resolve()));
  const gwPort = (gwHttp.address() as { port: number }).port;

  const { app, db } = await createApp(`file:${gwTmpDb}`);
  const appHttp = http.createServer(app);
  await new Promise<void>((resolve) => appHttp.listen(0, '127.0.0.1', () => resolve()));
  const appUrl = `http://127.0.0.1:${(appHttp.address() as { port: number }).port}`;

  try {
    const reg = await requestJson(appUrl, 'POST', '/api/account/register', {
      email: 'payer@example.com',
      password: 'PayerStrongPassword123!',
      name: 'Ravi Kumar',
    });
    assert.equal(reg.status, 201);
    const token = reg.data.accessToken as string;
    const payerId = reg.data.account.id as string;

    // 1. Missing API key returns 503
    delete process.env.UPI_GATEWAY_BASE_URL;
    delete process.env.UPI_GATEWAY_API_KEY;
    const noKeyRes = await requestJson(
      appUrl,
      'POST',
      '/api/dashboard/billing/payments',
      { amountRupees: 100 },
      { Authorization: `Bearer ${token}` }
    );
    assert.equal(noKeyRes.status, 503);
    assert.equal(noKeyRes.data.error, 'upi_gateway_not_configured');

    // Configure Live Gateway
    process.env.UPI_GATEWAY_BASE_URL = `http://127.0.0.1:${gwPort}`;
    process.env.UPI_GATEWAY_API_KEY = 'UPI_GATEWAY_LIVE_1234567890ABCDEFGHIJKLMNOP';
    process.env.PAYMENT_WEBHOOK_SECRET = 'test_webhook_secret_for_mbg';

    // 2. Invalid amounts rejected cleanly with 400
    for (const badAmount of [0, -5, 0.5, '12.345', 1000001, 'notanumber']) {
      const badRes = await requestJson(
        appUrl,
        'POST',
        '/api/dashboard/billing/payments',
        { amountRupees: badAmount },
        { Authorization: `Bearer ${token}` }
      );
      assert.equal(badRes.status, 400, `Expected 400 for invalid amount ${String(badAmount)}`);
    }

    // 3. Test all required amounts: ₹1, ₹10, ₹50, ₹90, ₹100, ₹500, ₹1,000, decimal ₹125.75, high ₹25,000
    const amountCases: Array<[string | number, number]> = [
      [1, 100],
      [10, 1000],
      [50, 5000],
      [90, 9000],
      [100, 10000],
      [500, 50000],
      ['1,000', 100000],
      ['125.75', 12575],
      [25000, 2500000],
    ];
    let lastPaymentId = '';
    let lastGatewayOrderId = '';
    let lastGatewayOrderRef = '';
    for (const [rupees, expectedMinor] of amountCases) {
      const res = await requestJson(
        appUrl,
        'POST',
        '/api/dashboard/billing/payments',
        { amountRupees: rupees, customerName: 'Ravi Kumar', description: `Order ₹${rupees}` },
        { Authorization: `Bearer ${token}` }
      );
      assert.equal(res.status, 201, `Expected 201 for ₹${rupees}, got ${res.status}: ${JSON.stringify(res.data)}`);
      assert.equal(res.data.payment.amountMinor, expectedMinor);
      assert.equal(res.data.payment.currency, 'INR');
      assert.equal(res.data.payment.status, 'pending');
      assert.ok(String(res.data.checkoutUrl).startsWith('https://upi-gateway.example.test/checkout/'));
      assert.ok(String(res.data.payment.gatewayOrderRef).startsWith('MBG-'));
      lastPaymentId = res.data.payment.id;
      lastGatewayOrderId = res.data.payment.gatewayOrderId;
      lastGatewayOrderRef = res.data.payment.gatewayOrderRef;
    }

    // Verify customerName & exact paise were sent in upstream gateway request
    assert.equal(receivedBodies[0].mode, 'live');
    assert.equal(receivedBodies[0].body.customerName, 'Ravi Kumar');
    assert.equal(receivedBodies[0].body.amountMinor, 100);

    // 4. Duplicate request with same Idempotency-Key returns replay cleanly without creating duplicate DB rows
    const dupIdem = 'client_idem_unique_12345';
    const firstIdem = await requestJson(
      appUrl,
      'POST',
      '/api/dashboard/billing/payments',
      { amountRupees: 90, idempotencyKey: dupIdem },
      { Authorization: `Bearer ${token}` }
    );
    assert.equal(firstIdem.status, 201);
    const secondIdem = await requestJson(
      appUrl,
      'POST',
      '/api/dashboard/billing/payments',
      { amountRupees: 90, idempotencyKey: dupIdem },
      { Authorization: `Bearer ${token}` }
    );
    assert.equal(secondIdem.status, 200);
    assert.equal(secondIdem.data.idempotentReplay, true);
    assert.equal(secondIdem.data.payment.id, firstIdem.data.payment.id);

    const conflictIdem = await requestJson(
      appUrl,
      'POST',
      '/api/dashboard/billing/payments',
      { amountRupees: 100, idempotencyKey: dupIdem },
      { Authorization: `Bearer ${token}` }
    );
    assert.equal(conflictIdem.status, 409);

    // 5. Test key (UPI_GATEWAY_TEST_*) routes cleanly to /api/v1/orders
    process.env.UPI_GATEWAY_API_KEY = 'UPI_GATEWAY_TEST_1234567890ABCDEFGHIJKLMNOP';
    const testKeyRes = await requestJson(
      appUrl,
      'POST',
      '/api/dashboard/billing/payments',
      { amountRupees: 50 },
      { Authorization: `Bearer ${token}` }
    );
    assert.equal(testKeyRes.status, 201);
    assert.equal(testKeyRes.data.payment.mode, 'test');
    assert.equal(receivedBodies[receivedBodies.length - 1].mode, 'test');

    // Switch back to Live key and verify failure modes
    process.env.UPI_GATEWAY_API_KEY = 'UPI_GATEWAY_LIVE_1234567890ABCDEFGHIJKLMNOP';

    // 6. Gateway HTTP 4xx rejection -> 502 with clear error
    gwModeBehaviour = 'reject_400';
    const rejectRes = await requestJson(
      appUrl,
      'POST',
      '/api/dashboard/billing/payments',
      { amountRupees: 90 },
      { Authorization: `Bearer ${token}` }
    );
    assert.equal(rejectRes.status, 502);
    assert.equal(rejectRes.data.error, 'upi_gateway_rejected');

    // 7. Gateway malformed JSON -> 502 invalid response
    gwModeBehaviour = 'bad_json';
    const badJsonRes = await requestJson(
      appUrl,
      'POST',
      '/api/dashboard/billing/payments',
      { amountRupees: 90 },
      { Authorization: `Bearer ${token}` }
    );
    assert.equal(badJsonRes.status, 502);
    assert.equal(badJsonRes.data.error, 'upi_gateway_invalid_response');

    // 8. Gateway timeout -> 504
    gwModeBehaviour = 'slow';
    process.env.UPI_GATEWAY_TIMEOUT_MS = '50';
    const timeoutRes = await requestJson(
      appUrl,
      'POST',
      '/api/dashboard/billing/payments',
      { amountRupees: 90 },
      { Authorization: `Bearer ${token}` }
    );
    assert.equal(timeoutRes.status, 504);
    assert.equal(timeoutRes.data.error, 'upi_gateway_timeout');
    delete process.env.UPI_GATEWAY_TIMEOUT_MS;
    gwModeBehaviour = 'normal';

    // 9. Network interruption -> 502 unreachable
    process.env.UPI_GATEWAY_BASE_URL = 'http://127.0.0.1:1';
    const netErrRes = await requestJson(
      appUrl,
      'POST',
      '/api/dashboard/billing/payments',
      { amountRupees: 90 },
      { Authorization: `Bearer ${token}` }
    );
    assert.equal(netErrRes.status, 502);
    assert.equal(netErrRes.data.error, 'upi_gateway_unreachable');
    process.env.UPI_GATEWAY_BASE_URL = `http://127.0.0.1:${gwPort}`;

    // 10. Webhook verification matches by gateway_order_ref (MBG-...) without breaking existing verification
    const mbgWebhookPayload = JSON.stringify({
      eventId: 'evt_mbg_match_001',
      eventType: 'payment.succeeded',
      orderRef: lastGatewayOrderRef,
      amountMinor: 2500000,
      currency: 'INR',
      transactionId: 'UTR_MBG_555666',
    });
    const webhookRes = await fetch(`${appUrl}/api/webhooks/payments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Payment-Signature': signPaymentWebhookPayload(mbgWebhookPayload, process.env.PAYMENT_WEBHOOK_SECRET!),
      },
      body: mbgWebhookPayload,
    });
    assert.equal(webhookRes.status, 202);
    const whJson = (await webhookRes.json()) as { paid?: boolean; status?: string };
    assert.equal(whJson.paid, false);
    assert.equal(whJson.status, 'needs_review');

    // 11. Gateway marks custom payment paid -> polling settles order and creates receipt without altering subscription tier
    gatewayOrders.get(lastGatewayOrderId).status = 'paid';
    gatewayOrders.get(lastGatewayOrderId).providerTransactionId = 'UTR_MBG_555666';
    const statusPoll = await requestJson(
      appUrl,
      'GET',
      `/api/dashboard/billing/orders/${lastPaymentId}/status`,
      undefined,
      { Authorization: `Bearer ${token}` }
    );
    assert.equal(statusPoll.status, 200);
    assert.equal(statusPoll.data.order.status, 'paid');

    const payerSub = await queryOne<{ plan_code: string }>(
      db,
      `SELECT plan_code FROM subscriptions WHERE account_id = ?`,
      [payerId]
    );
    assert.equal(payerSub?.plan_code, 'free');

    const payerInvoices = await queryAll<{ plan_code: string; amount_cents: number }>(
      db,
      `SELECT plan_code, amount_cents FROM billing_history WHERE account_id = ?`,
      [payerId]
    );
    assert.equal(payerInvoices.length, 1);
    assert.equal(payerInvoices[0].plan_code, 'custom_payment');
    assert.equal(payerInvoices[0].amount_cents, 2500000);

    // 12. ₹1 Golden Prime (1 Hour) plan: exists, creates ₹1 (100 paise) checkoutUrl, activates for 1 hour, and auto-expires to Free
    const plansRes = await requestJson(appUrl, 'GET', '/api/plans');
    assert.equal(plansRes.status, 200);
    const primePlan = (plansRes.data.plans as any[]).find((pl) => pl.code === 'prime_1h');
    assert.ok(primePlan, 'prime_1h plan must be seeded');
    assert.equal(primePlan.price_monthly_inr_paise, 100);

    const primeCheckout = await requestJson(
      appUrl,
      'POST',
      '/api/dashboard/billing/change-plan',
      { planCode: 'prime_1h' },
      { Authorization: `Bearer ${token}` }
    );
    assert.equal(primeCheckout.status, 201);
    assert.equal(primeCheckout.data.pendingOrder.planCode, 'prime_1h');
    assert.equal(primeCheckout.data.pendingOrder.amountMinor, 100);
    assert.ok(String(primeCheckout.data.checkoutUrl).startsWith('https://upi-gateway.example.test/checkout/'));

    const primeGwId = primeCheckout.data.pendingOrder.gatewayOrderId as string;
    const primeLocalId = primeCheckout.data.pendingOrder.id as string;
    gatewayOrders.get(primeGwId).status = 'paid';
    gatewayOrders.get(primeGwId).providerTransactionId = 'UTR_PRIME_1HR_001';

    const primePoll = await requestJson(
      appUrl,
      'GET',
      `/api/dashboard/billing/orders/${primeLocalId}/status`,
      undefined,
      { Authorization: `Bearer ${token}` }
    );
    assert.equal(primePoll.status, 200);
    assert.equal(primePoll.data.order.status, 'paid');

    const activePrimeSub = await queryOne<{
      plan_code: string;
      trial_used: number;
      current_period_start: string;
      current_period_end: string;
    }>(
      db,
      `SELECT plan_code, trial_used, current_period_start, current_period_end FROM subscriptions WHERE account_id = ?`,
      [payerId]
    );
    assert.equal(activePrimeSub?.plan_code, 'prime_1h');
    assert.equal(activePrimeSub?.trial_used, 0);
    const durationDiffMs =
      new Date(activePrimeSub!.current_period_end).getTime() -
      new Date(activePrimeSub!.current_period_start).getTime();
    assert.ok(durationDiffMs >= 59 * 60 * 1000 && durationDiffMs <= 61 * 60 * 1000, 'Prime pass duration must be 1 hour');

    // Once the 1-hour Prime pass expires, billing sync reverts the account back to Free
    const pastIso = new Date(Date.now() - 5000).toISOString();
    await executeSql(db, `UPDATE subscriptions SET current_period_end = ? WHERE account_id = ?`, [pastIso, payerId]);
    const afterPrimeExpiry = await requestJson(appUrl, 'GET', '/api/dashboard/billing', undefined, {
      Authorization: `Bearer ${token}`,
    });
    assert.equal(afterPrimeExpiry.status, 200);
    assert.equal(afterPrimeExpiry.data.current.plan_code, 'free');

    // 13. Returning to Billing (?sync=1) automatically settles the latest paid gateway order and exposes recentlySettledOrder
    const syncPrimeCheckout = await requestJson(
      appUrl,
      'POST',
      '/api/dashboard/billing/change-plan',
      { planCode: 'prime_1h' },
      { Authorization: `Bearer ${token}` }
    );
    assert.equal(syncPrimeCheckout.status, 201);
    const syncPrimeGwId = syncPrimeCheckout.data.pendingOrder.gatewayOrderId as string;
    const syncPrimeRef = syncPrimeCheckout.data.pendingOrder.orderRef as string;
    gatewayOrders.get(syncPrimeGwId).status = 'paid';
    gatewayOrders.get(syncPrimeGwId).providerTransactionId = 'UTR_SYNC_RETURN_001';

    const syncBillingRes = await requestJson(
      appUrl,
      'GET',
      '/api/dashboard/billing?sync=1',
      undefined,
      { Authorization: `Bearer ${token}` }
    );
    assert.equal(syncBillingRes.status, 200);
    assert.equal(syncBillingRes.data.current.plan_code, 'prime_1h');
    assert.equal(syncBillingRes.data.recentlySettledOrder?.order_ref, syncPrimeRef);
    assert.equal(syncBillingRes.data.recentlySettledOrder?.status, 'paid');
    assert.equal(syncBillingRes.data.recentlySettledOrder?.transaction_id, 'UTR_SYNC_RETURN_001');

    // 14. Returning with ?orderRef= (local SA-... or gateway MBG-...) settles & retrieves order details via by-ref endpoint
    const starterCheckout = await requestJson(
      appUrl,
      'POST',
      '/api/dashboard/billing/change-plan',
      { planCode: 'starter' },
      { Authorization: `Bearer ${token}` }
    );
    assert.equal(starterCheckout.status, 201);
    const starterGwId = starterCheckout.data.pendingOrder.gatewayOrderId as string;
    const starterLocalRef = starterCheckout.data.pendingOrder.orderRef as string;
    const starterGwRef = starterCheckout.data.pendingOrder.gatewayOrderRef as string;
    gatewayOrders.get(starterGwId).status = 'paid';
    gatewayOrders.get(starterGwId).providerTransactionId = 'UTR_BYREF_STARTER_002';

    const byLocalRefRes = await requestJson(
      appUrl,
      'GET',
      `/api/dashboard/billing/orders/by-ref/${encodeURIComponent(starterLocalRef)}/status`,
      undefined,
      { Authorization: `Bearer ${token}` }
    );
    assert.equal(byLocalRefRes.status, 200);
    assert.equal(byLocalRefRes.data.order.status, 'paid');
    assert.equal(byLocalRefRes.data.order.transaction_id, 'UTR_BYREF_STARTER_002');
    assert.equal(byLocalRefRes.data.justSettled, true);

    const byGwRefRes = await requestJson(
      appUrl,
      'GET',
      `/api/dashboard/billing/orders/by-ref/${encodeURIComponent(starterGwRef)}/status`,
      undefined,
      { Authorization: `Bearer ${token}` }
    );
    assert.equal(byGwRefRes.status, 200);
    assert.equal(byGwRefRes.data.order.order_ref, starterLocalRef);
    assert.equal(byGwRefRes.data.order.status, 'paid');
    assert.equal(byGwRefRes.data.justSettled, false);

    // Calling ?sync=1 right after settlement (e.g., webhook settled before returning to /billing) still surfaces recentlySettledOrder
    const postWebhookBillingSync = await requestJson(
      appUrl,
      'GET',
      '/api/dashboard/billing?sync=1',
      undefined,
      { Authorization: `Bearer ${token}` }
    );
    assert.equal(postWebhookBillingSync.status, 200);
    assert.equal(postWebhookBillingSync.data.recentlySettledOrder?.order_ref, starterLocalRef);
    assert.equal(postWebhookBillingSync.data.recentlySettledOrder?.status, 'paid');
  } finally {
    const restore = (k: string, v: string | undefined) => {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    };
    restore('UPI_GATEWAY_BASE_URL', prevEnv.BASE);
    restore('UPI_GATEWAY_API_KEY', prevEnv.KEY);
    restore('PAYMENT_WEBHOOK_SECRET', prevEnv.WEBHOOK);
    restore('UPI_GATEWAY_TIMEOUT_MS', prevEnv.TIMEOUT);

    await new Promise<void>((resolve) => appHttp.close(() => resolve()));
    await new Promise<void>((resolve) => gwHttp.close(() => resolve()));
    if (fs.existsSync(gwTmpDb)) fs.unlinkSync(gwTmpDb);
  }
});

test('Per-project authentication provider toggles (Google Sign-In, Email & Password, GitHub) and /v1 enforcement', async () => {
  const providersTmpDb = path.join(os.tmpdir(), `sandeep-auth-providers-test-${Date.now()}.db`);
  const { app } = await createApp(`file:${providersTmpDb}`);
  const appHttp = http.createServer(app);
  await new Promise<void>((resolve) => appHttp.listen(0, '127.0.0.1', () => resolve()));
  const { port } = appHttp.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const reg = await requestJson(baseUrl, 'POST', '/api/account/register', {
      email: 'providers.dev@example.com',
      password: 'ProvidersStrongPassword123!',
      name: 'Provider Tester',
    });
    assert.equal(reg.status, 201);
    const token = reg.data.accessToken as string;

    // Create two projects with distinct initial auth provider flags
    const p1Res = await requestJson(
      baseUrl,
      'POST',
      '/api/dashboard/projects',
      {
        name: 'Project Alpha',
        environment: 'production',
        googleEnabled: true,
        emailPasswordEnabled: true,
        githubEnabled: false,
      },
      { Authorization: `Bearer ${token}` }
    );
    assert.equal(p1Res.status, 201);
    const p1Id = p1Res.data.project.id as string;
    const p1ClientId = p1Res.data.project.public_client_id as string;

    const p2Res = await requestJson(
      baseUrl,
      'POST',
      '/api/dashboard/projects',
      {
        name: 'Project Beta',
        environment: 'staging',
        googleEnabled: false,
        emailPasswordEnabled: false,
        githubEnabled: true,
      },
      { Authorization: `Bearer ${token}` }
    );
    assert.equal(p2Res.status, 201);
    const p2Id = p2Res.data.project.id as string;

    // Verify public config lookup reflects Project Alpha accurately
    const pubAlpha = await requestJson(baseUrl, 'GET', `/api/projects/${p1ClientId}/auth-methods`);
    assert.equal(pubAlpha.status, 200);
    assert.deepEqual(pubAlpha.data.providers, {
      google: true,
      emailPassword: true,
      github: false,
    });

    // Create API keys for both projects
    const key1Res = await requestJson(
      baseUrl,
      'POST',
      `/api/dashboard/projects/${p1Id}/keys`,
      { name: 'Alpha Key', permissions: ['auth:read', 'auth:write'] },
      { Authorization: `Bearer ${token}` }
    );
    assert.equal(key1Res.status, 201);
    const alphaKey = key1Res.data.secretKey as string;

    const key2Res = await requestJson(
      baseUrl,
      'POST',
      `/api/dashboard/projects/${p2Id}/keys`,
      { name: 'Beta Key', permissions: ['auth:read', 'auth:write'] },
      { Authorization: `Bearer ${token}` }
    );
    assert.equal(key2Res.status, 201);
    const betaKey = key2Res.data.secretKey as string;

    // /v1/auth/providers returns exact per-project flags independently
    const alphaProviders = await requestJson(baseUrl, 'GET', '/v1/auth/providers', undefined, {
      'X-Sandeep-Key': alphaKey,
    });
    assert.equal(alphaProviders.status, 200);
    assert.deepEqual(alphaProviders.data.providers, {
      google: true,
      emailPassword: true,
      github: false,
    });

    const betaProviders = await requestJson(baseUrl, 'GET', '/v1/auth/providers', undefined, {
      'X-Sandeep-Key': betaKey,
    });
    assert.equal(betaProviders.status, 200);
    assert.deepEqual(betaProviders.data.providers, {
      google: false,
      emailPassword: false,
      github: true,
    });

    // Disabled Email & Password on Beta blocks register, login, and forgot-password with 403 auth_method_disabled
    const betaRegBlocked = await requestJson(
      baseUrl,
      'POST',
      '/v1/auth/register',
      { email: 'blocked@beta.test', password: 'Password123!', name: 'Blocked' },
      { 'X-Sandeep-Key': betaKey }
    );
    assert.equal(betaRegBlocked.status, 403);
    assert.equal(betaRegBlocked.data.error, 'auth_method_disabled');

    const betaLoginBlocked = await requestJson(
      baseUrl,
      'POST',
      '/v1/auth/login',
      { email: 'blocked@beta.test', password: 'Password123!' },
      { 'X-Sandeep-Key': betaKey }
    );
    assert.equal(betaLoginBlocked.status, 403);
    assert.equal(betaLoginBlocked.data.error, 'auth_method_disabled');

    // Disabled Google on Beta & disabled GitHub on Alpha both reject /v1/auth/oauth with 403 auth_method_disabled
    const betaGoogleBlocked = await requestJson(
      baseUrl,
      'POST',
      '/v1/auth/oauth',
      { provider: 'google', accessToken: 'fake_google_token_123456' },
      { 'X-Sandeep-Key': betaKey }
    );
    assert.equal(betaGoogleBlocked.status, 403);
    assert.equal(betaGoogleBlocked.data.error, 'auth_method_disabled');

    const alphaGithubBlocked = await requestJson(
      baseUrl,
      'POST',
      '/v1/auth/oauth',
      { provider: 'github', accessToken: 'fake_github_token_123456' },
      { 'X-Sandeep-Key': alphaKey }
    );
    assert.equal(alphaGithubBlocked.status, 403);
    assert.equal(alphaGithubBlocked.data.error, 'auth_method_disabled');

    // Toggle GitHub ON for Alpha and Email & Password OFF for Alpha via PATCH
    const toggleRes = await requestJson(
      baseUrl,
      'PATCH',
      `/api/dashboard/projects/${p1Id}`,
      { githubEnabled: true, emailPasswordEnabled: false },
      { Authorization: `Bearer ${token}` }
    );
    assert.equal(toggleRes.status, 200);
    assert.deepEqual(toggleRes.data.authProviders, {
      google: true,
      emailPassword: false,
      github: true,
    });

    // Alpha now rejects email/password and accepts verified GitHub OAuth
    const alphaEmailBlocked = await requestJson(
      baseUrl,
      'POST',
      '/v1/auth/login',
      { email: 'someone@alpha.test', password: 'Password123!' },
      { 'X-Sandeep-Key': alphaKey }
    );
    assert.equal(alphaEmailBlocked.status, 403);
    assert.equal(alphaEmailBlocked.data.error, 'auth_method_disabled');

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      if (urlStr === 'https://api.github.com/user') {
        return new Response(
          JSON.stringify({ email: 'octocat@github.test', name: 'Octo Cat', login: 'octocat' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      const ghOauthRes = await requestJson(
        baseUrl,
        'POST',
        '/v1/auth/oauth',
        { provider: 'github', accessToken: 'gho_valid_test_token_123456' },
        { 'X-Sandeep-Key': alphaKey }
      );
      assert.equal(ghOauthRes.status, 200);
      assert.equal(ghOauthRes.data.provider, 'github');
      assert.equal(ghOauthRes.data.user.email, 'octocat@github.test');
      assert.ok(ghOauthRes.data.accessToken);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // Beta settings remain isolated from Alpha's changes
    const betaStillIsolated = await requestJson(baseUrl, 'GET', '/v1/auth/providers', undefined, {
      'X-Sandeep-Key': betaKey,
    });
    assert.equal(betaStillIsolated.status, 200);
    assert.deepEqual(betaStillIsolated.data.providers, {
      google: false,
      emailPassword: false,
      github: true,
    });
  } finally {
    await new Promise<void>((resolve) => appHttp.close(() => resolve()));
    if (fs.existsSync(providersTmpDb)) fs.unlinkSync(providersTmpDb);
  }
});

test('Google Auth (/api/account/google-auth) creates account, handles re-login, and falls back to firebaseIdToken', async () => {
  const gTmpDb = path.join(os.tmpdir(), `sandeep-auth-google-test-${Date.now()}.db`);
  const { app } = await createApp(`file:${gTmpDb}`);
  const appHttp = http.createServer(app);
  await new Promise<void>((resolve) => appHttp.listen(0, '127.0.0.1', () => resolve()));
  const { port } = appHttp.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    if (urlStr === 'https://www.googleapis.com/oauth2/v3/userinfo') {
      const authHdr = new Headers(init?.headers).get('Authorization');
      if (authHdr === 'Bearer ya29.valid_google_access') {
        return new Response(
          JSON.stringify({ email: 'new.google.user@example.com', email_verified: true, name: 'Google User' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ error: 'invalid_token' }), { status: 401 });
    }
    if (urlStr.startsWith('https://identitytoolkit.googleapis.com/v1/accounts:lookup')) {
      return new Response(
        JSON.stringify({
          users: [{ email: 'chsandeep829@gmail.com', emailVerified: true, displayName: 'Sandeep Admin' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  try {
    // 1. First-time sign-in with Google accessToken creates developer account cleanly
    const first = await requestJson(baseUrl, 'POST', '/api/account/google-auth', {
      accessToken: 'ya29.valid_google_access',
      rememberMe: true,
    });
    assert.equal(first.status, 200);
    assert.equal(first.data.account.email, 'new.google.user@example.com');
    assert.equal(first.data.account.role, 'developer');
    assert.ok(first.data.accessToken);
    assert.ok(first.data.refreshToken);

    // 2. Subsequent sign-in with same email updates session cleanly
    const second = await requestJson(baseUrl, 'POST', '/api/account/google-auth', {
      accessToken: 'ya29.valid_google_access',
      rememberMe: true,
    });
    assert.equal(second.status, 200);
    assert.equal(second.data.account.id, first.data.account.id);

    // 3. Stale/rejected accessToken falls back to firebaseIdToken & assigns admin role for allowlisted email
    const fallbackAdmin = await requestJson(baseUrl, 'POST', '/api/account/google-auth', {
      accessToken: 'ya29.expired_token_trigger_fallback',
      firebaseIdToken: 'firebase_id_token_valid_12345',
      rememberMe: true,
    });
    assert.equal(fallbackAdmin.status, 200);
    assert.equal(fallbackAdmin.data.account.email, 'chsandeep829@gmail.com');
    assert.equal(fallbackAdmin.data.account.role, 'admin');
    assert.ok(fallbackAdmin.data.accessToken);
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise<void>((resolve) => appHttp.close(() => resolve()));
    if (fs.existsSync(gTmpDb)) fs.unlinkSync(gTmpDb);
  }
});
