import { generateOpaqueToken } from './security.ts';

export const GATEWAY_MIN_AMOUNT_MINOR = 100; // ₹1.00
export const GATEWAY_MAX_AMOUNT_MINOR = 100_000_000; // ₹10,00,000.00
export const DEFAULT_GATEWAY_TIMEOUT_MS = 15_000;

export type GatewayMode = 'live' | 'test';

export interface GatewayConfig {
  baseUrl: string;
  apiKey: string;
  mode: GatewayMode;
  createOrderPath: string;
  getOrderPath: string;
}

export interface CreateGatewayOrderInput {
  accountId: string;
  localOrderId: string;
  orderRef: string;
  idempotencyKey: string;
  amountMinor: number;
  description: string;
  customerName: string;
  expiresInMinutes?: number;
  timeoutMs?: number;
}

export interface GatewayOrderResult {
  gatewayOrderId: string;
  gatewayOrderRef: string | null;
  amountMinor: number;
  currency: string;
  status: string;
  checkoutUrl: string | null;
  upiIntentUrl: string | null;
  expiresAt: string | null;
  mode: GatewayMode;
  idempotentReplay: boolean;
}

export type CreateGatewayOrderResponse =
  | { ok: true; data: GatewayOrderResult }
  | { ok: false; httpStatus: number; code: string; message: string };

export type PollGatewayOrderResponse =
  | {
      ok: true;
      data: {
        gatewayOrderId: string;
        gatewayOrderRef: string | null;
        amountMinor: number | null;
        currency: string;
        status: string;
        providerTransactionId: string | null;
        paidAt: string | null;
      };
    }
  | { ok: false; httpStatus: number; code: string; message: string };

const BLOCKED_LOG_KEYS = new Set([
  'apikey',
  'api_key',
  'authorization',
  'token',
  'password',
  'secret',
  'upiid',
  'upi_id',
  'email',
  'customernumber',
  'phone',
]);

export function logPaymentEvent(event: string, fields: Record<string, unknown>, level: 'info' | 'error' = 'info'): void {
  const safeFields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (BLOCKED_LOG_KEYS.has(k.toLowerCase())) continue;
    if (v !== undefined) safeFields[k] = v;
  }
  const line = JSON.stringify({
    timestamp: new Date().toISOString(),
    service: 'sandeep-upi-gateway',
    event,
    ...safeFields,
  });
  if (level === 'error') {
    console.error(line);
  } else {
    console.log(line);
  }
}

export function parseRupeesToPaise(
  input: unknown
): { ok: true; amountMinor: number; normalizedRupees: string } | { ok: false; message: string } {
  if (input === null || input === undefined) {
    return { ok: false, message: 'Payment amount in INR is required.' };
  }
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) {
      return { ok: false, message: 'Payment amount must be a valid finite number.' };
    }
  } else if (typeof input !== 'string') {
    return { ok: false, message: 'Payment amount must be a valid number or numeric string.' };
  }

  let raw = String(input).trim();
  if (!raw) {
    return { ok: false, message: 'Payment amount in INR is required.' };
  }
  if (raw.startsWith('₹')) {
    raw = raw.slice(1).trim();
  }
  // Allow Indian/standard comma grouping such as "1,000" or "1,00,000"
  if (/^\d{1,3}(?:,\d{2,3})+(?:\.\d+)?$/.test(raw)) {
    raw = raw.replace(/,/g, '');
  }

  if (!/^\d+(?:\.\d+)?$/.test(raw)) {
    return {
      ok: false,
      message: 'Enter a valid positive INR amount (e.g. 1, 50, 90, 100, 500, or 125.50).',
    };
  }

  const [wholePart, fracPart = ''] = raw.split('.');
  if (fracPart.length > 2) {
    return {
      ok: false,
      message: 'Payment amount supports at most 2 decimal places (paise precision).',
    };
  }

  const wholeNum = Number(wholePart);
  const paiseNum = Number(fracPart.padEnd(2, '0'));
  const amountMinor = wholeNum * 100 + paiseNum;

  if (!Number.isSafeInteger(amountMinor)) {
    return { ok: false, message: 'Payment amount exceeds supported numeric precision.' };
  }
  if (amountMinor < GATEWAY_MIN_AMOUNT_MINOR) {
    return {
      ok: false,
      message: `Minimum payment amount is ₹${(GATEWAY_MIN_AMOUNT_MINOR / 100).toFixed(2)}.`,
    };
  }
  if (amountMinor > GATEWAY_MAX_AMOUNT_MINOR) {
    return {
      ok: false,
      message: `Maximum single UPI Gateway payment amount is ₹${(GATEWAY_MAX_AMOUNT_MINOR / 100).toLocaleString('en-IN')}.`,
    };
  }

  return {
    ok: true,
    amountMinor,
    normalizedRupees: (amountMinor / 100).toFixed(2),
  };
}

