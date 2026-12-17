import React, { useState } from 'react';
import { Bolt, Check, Copy, Send } from 'lucide-react';
import { apiRequest } from '../lib/api';

const SDK_SNIPPETS: Record<string, { label: string; code: string }> = {
  typescript: {
    label: 'TypeScript SDK Client',
    code: `// lib/sandeepAuth.ts (Server-side or BFF proxy — never expose secret keys in browser bundles)
export interface SandeepAuthConfig {
  baseUrl: string; // "https://auth.s-d.us.ci/v1"
  apiKey: string;  // process.env.SANDEEP_AUTH_KEY
}

export class SandeepAuthClient {
  constructor(private config: SandeepAuthConfig) {}

  private async call<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(\`\${this.config.baseUrl}\${path}\`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        'X-Sandeep-Key': this.config.apiKey,
        ...(init.headers || {}),
      },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || data.error);
    return data as T;
  }

  register(email: string, password: string, name: string) {
    return this.call('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, password, name }),
    });
  }

  verifyEmail(token: string) {
    return this.call('/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ token }),
    });
  }

  login(email: string, password: string) {
    return this.call<{ accessToken: string; refreshToken: string; user: any }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  }

  getProfile(userAccessToken: string) {
    return this.call('/auth/me', {
      headers: { 'X-User-Token': userAccessToken },
    });
  }

  logout(accessToken: string) {
    return this.call('/auth/logout', {
      method: 'POST',
      body: JSON.stringify({ accessToken }),
    });
  }
}`,
  },
  react: {
    label: 'React Protected Route & Login',
    code: `// Example React Login & Protected Route calling your server's /api/session proxy
import React, { useState } from 'react';

export function LoginScreen({ onSuccess }: { onSuccess: (token: string, user: any) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const res = await fetch('/api/session/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json();
    if (!res.ok) return setError(data.message);
    onSuccess(data.accessToken, data.user);
  }

  return (
    <form onSubmit={handleLogin}>
      <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
      <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
      {error && <p>{error}</p>}
      <button type="submit">Sign In</button>
    </form>
  );
}`,
  },
  rest: {
    label: 'cURL / REST Integration',
    code: `# 1. Register an end-user
curl -X POST https://auth.s-d.us.ci/v1/auth/register \\
  -H "Content-Type: application/json" \\
  -H "X-Sandeep-Key: YOUR_PROJECT_API_KEY" \\
  -d '{"email":"user@example.com","password":"StrongPassword123!","name":"Maya Lin"}'

# 2. Authenticate and issue JWT + Refresh Token
curl -X POST https://auth.s-d.us.ci/v1/auth/login \\
  -H "Content-Type: application/json" \\
  -H "X-Sandeep-Key: YOUR_PROJECT_API_KEY" \\
  -d '{"email":"user@example.com","password":"StrongPassword123!"}'

# 3. Validate end-user token
curl -X GET https://auth.s-d.us.ci/v1/auth/me \\
  -H "X-Sandeep-Key: YOUR_PROJECT_API_KEY" \\
  -H "X-User-Token: END_USER_JWT"`,
  },
  webhook: {
    label: 'Webhook Signature Verification',
    code: `import crypto from 'node:crypto';

export function verifySandeepWebhook(rawBody: string, signatureHeader: string, secretHash: string): boolean {
  const parts = Object.fromEntries(signatureHeader.split(',').map((kv) => kv.split('=')));
  const expected = crypto
    .createHmac('sha256', secretHash)
    .update(\`\${parts.t}.\${rawBody}\`)
    .digest('hex');
  return crypto.timingSafeEqual(Buffer.from(parts.v1 || ''), Buffer.from(expected));
}`,
  },
};

