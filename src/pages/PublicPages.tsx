import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Check,
  Database,
  FileLock2,
  KeyRound,
  Lock,
  Mail,
  ShieldCheck,
  Webhook,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { GoldenPrimeLogo } from '../components/GoldenPrimeLogo';
import type { AccountInfo, AppRoute, SubscriptionPlan } from '../types';

interface PublicPageProps {
  navigate: (route: AppRoute) => void;
  account: AccountInfo | null;
}

const HERO_IMG = '/src/assets/images/hero_auth_architecture_1797483301876.jpg';
const VAULT_IMG = '/src/assets/images/security_shield_vault_1797483301764.jpg';
const STUDIO_IMG = '/src/assets/images/developer_workspace_studio_1797483302351.jpg';

const ResilientImage: React.FC<{ src: string; alt: string; className?: string }> = ({
  src,
  alt,
  className = '',
}) => {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <div
        className={`flex items-center justify-center bg-gradient-to-br from-slate-800 to-slate-950 text-slate-400 p-8 ${className}`}
      >
        <ShieldCheck className="h-12 w-12 text-blue-500" />
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
};

export const HomePage: React.FC<PublicPageProps> = ({ navigate, account }) => {
  return (
    <div>
      {/* Hero Section */}
      <section className="mx-auto max-w-7xl px-4 sm:px-6 pt-12 pb-16 lg:pt-20 lg:pb-24">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
          <div className="lg:col-span-6 flex flex-col justify-center space-y-6">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
              <span>Sandeep Developments</span>
              <span aria-hidden="true">·</span>
              <span>https://auth.s-d.us.ci</span>
            </div>

            <h1
              className="font-display font-bold tracking-tight text-slate-900 dark:text-white leading-[1.08] max-w-2xl"
              style={{ fontSize: 'clamp(2.25rem, 4vw, 3.5rem)', textWrap: 'balance' }}
            >
              Production authentication built for modern engineering teams
            </h1>

            <p className="text-base sm:text-lg text-slate-600 dark:text-slate-300 leading-relaxed max-w-xl">
              Add user registration, email verification, scoped API keys, session management, signed webhooks, and private file storage to your applications through one unified REST API and TypeScript SDK.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => navigate(account ? '/dashboard' : '/register')}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-5 py-3 text-sm font-semibold text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>{account ? 'Create Project' : 'Get Started'}</span>
                <ArrowRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => navigate('/docs')}
                className="inline-flex items-center justify-center rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-5 py-3 text-sm font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Read Documentation
              </button>
              <button
                type="button"
                onClick={() => navigate('/api-reference')}
                className="inline-flex items-center justify-center px-4 py-3 text-sm font-semibold text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
              >
                View API Reference
              </button>
            </div>
          </div>

          <div className="lg:col-span-6">
            <div className="h-full min-h-[280px] overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-900">
              <ResilientImage
                src={HERO_IMG}
                alt="Sandeep Auth cryptographic architecture vault"
                className="w-full h-full object-cover"
              />
            </div>
          </div>
        </div>

        {/* Full-width 4-column architecture strip below hero split */}
        <div className="mt-12 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 border-t border-slate-200 dark:border-slate-800 pt-8">
          <div>
            <div className="text-sm font-semibold text-slate-900 dark:text-white">01. Versioned /v1 REST API</div>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Registration, login, token refresh, verification, and session revocation out of the box.
            </p>
          </div>
          <div>
            <div className="text-sm font-semibold text-slate-900 dark:text-white">02. Hashed API Keys</div>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Secret keys display once at creation and persist exclusively as SHA-256 digests with scoped permissions.
            </p>
          </div>
          <div>
            <div className="text-sm font-semibold text-slate-900 dark:text-white">03. Project Isolation</div>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Every project owns isolated end-users, allowed origins, redirect lists, audit logs, and storage objects.
            </p>
          </div>
          <div>
            <div className="text-sm font-semibold text-slate-900 dark:text-white">04. Real Delivery & Storage</div>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Gmail Workspace & Resend transactional email dispatch paired with Backblaze B2 private file storage.
            </p>
          </div>
        </div>
      </section>

      {/* Mechanism & Capabilities Bento Grid */}
      <section className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/50 py-16 lg:py-24">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <div className="max-w-2xl space-y-3">
            <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
              Everything required to ship verified identity in one platform
            </h2>
            <p className="text-base text-slate-600 dark:text-slate-400">
              Designed by Sandeep Developments so engineering teams avoid stitching together fragile auth middleware, token stores, email templates, and audit pipelines.
            </p>
          </div>

          <div className="mt-10 grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-6 sm:p-8 flex flex-col justify-between gap-6">
              <div className="space-y-3">
                <div className="text-xs font-medium text-blue-600 dark:text-blue-400">Developer Integration</div>
                <h3 className="font-display text-xl font-bold text-slate-900 dark:text-white">
                  Drop-in TypeScript SDK and REST endpoints
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-300 max-w-xl leading-relaxed">
                  Authenticate users with scrypt password hashing, single-use verification tokens, and rotating refresh sessions. Every call enforces project-level API key scopes and origin allowlists.
                </p>
              </div>
              <pre className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-900 p-4 text-xs text-slate-100 font-mono">
{`const auth = createSandeepAuth({
  baseUrl: "https://auth.s-d.us.ci/v1",
  apiKey: process.env.SANDEEP_AUTH_SECRET_KEY // server-side only
});

const session = await auth.login({
  email: "user@company.com",
  password: userPassword
});`}
              </pre>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 overflow-hidden flex flex-col">
              <div className="h-48 overflow-hidden">
                <ResilientImage
                  src={VAULT_IMG}
                  alt="Hardware security token on slate surface"
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="p-6 space-y-2">
                <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                  Zero-trust cryptographic defaults
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                  Per-user scrypt password salts, timing-safe HMAC verification, SSRF-hardened webhooks, and strict cross-account tenant isolation.
                </p>
              </div>
            </div>
          </div>

          <div className="mt-6 grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-6 space-y-2">
              <Mail className="h-5 w-5 text-blue-600 dark:text-blue-400" />
              <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">Branded Transactional Email</h3>
              <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                Send welcome, verification, password reset, and security alert emails via your connected Gmail Workspace account with delivery logs.
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-6 space-y-2">
              <Webhook className="h-5 w-5 text-blue-600 dark:text-blue-400" />
              <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">Signed Real-Time Webhooks</h3>
              <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                Receive HMAC-SHA256 signed event payloads for user registration, email verification, and logins with automatic retry and delivery history.
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-6 space-y-2">
              <FileLock2 className="h-5 w-5 text-blue-600 dark:text-blue-400" />
              <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">Private File Vault & B2</h3>
              <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                Upload, verify SHA-256 checksums, and serve project assets from Backblaze B2 private buckets or isolated server storage.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Conversion Banner */}
      <section className="mx-auto max-w-7xl px-4 sm:px-6 py-16">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 sm:p-10 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <div className="space-y-2">
            <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
              Ready to create your first authentication project?
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Start on the Free plan with 3 projects, 10,000 MAU, and full API key & webhook access.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => navigate(account ? '/dashboard' : '/register')}
              className="rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {account ? 'Open Console' : 'Create Project'}
            </button>
            <button
              type="button"
              onClick={() => navigate('/contact')}
              className="rounded-lg border border-slate-300 dark:border-slate-700 px-5 py-2.5 text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Contact Sales
            </button>
          </div>
        </div>
      </section>
    </div>
  );
};