export function validateAmountMinor(
  amountMinor: unknown
): { ok: true; amountMinor: number } | { ok: false; message: string } {
  if (typeof amountMinor !== 'number' || !Number.isInteger(amountMinor)) {
    return { ok: false, message: 'amountMinor must be an integer in paise.' };
  }
  if (amountMinor < GATEWAY_MIN_AMOUNT_MINOR) {
    return {
      ok: false,
      message: `Minimum payment amount is ₹${(GATEWAY_MIN_AMOUNT_MINOR / 100).toFixed(2)} (${GATEWAY_MIN_AMOUNT_MINOR} paise).`,
    };
  }
  if (amountMinor > GATEWAY_MAX_AMOUNT_MINOR) {
    return {
      ok: false,
      message: `Maximum payment amount is ₹${(GATEWAY_MAX_AMOUNT_MINOR / 100).toLocaleString('en-IN')} (${GATEWAY_MAX_AMOUNT_MINOR} paise).`,
    };
  }
  return { ok: true, amountMinor };
}

export function detectGatewayMode(apiKey: string, envMode?: string): GatewayMode {
  if (
    /^UPI_GATEWAY_TEST_/i.test(apiKey) ||
    /^(test_|sk_test_|ug_test_)/i.test(apiKey) ||
    envMode?.trim().toLowerCase() === 'test'
  ) {
    return 'test';
  }
  return 'live';
}

