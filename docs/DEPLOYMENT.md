# Deployment & Operations Guide

## 1. Environment Variables (`.env.example`)

Configure these variables via platform secrets (never commit `.env` or secret values):

| Variable | Required | Purpose |
| --- | --- | --- |
| `APP_URL` | Recommended | Public base URL (`https://auth.s-d.us.ci`) for CORS and UPI Gateway checkout callback/return URLs. |
| `SESSION_SECRET` | Production Required | 32+ byte random secret for signing account and end-user JWTs. When unset in local dev, an ephemeral per-process key is generated. |
| `TURSO_DATABASE_URL` | Production Required | libSQL/Turso endpoint URL (`libsql://...`). Defaults to `file:sandeep-auth.db` locally. |
| `TURSO_AUTH_TOKEN` | With Turso | Authentication token for remote Turso database. |
| `GEMINI_API_KEY` | For AI Triage | Server-side API key for `@google/genai` (`gemini-3.5-flash-lite`). |
| `UPI_GATEWAY_BASE_URL` | For UPI Payments | Sandeep UPI Gateway base URL (e.g. `https://upi-gateway.fancy-sunset-3893.workers.dev`) for `POST /api/v1/live/orders` and `POST /api/v1/orders`. |
| `UPI_GATEWAY_API_KEY` | For UPI Payments | Sandeep UPI Gateway Bearer API key (`UPI_GATEWAY_LIVE_...` for live checkout links or `UPI_GATEWAY_TEST_...` for test mode). |
| `PAYMENT_WEBHOOK_SECRET` | For Webhooks | Shared HMAC-SHA256 secret verifying `X-Payment-Signature` on `POST /api/webhooks/payments`. |
| `B2_KEY_ID`, `B2_APPLICATION_KEY`, `B2_BUCKET_ID`, `B2_BUCKET_NAME` | For B2 Storage | Backblaze B2 credentials for private bucket storage (falls back to `storage_private/` when unset). |

## 2. Build & Production Startup

```bash
npm ci
npm run lint
npm run build
NODE_ENV=production PORT=3000 npm start
```

`npm start` executes `node server.ts` on Node v22+, runs pending idempotent migrations via `runMigrations(db)`, mounts `/api/*` and `/v1/*` handlers, and serves `dist/` static assets (including `robots.txt` and `sitemap.xml`).

## 3. Webhook Registration

- **UPI Payment Webhook**: Point your UPI Gateway webhook delivery URL to `POST https://<your-domain>/api/webhooks/payments` (`Content-Type: application/json`, signed with `X-Payment-Signature: sha256=<64-hex-hmac>` using `PAYMENT_WEBHOOK_SECRET`). Note that `server.ts` mounts `express.raw({ type: 'application/json' })` on this route before global JSON parsing so HMAC signatures verify against exact UTF-8 bytes.
- **Admin Settlement Verification**: Allowlisted owner accounts (`chsandeep829@gmail.com`) review `pending` / `needs_review` UPI orders in the Admin Console Billing table and approve/reject settlement explicitly.

## 4. Database Migrations, Backups & Rollback

- **Migrations**: `runMigrations(db)` runs on startup inside `createApp()` and only applies migrations not yet recorded in `schema_migrations`. Keep all future migrations additive and backward-compatible (`003_upi_gateway_billing` adds `price_monthly_inr_paise` and UPI tables without dropping existing data).
- **Backups**: Before applying destructive schema changes or major releases in production, create a Turso snapshot/dump (`turso db shell <db> ".dump" > backup.sql` or Turso Point-in-Time Recovery). For local SQLite, copy `sandeep-auth.db` while writes are quiesced.
- **Rollback**:
  1. Restore the previous application container/deployment artifact.
  2. If a schema change requires reverting data, restore from the pre-release Turso snapshot or PITR timestamp rather than dropping tables in-place.
  3. Rotate `SESSION_SECRET` or `PAYMENT_WEBHOOK_SECRET` if compromise is suspected.

## 5. Operational Limits & Quotas

- **Upload limit**: 10 MB per file (`MAX_FILE_BYTES`), 15 MB JSON body cap, restricted MIME allowlist (`server/storage.ts`).
- **Rate limiters**: Account auth endpoints allow 30 requests / 15 min per IP; `/v1/*` endpoints allow 120 requests / min per IP (`server/security.ts`).
- **Transactional Email**: Sent via user-connected Google Workspace Gmail (`gmail_workspace` OAuth `gmail.send` / `gmail.readonly`, in-memory token).
- **Plan limits**: Enforced server-side against `subscription_plans` (`project_limit` on `POST /api/dashboard/projects`).
- **Legal readiness**: Review `PrivacyPolicyPage` and `TermsPage` (`src/pages/PublicPages.tsx`) with qualified legal counsel prior to commercial launch.