export const FeaturesPage: React.FC<PublicPageProps> = ({ navigate, account }) => {
  const capabilities = [
    {
      num: '01',
      icon: KeyRound,
      title: 'Scoped API Keys & Instant Rotation',
      desc: 'Issue project-scoped keys (auth:read, auth:write, users:manage, projects:read, analytics:read). Keys reveal once on creation and rotate with zero downtime.',
    },
    {
      num: '02',
      icon: Lock,
      title: 'Session Lifecycle & Device Revocation',
      desc: 'Rotating refresh tokens, configurable JWT TTLs, active session device lists, and immediate single-session or full-account revocation.',
    },
    {
      num: '03',
      icon: Database,
      title: 'Real-Time Analytics & Audit Trails',
      desc: 'Every /v1 API call writes real latency and status metrics to Turso/libSQL. Review daily traffic trends and immutable security audit events.',
    },
    {
      num: '04',
      icon: Mail,
      title: 'Branded Email Verification & Resets',
      desc: 'Single-use expiring verification and password-reset tokens dispatched via your connected Gmail Workspace.',
    },
    {
      num: '05',
      icon: Webhook,
      title: 'HMAC-Signed Event Webhooks',
      desc: 'Subscribe to user.registered, user.verified, and user.signed_in events with SSRF URL filtering, X-Sandeep-Signature headers, and retry logs.',
    },
    {
      num: '06',
      icon: FileLock2,
      title: 'Backblaze B2 Private File Vault',
      desc: 'Upload project assets with MIME validation, 10 MB limits, SHA-256 checksums, and authenticated download routes.',
    },
  ];

  return (
    <section className="mx-auto max-w-7xl px-4 sm:px-6 py-16">
      <div className="max-w-3xl space-y-4">
        <div className="text-xs font-medium text-blue-600 dark:text-blue-400">Platform Capabilities</div>
        <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-white">
          Complete identity infrastructure without vendor lock-in
        </h1>
        <p className="text-base text-slate-600 dark:text-slate-300 leading-relaxed">
          Every capability in Sandeep Auth is backed by real database persistence, parameterized SQL queries, and strict ownership validation.
        </p>
      </div>

      <div className="mt-12 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {capabilities.map((c) => {
          const Icon = c.icon;
          return (
            <div
              key={c.num}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-3"
            >
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span className="font-mono font-semibold">{c.num}</span>
                <Icon className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              </div>
              <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">{c.title}</h2>
              <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">{c.desc}</p>
            </div>
          );
        })}
      </div>

      <div className="mt-12 flex items-center gap-4">
        <button
          type="button"
          onClick={() => navigate(account ? '/dashboard' : '/register')}
          className="rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 transition-colors cursor-pointer"
        >
          {account ? 'Open Developer Console' : 'Start Free Account'}
        </button>
        <button
          type="button"
          onClick={() => navigate('/api-reference')}
          className="rounded-lg border border-slate-300 dark:border-slate-700 px-5 py-2.5 text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
        >
          Explore /v1 Endpoints
        </button>
      </div>
    </section>
  );
};

