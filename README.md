# Sandeep Auth

**Sandeep Auth** is an Authentication-as-a-Service (Auth SaaS) and developer identity platform owned and developed by **Sandeep Developments** (`https://auth.s-d.us.ci`).

## Core Capabilities

- **Public Marketing, Docs & Policy Site**: 15 routes including Home, Features, Pricing, Documentation, API Reference, Security, About, Contact, Privacy Policy, Terms & Conditions, Status Page, Login, Register, Forgot Password, and Email Verification, plus a 404 fallback, `robots.txt`, and `sitemap.xml`.
- **Developer & Account Authentication**: Salted `scrypt` password hashing with `crypto.timingSafeEqual`, rotating refresh sessions, device/session revocation, account deletion, and Google Sign-In (`firebase` / Google Workspace OAuth verified server-side).
- **Versioned `/v1` REST API**: Scoped SHA-256 hashed project API keys (`sa_live_*` shown once on creation/rotation), domain/redirect enforcement, end-user lifecycle (`/v1/auth/register`, `verify-email`, `login`, `refresh`, `logout`, `forgot-password`, `reset-password`, `me`), and real SQL-backed analytics.
- **Transactional Email (`gmail_workspace`)**: Branded transactional templates dispatched via connected Gmail Workspace OAuth (`gmail.send` / `gmail.readonly`, explicit user confirmation required, in-memory token only).
- **Private File Storage**: Backblaze B2 private bucket integration (`B2_*` env vars) with path-confined local private vault fallback, 10 MB limit, MIME allowlist, and SHA-256 integrity checksums.
- **Webhooks & UPI Gateway Billing**: SSRF-checked HMAC-SHA256 project webhooks and INR **UPI Gateway** checkout (`POST /api/v1/live/orders` with `Idempotency-Key`), signed payment webhook intake (`POST /api/webhooks/payments` with `X-Payment-Signature`), and allowlisted Admin settlement verification (`POST /api/admin/billing/orders/:orderId/resolve`).
- **AI Audit Triage**: Server-side Gemini (`gemini-3.5-flash-lite` via `@google/genai` Interactions API) security event summaries.
- **Platform Admin Console**: Server-enforced allowlist (`role === 'admin'` and `chsandeep829@gmail.com`).

## Local Setup

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env` and populate secrets needed for external integrations (local dev runs out of the box with `file:sandeep-auth.db` when `TURSO_DATABASE_URL` is omitted).
3. Start development server on port `3000`:
   ```bash
   npm run dev
   ```
4. Run type checks, build, and tests:
   ```bash
   npm run lint
   npm run build
   npm test
   ```

## Documentation Index

- [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) — System boundaries, database schema & transactions, security model, and `/v1` API overview.
- [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md) — Environment variables, migrations, backup/rollback procedures, quota notes, and release checklist.