export function isValidGatewayCheckoutUrl(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    if (u.protocol === 'https:') return true;
    if (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function resolveGatewayConfig():
  | { ok: true; config: GatewayConfig }
  | { ok: false; httpStatus: number; code: string; message: string } {
  const baseUrlRaw = process.env.UPI_GATEWAY_BASE_URL?.trim().replace(/\/+$/, '') || '';
  const apiKey = process.env.UPI_GATEWAY_API_KEY?.trim() || '';

  if (!baseUrlRaw || !apiKey) {
    return {
      ok: false,
      httpStatus: 503,
      code: 'upi_gateway_not_configured',
      message:
        'Sandeep UPI Gateway is not configured on this server. Set UPI_GATEWAY_BASE_URL and UPI_GATEWAY_API_KEY in server environment secrets.',
    };
  }

  let parsedBase: URL;
  try {
    parsedBase = new URL(baseUrlRaw);
  } catch {
    return {
      ok: false,
      httpStatus: 503,
      code: 'upi_gateway_invalid_config',
      message: 'UPI_GATEWAY_BASE_URL is not a valid URL.',
    };
  }

  const isLocalHost = parsedBase.hostname === 'localhost' || parsedBase.hostname === '127.0.0.1';
  if (parsedBase.protocol !== 'https:' && !(parsedBase.protocol === 'http:' && isLocalHost)) {
    return {
      ok: false,
      httpStatus: 503,
      code: 'upi_gateway_insecure_url',
      message: 'UPI_GATEWAY_BASE_URL must use HTTPS (or http://127.0.0.1 / localhost for local testing).',
    };
  }

  if (/\s/.test(apiKey) || apiKey.length < 12) {
    return {
      ok: false,
      httpStatus: 503,
      code: 'upi_gateway_invalid_api_key',
      message: 'UPI_GATEWAY_API_KEY appears malformed or truncated.',
    };
  }

  const mode = detectGatewayMode(apiKey, process.env.UPI_GATEWAY_MODE);
  const pathPrefix = mode === 'test' ? '/api/v1/orders' : '/api/v1/live/orders';

  return {
    ok: true,
    config: {
      baseUrl: baseUrlRaw,
      apiKey,
      mode,
      createOrderPath: pathPrefix,
      getOrderPath: pathPrefix,
    },
  };
}

export function generateSafeOrderRef(prefix = 'SA'): string {
  const token = generateOpaqueToken(6)
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase()
    .slice(0, 8);
  return `${prefix}-${token.padEnd(8, '0')}`;
}

export function sanitizeIdempotencyKey(rawKey?: string | null): string | null {
  if (!rawKey) return null;
  const trimmed = rawKey.trim();
  if (/^[A-Za-z0-9._:-]{8,100}$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

export function buildOptionalUpiIntentUrl(params: {
  orderRef: string;
  amountMinor: number;
  description: string;
}): string | null {
  const merchantVpa = process.env.UPI_MERCHANT_VPA?.trim();
  if (!merchantVpa) return null;
  const rupees = (params.amountMinor / 100).toFixed(2);
  return `upi://pay?pa=${encodeURIComponent(merchantVpa)}&pn=${encodeURIComponent('Sandeep Auth')}&tr=${encodeURIComponent(params.orderRef)}&tn=${encodeURIComponent(params.description.slice(0, 80))}&am=${rupees}&cu=INR`;
}

export async function createGatewayOrder(input: CreateGatewayOrderInput): Promise<CreateGatewayOrderResponse> {
  const resolved = resolveGatewayConfig();
  if (!resolved.ok) {
    logPaymentEvent(
      'payment.creation_failed',
      {
        accountId: input.accountId,
        localOrderId: input.localOrderId,
        orderRef: input.orderRef,
        amountMinor: input.amountMinor,
        reason: resolved.code,
      },
      'error'
    );
    return resolved;
  }

  const { config } = resolved;
  const endpointUrl = `${config.baseUrl}${config.createOrderPath}`;
  const description = input.description.trim().slice(0, 120) || 'Sandeep Auth UPI Payment';
  const customerName = input.customerName.trim().slice(0, 100) || 'Customer';
  const expiresInMinutes = Math.min(43200, Math.max(5, Math.floor(input.expiresInMinutes ?? 60)));
  const timeoutMs = input.timeoutMs ?? Number(process.env.UPI_GATEWAY_TIMEOUT_MS || DEFAULT_GATEWAY_TIMEOUT_MS);

  const requestBody = {
    amountMinor: input.amountMinor,
    currency: 'INR' as const,
    description,
    customerName,
    expiresInMinutes,
  };

  logPaymentEvent('payment.gateway_request_initiated', {
    accountId: input.accountId,
    localOrderId: input.localOrderId,
    orderRef: input.orderRef,
    amountMinor: input.amountMinor,
    currency: 'INR',
    mode: config.mode,
    endpoint: config.createOrderPath,
    expiresInMinutes,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();

  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(endpointUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
        'Idempotency-Key': input.idempotencyKey,
      },
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    const isTimeout = err instanceof Error && err.name === 'AbortError';
    const code = isTimeout ? 'upi_gateway_timeout' : 'upi_gateway_unreachable';
    const httpStatus = isTimeout ? 504 : 502;
    const message = isTimeout
      ? `Sandeep UPI Gateway request timed out after ${timeoutMs}ms.`
      : `Unable to reach Sandeep UPI Gateway: ${err instanceof Error ? err.message : 'network error'}`;

    logPaymentEvent(
      'payment.creation_failed',
      {
        accountId: input.accountId,
        localOrderId: input.localOrderId,
        orderRef: input.orderRef,
        mode: config.mode,
        reason: code,
        durationMs: Date.now() - startedAt,
      },
      'error'
    );
    return { ok: false, httpStatus, code, message };
  } finally {
    clearTimeout(timer);
  }

  logPaymentEvent('payment.gateway_http_status', {
    accountId: input.accountId,
    localOrderId: input.localOrderId,
    orderRef: input.orderRef,
    mode: config.mode,
    httpStatus: upstreamRes.status,
    durationMs: Date.now() - startedAt,
  });

  let rawBodyText = '';
  try {
    rawBodyText = await upstreamRes.text();
  } catch {
    rawBodyText = '';
  }

  let parsedRaw: Record<string, any> | null = null;
  if (rawBodyText) {
    try {
      const candidate = JSON.parse(rawBodyText);
      if (candidate && typeof candidate === 'object') {
        parsedRaw = candidate as Record<string, any>;
      }
    } catch {
      parsedRaw = null;
    }
  }

  if (!upstreamRes.ok) {
    const rejectionMessage =
      (parsedRaw && (parsedRaw.error || parsedRaw.message || parsedRaw.detail)) ||
      `Sandeep UPI Gateway rejected order creation with HTTP ${upstreamRes.status}.`;
    logPaymentEvent(
      'payment.gateway_rejected',
      {
        accountId: input.accountId,
        localOrderId: input.localOrderId,
        orderRef: input.orderRef,
        mode: config.mode,
        httpStatus: upstreamRes.status,
        reason: String(rejectionMessage).slice(0, 200),
      },
      'error'
    );
    return {
      ok: false,
      httpStatus: 502,
      code: 'upi_gateway_rejected',
      message: String(rejectionMessage),
    };
  }

  if (!parsedRaw) {
    logPaymentEvent(
      'payment.creation_failed',
      {
        accountId: input.accountId,
        localOrderId: input.localOrderId,
        orderRef: input.orderRef,
        mode: config.mode,
        httpStatus: upstreamRes.status,
        reason: 'invalid_json_response',
      },
      'error'
    );
    return {
      ok: false,
      httpStatus: 502,
      code: 'upi_gateway_invalid_response',
      message: 'Sandeep UPI Gateway returned a malformed non-JSON response.',
    };
  }

  // Real gateway returns { order: { id, orderRef, amountMinor, currency, status, checkoutUrl, ... }, idempotentReplay }
  const orderObj = (
    parsedRaw.order && typeof parsedRaw.order === 'object'
      ? parsedRaw.order
      : parsedRaw.data && typeof parsedRaw.data === 'object'
        ? parsedRaw.data
        : parsedRaw
  ) as Record<string, any>;

  const gatewayOrderId =
    typeof orderObj.id === 'string' && orderObj.id.trim()
      ? orderObj.id.trim()
      : typeof orderObj.orderId === 'string' && orderObj.orderId.trim()
        ? orderObj.orderId.trim()
        : typeof orderObj.order_id === 'string' && orderObj.order_id.trim()
          ? orderObj.order_id.trim()
          : null;

  if (!gatewayOrderId) {
    logPaymentEvent(
      'payment.creation_failed',
      {
        accountId: input.accountId,
        localOrderId: input.localOrderId,
        orderRef: input.orderRef,
        mode: config.mode,
        reason: 'missing_gateway_order_id',
      },
      'error'
    );
    return {
      ok: false,
      httpStatus: 502,
      code: 'upi_gateway_invalid_response',
      message: 'Sandeep UPI Gateway response did not include order.id.',
    };
  }

  const returnedAmount =
    orderObj.amountMinor !== undefined
      ? Number(orderObj.amountMinor)
      : orderObj.amount_minor !== undefined
        ? Number(orderObj.amount_minor)
        : input.amountMinor;

  if (!Number.isInteger(returnedAmount) || returnedAmount !== input.amountMinor) {
    logPaymentEvent(
      'payment.creation_failed',
      {
        accountId: input.accountId,
        localOrderId: input.localOrderId,
        orderRef: input.orderRef,
        gatewayOrderId,
        requestedAmountMinor: input.amountMinor,
        returnedAmountMinor: returnedAmount,
        reason: 'amount_mismatch',
      },
      'error'
    );
    return {
      ok: false,
      httpStatus: 502,
      code: 'upi_gateway_amount_mismatch',
      message: 'Sandeep UPI Gateway returned an amountMinor that does not match the requested payment amount.',
    };
  }

  const rawCheckoutUrl =
    orderObj.checkoutUrl || orderObj.checkout_url || orderObj.paymentUrl || orderObj.payment_url || null;
  let checkoutUrl: string | null = null;
  if (typeof rawCheckoutUrl === 'string' && rawCheckoutUrl.trim()) {
    const candidateUrl = rawCheckoutUrl.trim();
    if (!isValidGatewayCheckoutUrl(candidateUrl)) {
      logPaymentEvent(
        'payment.creation_failed',
        {
          accountId: input.accountId,
          localOrderId: input.localOrderId,
          orderRef: input.orderRef,
          gatewayOrderId,
          reason: 'invalid_checkout_url_protocol',
        },
        'error'
      );
      return {
        ok: false,
        httpStatus: 502,
        code: 'upi_gateway_invalid_checkout_url',
        message: 'Sandeep UPI Gateway returned an unsafe or invalid checkoutUrl.',
      };
    }
    checkoutUrl = candidateUrl;
  }

  const gatewayOrderRef =
    typeof orderObj.orderRef === 'string' && orderObj.orderRef.trim()
      ? orderObj.orderRef.trim()
      : typeof orderObj.order_ref === 'string' && orderObj.order_ref.trim()
        ? orderObj.order_ref.trim()
        : null;

  const rawIntentUrl = orderObj.upiIntentUrl || orderObj.upi_intent || orderObj.intentUrl || null;
  const upiIntentUrl =
    typeof rawIntentUrl === 'string' && rawIntentUrl.trim().startsWith('upi://')
      ? rawIntentUrl.trim()
      : buildOptionalUpiIntentUrl({
          orderRef: gatewayOrderRef || input.orderRef,
          amountMinor: input.amountMinor,
          description,
        });

  const returnedStatus =
    typeof orderObj.status === 'string' && orderObj.status.trim()
      ? orderObj.status.trim().toLowerCase()
      : 'pending';

  const expiresAt = typeof orderObj.expiresAt === 'string' ? orderObj.expiresAt : null;

  logPaymentEvent('payment.gateway_response', {
    accountId: input.accountId,
    localOrderId: input.localOrderId,
    orderRef: input.orderRef,
    gatewayOrderId,
    gatewayOrderRef,
    amountMinor: returnedAmount,
    currency: String(orderObj.currency || 'INR').toUpperCase(),
    gatewayStatus: returnedStatus,
    mode: config.mode,
    hasCheckoutUrl: Boolean(checkoutUrl),
    hasUpiIntent: Boolean(upiIntentUrl),
    idempotentReplay: Boolean(parsedRaw.idempotentReplay),
  });

  if (checkoutUrl) {
    logPaymentEvent('payment.checkout_url_generated', {
      accountId: input.accountId,
      localOrderId: input.localOrderId,
      orderRef: input.orderRef,
      gatewayOrderId,
      gatewayOrderRef,
      mode: config.mode,
    });
  }

  return {
    ok: true,
    data: {
      gatewayOrderId,
      gatewayOrderRef,
      amountMinor: returnedAmount,
      currency: String(orderObj.currency || 'INR').toUpperCase(),
      status: returnedStatus,
      checkoutUrl,
      upiIntentUrl,
      expiresAt,
      mode: config.mode,
      idempotentReplay: Boolean(parsedRaw.idempotentReplay),
    },
  };
}

export async function pollGatewayOrderStatus(
  gatewayOrderId: string,
  timeoutMs = 10_000
): Promise<PollGatewayOrderResponse> {
  const resolved = resolveGatewayConfig();
  if (!resolved.ok) return resolved;

  const { config } = resolved;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(`${config.baseUrl}${config.getOrderPath}?id=${encodeURIComponent(gatewayOrderId)}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
      },
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    return {
      ok: false,
      httpStatus: 502,
      code: 'upi_gateway_unreachable',
      message: err instanceof Error ? err.message : 'Unable to reach Sandeep UPI Gateway.',
    };
  } finally {
    clearTimeout(timer);
  }

  const parsedRaw = (await upstreamRes.json().catch(() => null)) as Record<string, any> | null;
  if (!upstreamRes.ok || !parsedRaw) {
    return {
      ok: false,
      httpStatus: 502,
      code: 'upi_gateway_status_error',
      message: parsedRaw?.error || parsedRaw?.message || `Gateway returned HTTP ${upstreamRes.status}.`,
    };
  }

  const orderObj = (
    parsedRaw.order && typeof parsedRaw.order === 'object'
      ? parsedRaw.order
      : parsedRaw.data && typeof parsedRaw.data === 'object'
        ? parsedRaw.data
        : parsedRaw
  ) as Record<string, any>;

  const status = String(orderObj.status || '').trim().toLowerCase();
  const providerTransactionId =
    orderObj.providerTransactionId ||
    orderObj.transactionId ||
    orderObj.transaction_id ||
    orderObj.utr ||
    null;

  return {
    ok: true,
    data: {
      gatewayOrderId: String(orderObj.id || gatewayOrderId),
      gatewayOrderRef: typeof orderObj.orderRef === 'string' ? orderObj.orderRef : null,
      amountMinor:
        orderObj.amountMinor !== undefined
          ? Number(orderObj.amountMinor)
          : orderObj.amount_minor !== undefined
            ? Number(orderObj.amount_minor)
            : null,
      currency: orderObj.currency ? String(orderObj.currency).toUpperCase() : 'INR',
      status,
      providerTransactionId: providerTransactionId ? String(providerTransactionId) : null,
      paidAt: typeof orderObj.paidAt === 'string' ? orderObj.paidAt : null,
    },
  };
}