export const PricingPage: React.FC<PublicPageProps> = ({ navigate, account }) => {
  const [plans, setPlans] = useState<SubscriptionPlan[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiRequest<{ plans: SubscriptionPlan[] }>('/api/plans')
      .then((res) => setPlans(res.plans))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const formatStorage = (bytes: number) => {
    if (bytes >= 1024 ** 3) return `${Math.round(bytes / 1024 ** 3)} GB`;
    return `${Math.round(bytes / 1024 ** 2)} MB`;
  };

  return (
    <section className="mx-auto max-w-7xl px-4 sm:px-6 py-16">
      <div className="max-w-2xl space-y-3">
        <div className="text-xs font-medium text-blue-600 dark:text-blue-400">Transparent Plans</div>
        <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-white">
          Predictable pricing that scales with your user base
        </h1>
        <p className="text-base text-slate-600 dark:text-slate-300">
          Every plan includes scrypt password security, scoped API keys, and audit logs. Paid tiers include a 3-day free trial with optional UPI Auto-Pay.
        </p>
      </div>

      {loading ? (
        <div className="mt-10 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-80 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse p-6" />
          ))}
        </div>
      ) : (
        <div className="mt-10 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-5">
          {plans.map((plan) => {
            const features = JSON.parse(plan.features_json || '[]') as string[];
            const isPopular = plan.code === 'growth';
            const isPrime1h = plan.code === 'prime_1h';
            const isPaid = (plan.price_monthly_inr_paise ?? 0) > 0;
            return (
              <div
                key={plan.id}
                className={`rounded-xl border p-6 flex flex-col justify-between ${
                  isPrime1h
                    ? 'border-amber-400/80 dark:border-amber-500/70 bg-gradient-to-b from-amber-500/12 via-white to-white dark:from-amber-500/15 dark:via-slate-900 dark:to-slate-900 shadow-[0_0_24px_-10px_rgba(245,158,11,0.4)]'
                    : isPopular
                      ? 'border-blue-600 dark:border-blue-500 ring-1 ring-blue-600/20 bg-white dark:bg-slate-900'
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                }`}
              >
                <div className="space-y-4">
                  <div>
                    {isPrime1h && (
                      <div className="mb-1.5">
                        <GoldenPrimeLogo size="md" showLabel />
                      </div>
                    )}
                    <div className="text-xs text-slate-500 dark:text-slate-400">{plan.audience}</div>
                    <h2 className="mt-1 font-display text-xl font-bold text-slate-900 dark:text-white">{plan.name}</h2>
                  </div>
                  <div>
                    <div className="flex items-baseline gap-1">
                      <span className="font-display text-3xl font-bold tabular-nums text-slate-900 dark:text-white">
                        ₹{(((plan.price_monthly_inr_paise ?? 0) || 0) / 100).toLocaleString('en-IN')}
                      </span>
                      <span className="text-sm text-slate-500 dark:text-slate-400">
                        {isPrime1h ? '/ 1 hour' : '/ month'}
                      </span>
                    </div>
                    {isPrime1h ? (
                      <div className="mt-1 text-xs font-medium text-amber-600 dark:text-amber-400">
                        1-hour Golden Prime pass · ₹1 UPI
                      </div>
                    ) : (
                      isPaid && (
                        <div className="mt-1 text-xs font-medium text-blue-600 dark:text-blue-400">
                          3-day free trial · UPI Auto-Pay
                        </div>
                      )
                    )}
                  </div>

                  <div className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-1.5 text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                    <div className="flex justify-between">
                      <span>Projects</span>
                      <span className="font-mono font-semibold">{plan.project_limit}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>Monthly Active Users</span>
                      <span className="font-mono font-semibold">{plan.monthly_mau_limit.toLocaleString()}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>API Requests / mo</span>
                      <span className="font-mono font-semibold">{plan.api_request_limit.toLocaleString()}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>Private Storage</span>
                      <span className="font-mono font-semibold">{formatStorage(plan.storage_limit_bytes)}</span>
                    </div>
                  </div>

                  <ul className="space-y-2 pt-2 text-sm text-slate-600 dark:text-slate-300">
                    {features.map((f) => (
                      <li key={f} className="flex items-start gap-2">
                        <Check className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                        <span>{f}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <button
                  type="button"
                  onClick={() => navigate(account ? '/dashboard' : '/register')}
                  className={`mt-6 w-full rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors cursor-pointer ${
                    isPopular
                      ? 'bg-blue-600 text-white hover:bg-blue-700'
                      : 'border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {account ? 'Manage in Billing' : isPaid ? 'Start 3-Day Free Trial' : `Choose ${plan.name}`}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};

export const SecurityPage: React.FC<PublicPageProps> = ({ navigate }) => {
  return (
    <section className="mx-auto max-w-5xl px-4 sm:px-6 py-16 space-y-12">
      <div className="space-y-4">
        <div className="text-xs font-medium text-blue-600 dark:text-blue-400">Security Architecture</div>
        <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-white">
          Defense-in-depth at every identity boundary
        </h1>
        <p className="text-base text-slate-600 dark:text-slate-300 leading-relaxed">
          Sandeep Auth enforces strict cryptographic, isolation, and validation controls on every request at https://auth.s-d.us.ci.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {[
          {
            title: 'Password & Secret Hashing',
            body: 'Passwords are never stored in plaintext. Every password uses Node scrypt with a unique 16-byte random salt and constant-time comparison. Project API keys are hashed with SHA-256 and shown only once at generation.',
          },
          {
            title: 'Tenant & Cross-Account Isolation',
            body: 'Every project, API key, end-user, file, and webhook query verifies project ownership on the server. Cross-account access returns 404/403 with zero data leakage.',
          },
          {
            title: 'SSRF, XSS & SQL Injection Protection',
            body: 'All database queries use parameterized SQL statements via libSQL. Webhook destinations are validated against loopback and private IP ranges before delivery.',
          },
          {
            title: 'Rate Limiting & Audit Logging',
            body: 'Sliding-window rate limiters protect authentication endpoints against brute-force attempts, while immutable audit logs record every sensitive action without storing secrets.',
          },
        ].map((item) => (
          <div key={item.title} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-2">
            <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">{item.title}</h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">{item.body}</p>
          </div>
        ))}
      </div>

      <div className="flex items-center gap-4">
        <button
          type="button"
          onClick={() => navigate('/docs')}
          className="rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 transition-colors cursor-pointer"
        >
          Read Security Docs
        </button>
      </div>
    </section>
  );
};

export const AboutPage: React.FC<PublicPageProps> = ({ navigate }) => {
  return (
    <section className="mx-auto max-w-5xl px-4 sm:px-6 py-16 space-y-10">
      <div className="grid grid-cols-1 md:grid-cols-12 gap-8 items-center">
        <div className="md:col-span-6 space-y-4">
          <div className="text-xs font-medium text-blue-600 dark:text-blue-400">About Sandeep Auth</div>
          <h1 className="font-display text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
            Built and operated by Sandeep Developments
          </h1>
          <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed">
            Sandeep Auth is an independent Authentication-as-a-Service platform owned and developed by Sandeep Developments. Our mission is to give developers, startups, and enterprises complete ownership over user identity, API security, and transactional messaging at https://auth.s-d.us.ci.
          </p>
          <button
            type="button"
            onClick={() => navigate('/contact')}
            className="rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 transition-colors cursor-pointer"
          >
            Contact Sandeep Developments
          </button>
        </div>
        <div className="md:col-span-6 overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 h-72">
          <ResilientImage
            src={STUDIO_IMG}
            alt="Sandeep Developments engineering studio"
            className="w-full h-full object-cover"
          />
        </div>
      </div>
    </section>
  );
};

export const ContactPage: React.FC = () => {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [company, setCompany] = useState('');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setStatus(null);
    try {
      const res = await apiRequest<{ message: string }>('/api/contact', {
        method: 'POST',
        body: { name, email, company, subject, message },
      });
      setStatus({ type: 'ok', text: res.message });
      setName('');
      setEmail('');
      setCompany('');
      setSubject('');
      setMessage('');
    } catch (err) {
      setStatus({ type: 'err', text: err instanceof Error ? err.message : 'Unable to submit message.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mx-auto max-w-2xl px-4 sm:px-6 py-16">
      <div className="space-y-3">
        <div className="text-xs font-medium text-blue-600 dark:text-blue-400">Contact Us</div>
        <h1 className="font-display text-3xl font-bold text-slate-900 dark:text-white">
          Reach Sandeep Developments
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Questions about enterprise onboarding, security compliance, or custom limits on https://auth.s-d.us.ci? Send us a message below.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="mt-8 space-y-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Full Name</label>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Work Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Company (Optional)</label>
            <input
              value={company}
              onChange={(e) => setCompany(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Subject</label>
            <input
              required
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Message</label>
          <textarea
            required
            rows={4}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
          />
        </div>

        {status && (
          <div
            className={`rounded-lg p-3 text-sm ${
              status.type === 'ok'
                ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'bg-red-500/10 text-red-700 dark:text-red-300'
            }`}
          >
            {status.text}
          </div>
        )}

        <button
          type="submit"
          disabled={busy}
          className="rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 transition-colors disabled:opacity-50 cursor-pointer"
        >
          {busy ? 'Sending...' : 'Send Message'}
        </button>
      </form>
    </section>
  );
};

export const PrivacyPolicyPage: React.FC = () => (
  <section className="mx-auto max-w-4xl px-4 sm:px-6 py-16 space-y-6">
    <h1 className="font-display text-3xl font-bold text-slate-900 dark:text-white">Privacy Policy</h1>
    <div className="text-xs text-slate-500 dark:text-slate-400">
      Effective Date: December 2026 · Sandeep Developments · https://auth.s-d.us.ci
    </div>
    <div className="space-y-5 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
      <div className="space-y-1.5">
        <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">1. Data Collected & Purpose</h2>
        <p>
          Sandeep Developments operates the Sandeep Auth platform at https://auth.s-d.us.ci. We collect account identity records (name, email address, verification state), project configuration metadata, end-user authentication telemetry, IP addresses for rate limiting and audit logging, and uploaded project files strictly to deliver authentication and developer infrastructure services.
        </p>
      </div>
      <div className="space-y-1.5">
        <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">2. Cryptographic Safeguards</h2>
        <p>
          Passwords are salted and hashed with scrypt before persistence. Project secret API keys and webhook signing secrets are persisted exclusively as SHA-256 digests. OAuth tokens for connected Google Workspace services remain in active browser memory and are never stored in browser localStorage.
        </p>
      </div>
      <div className="space-y-1.5">
        <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">3. Retention & Account Rights</h2>
        <p>
          Account owners can inspect security audit events, revoke active device sessions, export configuration state, or permanently deactivate their account and revoke associated credentials from the Account &amp; Security console. Audit and billing records required for security forensics or financial compliance are retained for up to 365 days after account closure unless deletion is legally required earlier.
        </p>
      </div>
      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-900 p-4 text-xs text-slate-500 dark:text-slate-400">
        Notice: This policy reflects the technical data flows implemented in Sandeep Auth. Qualified legal counsel should review jurisdiction-specific clauses (GDPR, CCPA, DPA) prior to commercial launch.
      </div>
    </div>
  </section>
);

export const TermsPage: React.FC = () => (
  <section className="mx-auto max-w-4xl px-4 sm:px-6 py-16 space-y-6">
    <h1 className="font-display text-3xl font-bold text-slate-900 dark:text-white">Terms and Conditions</h1>
    <div className="text-xs text-slate-500 dark:text-slate-400">
      Last Updated: December 2026 · Sandeep Developments · https://auth.s-d.us.ci
    </div>
    <div className="space-y-5 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
      <div className="space-y-1.5">
        <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">1. Platform Usage & Key Security</h2>
        <p>
          By creating an account or integrating Sandeep Auth APIs into your applications, you agree to abide by acceptable use standards, API rate limits, and applicable data protection laws. You are responsible for safeguarding secret API keys (<code className="font-mono">sa_live_*</code>) on server-side infrastructure and never embedding secret keys inside public client bundles.
        </p>
      </div>
      <div className="space-y-1.5">
        <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">2. Subscriptions, Billing & Refunds</h2>
        <p>
          Paid subscriptions (Starter, Growth, Business) offer a one-time 3-day free trial with optional UPI Auto-Pay renewal and are billed monthly in INR via UPI Gateway hosted checkout, activating only upon verified settlement confirmation. Downgrades or Auto-Pay cancellation take effect from the Billing console. Billing disputes or refund requests within 14 days of a verified payment can be submitted via the Contact page.
        </p>
      </div>
      <div className="space-y-1.5">
        <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">3. Suspension & Service Continuity</h2>
        <p>
          Sandeep Developments reserves the right to suspend accounts engaging in abusive traffic, credential stuffing, or unauthorized probing against platform infrastructure.
        </p>
      </div>
      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-900 p-4 text-xs text-slate-500 dark:text-slate-400">
        Notice: Qualified legal counsel should review liability caps, SLA commitments, and governing law provisions prior to commercial launch.
      </div>
    </div>
  </section>
);

export const StatusPage: React.FC = () => {
  const [statusData, setStatusData] = useState<{
    overall: string;
    domain: string;
    checkedAt: string;
    components: Array<{ name: string; status: string; detail: string }>;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [statusError, setStatusError] = useState<string | null>(null);

  const loadStatus = () => {
    setLoading(true);
    setStatusError(null);
    apiRequest<any>('/api/status')
      .then((res) => setStatusData(res))
      .catch((err) => setStatusError(err instanceof Error ? err.message : 'Unable to fetch system status.'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadStatus();
  }, []);

  return (
    <section className="mx-auto max-w-4xl px-4 sm:px-6 py-16 space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="text-xs font-medium text-blue-600 dark:text-blue-400">Live Infrastructure Telemetry</div>
          <h1 className="font-display text-3xl font-bold text-slate-900 dark:text-white">Sandeep Auth System Status</h1>
        </div>
        <button
          type="button"
          onClick={loadStatus}
          className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
        >
          Refresh Checks
        </button>
      </div>

      {statusError ? (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-6 text-sm text-red-600 dark:text-red-400">
          {statusError}
        </div>
      ) : loading || !statusData ? (
        <div className="h-64 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
      ) : (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex items-center justify-between">
            <div>
              <div className="text-sm font-semibold text-slate-900 dark:text-white">
                Overall Status: <span className="capitalize text-emerald-600 dark:text-emerald-400">{statusData.overall}</span>
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
                {statusData.domain} · Checked {new Date(statusData.checkedAt).toLocaleTimeString()}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800">
            {statusData.components.map((comp) => (
              <div key={comp.name} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-white">{comp.name}</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">{comp.detail}</div>
                </div>
                <span
                  className={`text-xs font-semibold capitalize ${
                    comp.status === 'operational'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-amber-600 dark:text-amber-400'
                  }`}
                >
                  {comp.status}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};

export const NotFoundPage: React.FC<PublicPageProps> = ({ navigate }) => (
  <section className="mx-auto max-w-2xl px-4 sm:px-6 py-24 text-center space-y-4">
    <div className="font-mono text-sm font-semibold text-blue-600 dark:text-blue-400">HTTP 404</div>
    <h1 className="font-display text-3xl font-bold text-slate-900 dark:text-white">Page not found</h1>
    <p className="text-sm text-slate-600 dark:text-slate-400">
      The requested route does not exist on Sandeep Auth (https://auth.s-d.us.ci).
    </p>
    <button
      type="button"
      onClick={() => navigate('/')}
      className="inline-flex items-center justify-center rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 cursor-pointer"
    >
      Return Home
    </button>
  </section>
);
