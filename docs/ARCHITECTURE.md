# Sandeep Auth Architecture

## 1. Service Boundaries

| Layer | Implementation | Responsibility |
| --- | --- | --- |
| **Frontend SPA** | React 19, TypeScript, Tailwind CSS v4 (`src/`) | Public marketing/docs pages, auth views, Developer Console, Admin Console. Access JWTs & Gmail tokens stay strictly in React memory; rotating refresh sessions persist across reloads. |
| **HTTP API & Middleware** | Express (`server.ts`, `server/routes/*`) | Helmet headers, CORS origin filtering with credentials, sliding-window rate limiting, Zod validation, server-side auth & ownership checks. |
| **Identity & Cryptography** | `server/security.ts`, `server/middleware.ts` | `scrypt` password hashing (16-byte random salt + `timingSafeEqual`), HMAC-SHA256 JWT signing (`SESSION_SECRET`), rotating 30-day `HttpOnly` refresh sessions (`POST /api/account/refresh`), SHA-256 hashing of API keys & action tokens, SSRF URL validation, admin allowlist (`chsandeep829@gmail.com`). |
| **Database Layer** | `@libsql/client` (`server/db.ts`, `server/migrations.ts`) | Turso / libSQL persistence with parameterized queries, foreign keys, indexes, check constraints, versioned migrations, and `withTransaction()` for multi-step mutations. |
| **Transactional Email** | `server/email.ts`, `src/lib/firebaseGmail.ts` | Branded templates sent via Google Workspace Gmail API (`gmail_workspace`, user-confirmed, in-memory token); delivery attempts logged in `email_delivery_logs`. |
| **File Storage** | `server/storage.ts` | Backblaze B2 private bucket API (`b2_authorize_account`, `b2_get_upload_url`, `b2_delete_file_version`) with path-confined local `storage_private/` fallback. |
| **Payments & Settlement** | `server/routes/dashboard.ts`, `server/routes/upiWebhook.ts`, `server/routes/admin.ts` | UPI checkout order creation (Gateway `POST /api/v1/live/orders` with `Idempotency-Key` & INR `amountMinor`, or direct merchant UPI checkout), developer UTR confirmation (`POST /api/dashboard/billing/orders/:orderId/confirm`), authoritative gateway status polling, signed webhook intake (`POST /api/webhooks/payments` with `X-Payment-Signature`), mandatory UPI Auto-Pay on 3-day trials, and Admin settlement approval (`POST /api/admin/billing/orders/:orderId/resolve`). |
| **AI Event Triage** | `server/gemini.ts` | Server-side `@google/genai` Interactions API (`gemini-3.5-flash-lite`, `store: false`, `User-Agent: aistudio-build`). |

## 2. Database & Transaction Model

Schema migrations live in `server/migrations.ts` and record applied versions in `schema_migrations`:
- `001_initial_schema`: `accounts`, `user_preferences`, `account_sessions`, `action_tokens`, `projects`, `project_credentials`, `api_keys`, `project_users`, `project_sessions`, `project_action_tokens`, `project_files`, `webhooks`, `webhook_deliveries`, `auth_requests_log`, `audit_events`, `email_delivery_logs`, `subscription_plans`, `subscriptions`, `billing_history`, `contact_submissions`, `platform_settings`.
- `002_seed_plans_and_settings`: Seeds `free`, `starter`, `growth`, `business` plans and `registration_enabled` / `maintenance_mode` settings.
- `003_upi_gateway_billing`: Adds `price_monthly_inr_paise` (`49900`, `199900`, `499900`) to `subscription_plans` and creates `upi_payment_orders`, `payment_webhook_events`, and `android_notification_events`.
- `004_three_day_trial_autopay`: Adds 3-day free trial (`is_trial`, `trial_started_at`, `trial_ends_at`, `trial_used`) and mandatory UPI Auto-Pay mandate (`auto_pay_enabled`, `auto_pay_upi_id`, `auto_pay_mandate_ref`) columns to `subscriptions` and `upi_payment_orders`, synced via `server/billingTrial.ts`.

Multi-table mutations (account registration, Google sign-up, email verification, password reset, email change, account deletion, project create/update/delete, API key rotation, end-user registration/login/reset, payment/notification intake, gateway settlement polling, and Admin settlement approval) run inside `withTransaction(db, async (tx) => ...)`.

## 3. Token & Webhook Security Hygiene

- Verification and password-reset tokens are generated with 24 random bytes, stored strictly as SHA-256 hashes, single-use, and **never returned in unauthenticated HTTP responses**. Sandeep Auth owns all token creation, expiry, and single-use validation.
- `POST /api/webhooks/payments` validates `X-Payment-Signature: sha256=<64-hex-HMAC>` over the exact UTF-8 raw body using `PAYMENT_WEBHOOK_SECRET`, checks `amountMinor` + `currency === 'INR'`, deduplicates on `eventId`, and records `payment.succeeded` strictly as `needs_review` (`202`, `paid: false`).
- Paid subscriptions activate only after authoritative UPI Gateway settlement verification or explicit allowlisted Admin settlement approval via `POST /api/admin/billing/orders/:orderId/resolve` (`approve`).
- Outbound project webhooks block loopback, RFC1918 private networks, IPv6 unique-local/link-local addresses, and cloud metadata IPs (`169.254.169.254`).