export const LowLatencyAiAssistant: React.FC = () => {
  const [prompt, setPrompt] = useState('');
  const [answer, setAnswer] = useState<{ text: string; model: string; latencyMs: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const askAssistant = async (q?: string) => {
    const query = (q ?? prompt).trim();
    if (query.length < 3) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ text: string; model: string; latencyMs: number }>('/api/ai/assist', {
        method: 'POST',
        body: { prompt: query },
      });
      setAnswer(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Assistant request failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <Bolt className="h-4 w-4 text-blue-600 dark:text-blue-400" />
          <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
            Low-Latency Integration Assistant
          </h3>
        </div>
        <span className="text-xs font-mono text-slate-500 dark:text-slate-400">gemini-3.5-flash-lite</span>
      </div>

      <div className="flex flex-wrap gap-2">
        {[
          'How do I verify an end-user token on my backend?',
          'What permissions does /v1/analytics require?',
          'How do I handle refresh token rotation?',
        ].map((preset) => (
          <button
            key={preset}
            type="button"
            onClick={() => {
              setPrompt(preset);
              askAssistant(preset);
            }}
            className="rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-1.5 text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            {preset}
          </button>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          askAssistant();
        }}
        className="flex gap-2"
      >
        <input
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Ask about endpoints, SDK setup, error codes, or webhooks..."
          className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
        />
        <button
          type="submit"
          disabled={loading || prompt.trim().length < 3}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
        >
          <Send className="h-3.5 w-3.5" />
          <span>{loading ? 'Thinking...' : 'Ask'}</span>
        </button>
      </form>

      {error && <div className="rounded-lg bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-400">{error}</div>}
      {answer && (
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            <span>Response · {answer.model}</span>
            <span>{answer.latencyMs} ms</span>
          </div>
          <div className="text-sm text-slate-700 dark:text-slate-200 whitespace-pre-wrap leading-relaxed">
            {answer.text}
          </div>
        </div>
      )}
    </div>
  );
};

export const DocumentationPage: React.FC = () => {
  const [activeTab, setActiveTab] = useState<string>('typescript');
  const [copied, setCopied] = useState(false);

  const copyCode = async (text: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <section className="mx-auto max-w-6xl px-4 sm:px-6 py-16 space-y-12">
      <div className="max-w-3xl space-y-3">
        <div className="text-xs font-medium text-blue-600 dark:text-blue-400">Developer Documentation</div>
        <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-white">
          Integrate Sandeep Auth in under five minutes
        </h1>
        <p className="text-base text-slate-600 dark:text-slate-300">
          Follow the end-to-end guide for https://auth.s-d.us.ci or query our low-latency Gemini assistant below.
        </p>
      </div>

      {/* Step-by-step guide */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {[
          {
            step: '01. Create Account & Project',
            body: 'Register at https://auth.s-d.us.ci/register, verify your email, and create a project inside the Developer Console. Configure your allowed domains and redirect URLs.',
          },
          {
            step: '02. Generate Scoped API Keys',
            body: 'Generate an API key with least-privilege scopes (auth:read, auth:write, users:manage, projects:read, analytics:read). Store the sa_live_* secret in server environment variables.',
          },
          {
            step: '03. Authenticate End Users',
            body: 'Call POST /v1/auth/register, POST /v1/auth/verify-email, and POST /v1/auth/login from your backend or BFF proxy. Never ship sa_live_* secrets in browser code.',
          },
          {
            step: '04. Validate Sessions & Webhooks',
            body: 'Pass the end-user JWT via X-User-Token to GET /v1/auth/me, rotate refresh tokens on expiry, and subscribe to signed webhooks for real-time user events.',
          },
        ].map((g) => (
          <div key={g.step} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-2">
            <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">{g.step}</h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">{g.body}</p>
          </div>
        ))}
      </div>

      {/* Copyable SDK Showcase */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 px-4 py-3">
          <div className="flex flex-wrap items-center gap-1">
            {Object.entries(SDK_SNIPPETS).map(([key, item]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === key
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => copyCode(SDK_SNIPPETS[activeTab].code)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copied ? 'Copied' : 'Copy Code'}</span>
          </button>
        </div>
        <pre className="overflow-x-auto bg-slate-950 p-6 text-xs leading-relaxed text-slate-100 font-mono">
          {SDK_SNIPPETS[activeTab].code}
        </pre>
      </div>

      {/* Troubleshooting & Error Codes */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
        <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">Common Error Codes & Troubleshooting</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
              <tr>
                <th className="py-2 pr-4">HTTP</th>
                <th className="py-2 pr-4">Error Code</th>
                <th className="py-2">Cause & Resolution</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-slate-700 dark:text-slate-300">
              <tr>
                <td className="py-2.5 pr-4 font-mono">401</td>
                <td className="py-2.5 pr-4 font-mono">invalid_api_key</td>
                <td className="py-2.5">Key is missing, revoked, or rotated. Check X-Sandeep-Key header.</td>
              </tr>
              <tr>
                <td className="py-2.5 pr-4 font-mono">403</td>
                <td className="py-2.5 pr-4 font-mono">insufficient_scope</td>
                <td className="py-2.5">Key lacks the endpoint scope (e.g. analytics:read). Issue a key with required permissions.</td>
              </tr>
              <tr>
                <td className="py-2.5 pr-4 font-mono">403</td>
                <td className="py-2.5 pr-4 font-mono">email_not_verified</td>
                <td className="py-2.5">Project enforces email verification. Call POST /v1/auth/verify-email first.</td>
              </tr>
              <tr>
                <td className="py-2.5 pr-4 font-mono">429</td>
                <td className="py-2.5 pr-4 font-mono">rate_limit_exceeded</td>
                <td className="py-2.5">Request exceeded sliding window limit. Respect the Retry-After response header.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <LowLatencyAiAssistant />
    </section>
  );
};

export const ApiReferencePage: React.FC = () => {
  const endpoints = [
    {
      method: 'POST',
      path: '/v1/auth/register',
      scope: 'auth:write',
      status: '201 Created / 409 Conflict',
      body: '{ "email": string, "password": string, "name": string, "redirectUrl"?: string }',
      response: '{ "user": { "id", "email", "name", "emailVerified", "role" }, "emailDelivery": {...} }',
    },
    {
      method: 'POST',
      path: '/v1/auth/verify-email',
      scope: 'auth:write',
      status: '200 OK / 400 Bad Request',
      body: '{ "token": string }',
      response: '{ "verified": true }',
    },
    {
      method: 'POST',
      path: '/v1/auth/login',
      scope: 'auth:write',
      status: '200 OK / 401 Unauthorized',
      body: '{ "email": string, "password": string }',
      response: '{ "accessToken": string, "refreshToken": string, "expiresIn": number, "user": {...} }',
    },
    {
      method: 'POST',
      path: '/v1/auth/refresh',
      scope: 'auth:write',
      status: '200 OK / 401 Unauthorized',
      body: '{ "refreshToken": string }',
      response: '{ "accessToken": string, "refreshToken": string, "expiresIn": number }',
    },
    {
      method: 'POST',
      path: '/v1/auth/logout',
      scope: 'auth:write',
      status: '200 OK / 401 Unauthorized',
      body: '{ "accessToken": string }',
      response: '{ "loggedOut": true }',
    },
    {
      method: 'POST',
      path: '/v1/auth/forgot-password',
      scope: 'auth:write',
      status: '200 OK',
      body: '{ "email": string }',
      response: '{ "message": string }',
    },
    {
      method: 'POST',
      path: '/v1/auth/reset-password',
      scope: 'auth:write',
      status: '200 OK / 400 Bad Request',
      body: '{ "token": string, "newPassword": string }',
      response: '{ "reset": true }',
    },
    {
      method: 'GET',
      path: '/v1/auth/me',
      scope: 'auth:read (requires X-User-Token)',
      status: '200 OK / 401 Unauthorized',
      body: 'None',
      response: '{ "user": { "id", "email", "name", "emailVerified", "role", "metadata" } }',
    },
    {
      method: 'PATCH',
      path: '/v1/auth/me',
      scope: 'auth:write (requires X-User-Token)',
      status: '200 OK',
      body: '{ "name"?: string, "metadata"?: object }',
      response: '{ "updated": true }',
    },
    {
      method: 'GET',
      path: '/v1/projects',
      scope: 'projects:read',
      status: '200 OK',
      body: 'None',
      response: '{ "project": { "id", "name", "slug", "environment", "status" } }',
    },
    {
      method: 'GET',
      path: '/v1/keys',
      scope: 'projects:read',
      status: '200 OK',
      body: 'None',
      response: '{ "keys": [{ "id", "name", "key_prefix", "permissions_json", "status", "request_count" }] }',
    },
    {
      method: 'GET',
      path: '/v1/analytics',
      scope: 'analytics:read',
      status: '200 OK / 403 Forbidden',
      body: 'None',
      response: '{ "projectId": string, "summary": { "totalRequests", "successfulRequests", "failedRequests", "avgLatencyMs" } }',
    },
  ];

  return (
    <section className="mx-auto max-w-6xl px-4 sm:px-6 py-16 space-y-10">
      <div className="space-y-3">
        <div className="text-xs font-medium text-blue-600 dark:text-blue-400">Base URL: https://auth.s-d.us.ci</div>
        <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-white">
          Versioned Authentication API Reference
        </h1>
        <p className="text-base text-slate-600 dark:text-slate-300">
          All <code className="font-mono text-sm">/v1/*</code> endpoints require a valid project key in <code className="font-mono text-sm">X-Sandeep-Key</code> or <code className="font-mono text-sm">Authorization: Bearer sa_live_...</code>.
        </p>
      </div>

      <div className="space-y-4">
        {endpoints.map((ep) => (
          <div
            key={`${ep.method}-${ep.path}`}
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-3 font-mono text-sm">
                <span className="font-bold text-blue-600 dark:text-blue-400">{ep.method}</span>
                <span className="font-semibold text-slate-900 dark:text-white">{ep.path}</span>
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                Scope: {ep.scope} · {ep.status}
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs font-mono">
              <div className="rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3">
                <div className="text-slate-500 mb-1">Request Body</div>
                <div className="text-slate-800 dark:text-slate-200 break-all">{ep.body}</div>
              </div>
              <div className="rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3">
                <div className="text-slate-500 mb-1">Response JSON</div>
                <div className="text-slate-800 dark:text-slate-200 break-all">{ep.response}</div>
              </div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
};
