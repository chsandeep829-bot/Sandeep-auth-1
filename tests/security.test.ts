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

function signStripeTestPayload(payload: string, secret: string, timestampSec = Math.floor(Date.now() / 1000)) {
  const sig = crypto.createHmac('sha256', secret).update(`${timestampSec}.${payload}`).digest('hex');
  return `t=${timestampSec},v1=${sig}`;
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

test('Full security, token hygiene, Stripe webhook, file storage, isolation, and admin allowlist suite', async () => {
  const prevStripeWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_sandeep_auth_secret';

  const { app, db } = await createApp(`file:${tmpDbPath}`);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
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

    // 3. User A logs in
    const loginA = await requestJson(baseUrl, 'POST', '/api/account/login', {
      email: 'alice@example.com',
      password: 'StrongPassword123!',
    });
    assert.equal(loginA.status, 200);
    const tokenA = loginA.data.accessToken as string;
    assert.ok(tokenA);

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

    // Verified Stripe Webhook checks
    const starterPlan = await queryOne<{ price_monthly_cents: number }>(
      db,
      `SELECT price_monthly_cents FROM subscription_plans WHERE code = 'starter'`
    );
    assert.ok(starterPlan);

    const validStripePayload = JSON.stringify({
      id: 'evt_test_starter_001',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_001',
          amount_total: starterPlan.price_monthly_cents,
          currency: 'usd',
          payment_status: 'paid',
          metadata: { account_id: aliceId, plan_code: 'starter' },
        },
      },
    });

    // Invalid signature rejected
    const badSigRes = await fetch(`${baseUrl}/api/webhooks/stripe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': 't=123,v1=deadbeef' },
      body: validStripePayload,
    });
    assert.equal(badSigRes.status, 400);

    // Amount mismatch rejected even with valid signature
    const mismatchPayload = JSON.stringify({
      id: 'evt_test_mismatch',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_bad_amt',
          amount_total: 100,
          currency: 'usd',
          payment_status: 'paid',
          metadata: { account_id: aliceId, plan_code: 'starter' },
        },
      },
    });
    const mismatchRes = await fetch(`${baseUrl}/api/webhooks/stripe`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Stripe-Signature': signStripeTestPayload(mismatchPayload, process.env.STRIPE_WEBHOOK_SECRET!),
      },
      body: mismatchPayload,
    });
    assert.equal(mismatchRes.status, 400);

    // Valid signature activates subscription & logs invoice
    const validSig = signStripeTestPayload(validStripePayload, process.env.STRIPE_WEBHOOK_SECRET!);
    const goodWebhookRes = await fetch(`${baseUrl}/api/webhooks/stripe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': validSig },
      body: validStripePayload,
    });
    assert.equal(goodWebhookRes.status, 200);

    const subAfter = await queryOne<{ plan_code: string; payment_provider: string }>(
      db,
      `SELECT plan_code, payment_provider FROM subscriptions WHERE account_id = ?`,
      [aliceId]
    );
    assert.equal(subAfter?.plan_code, 'starter');
    assert.equal(subAfter?.payment_provider, 'stripe');

    // Duplicate webhook delivery must be idempotent
    const replayRes = await fetch(`${baseUrl}/api/webhooks/stripe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': validSig },
      body: validStripePayload,
    });
    assert.equal(replayRes.status, 200);
    const replayJson = (await replayRes.json()) as { duplicate?: boolean };
    assert.equal(replayJson.duplicate, true);
    const invoices = await queryAll(db, `SELECT id FROM billing_history WHERE account_id = ?`, [aliceId]);
    assert.equal(invoices.length, 1);

    // 8. User A reviews real analytics
    const dashOverview = await requestJson(baseUrl, 'GET', '/api/dashboard/overview', undefined, {
      Authorization: `Bearer ${tokenA}`,
    });
    assert.equal(dashOverview.status, 200);
    assert.equal(dashOverview.data.metrics.totalProjects, 1);
    assert.equal(dashOverview.data.metrics.totalUsers, 1);
    assert.ok(dashOverview.data.metrics.authRequests >= 4);

    // Cross-account isolation & admin allowlist checks
    const regB = await requestJson(baseUrl, 'POST', '/api/account/register', {
      email: 'bob@example.com',
      password: 'BobPassword123!',
      name: 'Bob Intruder',
    });
    const tokenB = regB.data.accessToken as string;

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
    if (prevStripeWebhookSecret === undefined) {
      delete process.env.STRIPE_WEBHOOK_SECRET;
    } else {
      process.env.STRIPE_WEBHOOK_SECRET = prevStripeWebhookSecret;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
  }
});
