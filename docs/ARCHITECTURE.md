# Sandeep Auth Architecture

## 1. Service Boundaries

| Layer | Implementation | Responsibility |
| --- | --- | --- |
| **Frontend SPA** | React 19, TypeScript, Tailwind CSS v4 (`src/`) | Public marketing/docs pages, auth views, Developer Console, Admin Console. Session JWTs & Gmail tokens stay strictly in React memory. |
| **HTTP API & Middleware** | Express (`server.ts`, `server/routes/*`) | Helmet headers, CORS origin filtering, sliding-window rate limiting, Zod validation, server-side auth & ownership checks. |
| **Identity & Cryptography** | `server/security.ts`, `server/middleware.ts` | `scrypt` password hashing (16-byte random salt + `timingSafeEqual`), HMAC-SHA256 JWT signing (`SESSION_SECRET`), SHA-256 hashing of API keys & action tokens, SSRF URL validation, admin allowlist (`chsandeep829@gmail.com`). |
| **Database Layer** | `@libsql/client` (`server/db.ts`, `server/migrations.ts`) | Turso / libSQL persistence with parameterized queries, foreign keys, indexes, check constraints, versioned migrations, and `withTransaction()` for multi-step mutations. |
| **Transactional Email** | `server/email.ts`, `src/lib/firebaseGmail.ts` | Branded templates sent via Google Workspace Gmail API (user-confirmed) or Resend; delivery attempts logged in `email_delivery_logs`. |
| **File Storage** | `server/storage.ts` | Backblaze B2 private bucket API (`b2_authorize_account`, `b2_get_upload_url`, `b2_delete_file_version`) with path-confined local `storage_private/` fallback. |
| **Payments** | `server/routes/dashboard.ts`, `server/routes/stripeWebhook.ts` | Stripe Checkout session creation and verified raw-body webhook fulfillment (`Stripe-Signature` HMAC + 300s timestamp tolerance + invoice idempotency). |
| **AI Event Triage** | `server/gemini.ts` | Server-side `@google/genai` Interactions API (`gemini-3.5-flash-lite`, `store: false`, `User-Agent: aistudio-build`). |

## 2. Database & Transaction Model

Schema migrations live in `server/migrations.ts` and record applied versions in `schema_migrations`:
- `001_initial_schema`: `accounts`, `user_preferences`, `account_sessions`, `action_tokens`, `projects`, `project_credentials`, `api_keys`, `project_users`, `project_sessions`, `project_action_tokens`, `project_files`, `webhooks`, `webhook_deliveries`, `auth_requests_log`, `audit_events`, `email_delivery_logs`, `subscription_plans`, `subscriptions`, `billing_history`, `contact_submissions`, `platform_settings`.
- `002_seed_plans_and_settings`: Seeds `free`, `starter`, `growth`, `business` plans and `registration_enabled` / `maintenance_mode` settings.

Multi-table mutations (account registration, Google sign-up, email verification, password reset, email change, account deletion, project create/update/delete, API key rotation, end-user registration/login/reset, and Stripe subscription activation) run inside `withTransaction(db, async (tx) => ...)`.

## 3. Token & Webhook Security Hygiene

- Verification and password-reset tokens are generated with 24 random bytes, stored strictly as SHA-256 hashes, single-use, and **never returned in unauthenticated HTTP responses**.
- Paid subscriptions activate **only** via verified `POST /api/webhooks/stripe` events matching `subscription_plans.price_monthly_cents` and `usd` currency, deduplicated on `INV-<event.id>`.
- Outbound project webhooks block loopback, RFC1918 private networks, IPv6 unique-local/link-local addresses, and cloud metadata IPs (`169.254.169.254`).
