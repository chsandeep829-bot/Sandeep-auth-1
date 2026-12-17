import type { Client } from '@libsql/client';

interface Migration {
  version: string;
  name: string;
  statements: string[];
}

const MIGRATIONS: Migration[] = [
  {
    version: '001_initial_schema',
    name: 'Initial Sandeep Auth platform tables, indexes, and constraints',
    statements: [
      `PRAGMA foreign_keys = ON;`,
      `CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        password_hash TEXT,
        auth_provider TEXT NOT NULL DEFAULT 'password',
        role TEXT NOT NULL DEFAULT 'developer' CHECK (role IN ('developer', 'admin')),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'deleted')),
        email_verified INTEGER NOT NULL DEFAULT 0,
        last_login_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      );`,
      `CREATE INDEX IF NOT EXISTS idx_accounts_email ON accounts(email);`,
      `CREATE INDEX IF NOT EXISTS idx_accounts_status ON accounts(status);`,

      `CREATE TABLE IF NOT EXISTS account_sessions (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        refresh_token_hash TEXT NOT NULL UNIQUE,
        user_agent TEXT,
        ip_address TEXT,
        expires_at TEXT NOT NULL,
        revoked_at TEXT,
        created_at TEXT NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_account_sessions_account ON account_sessions(account_id);`,

      `CREATE TABLE IF NOT EXISTS action_tokens (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK (type IN ('verify_email', 'reset_password', 'change_email')),
        token_hash TEXT NOT NULL UNIQUE,
        payload_json TEXT,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        created_at TEXT NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_action_tokens_account ON action_tokens(account_id);`,

      `CREATE TABLE IF NOT EXISTS user_preferences (
        account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
        theme TEXT NOT NULL DEFAULT 'dark' CHECK (theme IN ('light', 'dark')),
        email_notifications INTEGER NOT NULL DEFAULT 1,
        security_alerts INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );`,

      `CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        environment TEXT NOT NULL DEFAULT 'production' CHECK (environment IN ('development', 'staging', 'production')),
        allowed_domains_json TEXT NOT NULL DEFAULT '[]',
        redirect_urls_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'deleted')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_projects_owner ON projects(owner_id);`,

      `CREATE TABLE IF NOT EXISTS project_credentials (
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        public_client_id TEXT NOT NULL UNIQUE,
        jwt_issuer TEXT NOT NULL DEFAULT 'https://auth.s-d.us.ci',
        session_ttl_seconds INTEGER NOT NULL DEFAULT 3600,
        require_email_verification INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );`,

      `CREATE TABLE IF NOT EXISTS api_keys (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        key_prefix TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE,
        permissions_json TEXT NOT NULL DEFAULT '["auth:read","auth:write"]',
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
        request_count INTEGER NOT NULL DEFAULT 0,
        last_used_at TEXT,
        revoked_at TEXT,
        created_at TEXT NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_api_keys_project ON api_keys(project_id);`,

      `CREATE TABLE IF NOT EXISTS project_users (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        email_verified INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
        role TEXT NOT NULL DEFAULT 'user',
        metadata_json TEXT NOT NULL DEFAULT '{}',
        last_login_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(project_id, email)
      );`,
      `CREATE INDEX IF NOT EXISTS idx_project_users_project ON project_users(project_id);`,

      `CREATE TABLE IF NOT EXISTS project_sessions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        project_user_id TEXT NOT NULL REFERENCES project_users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        refresh_token_hash TEXT NOT NULL UNIQUE,
        ip_address TEXT,
        user_agent TEXT,
        expires_at TEXT NOT NULL,
        revoked_at TEXT,
        created_at TEXT NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_project_sessions_user ON project_sessions(project_user_id);`,

      `CREATE TABLE IF NOT EXISTS project_action_tokens (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        project_user_id TEXT NOT NULL REFERENCES project_users(id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK (type IN ('verify_email', 'reset_password')),
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        created_at TEXT NOT NULL
      );`,

      `CREATE TABLE IF NOT EXISTS project_files (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        uploader_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        filename TEXT NOT NULL,
        storage_key TEXT NOT NULL,
        storage_provider TEXT NOT NULL DEFAULT 'private_local_vault',
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        sha256_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_project_files_project ON project_files(project_id);`,

      `CREATE TABLE IF NOT EXISTS webhooks (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        url TEXT NOT NULL,
        events_json TEXT NOT NULL,
        secret_prefix TEXT NOT NULL,
        secret_hash TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
        created_at TEXT NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_webhooks_project ON webhooks(project_id);`,

      `CREATE TABLE IF NOT EXISTS webhook_deliveries (
        id TEXT PRIMARY KEY,
        webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
        event_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        response_status INTEGER,
        attempt_count INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL CHECK (status IN ('delivered', 'failed', 'pending')),
        error_message TEXT,
        delivered_at TEXT,
        created_at TEXT NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_webhook ON webhook_deliveries(webhook_id);`,

      `CREATE TABLE IF NOT EXISTS audit_events (
        id TEXT PRIMARY KEY,
        account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
        project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
        actor_email TEXT NOT NULL,
        action TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        resource_id TEXT,
        ip_address TEXT,
        metadata_json TEXT,
        created_at TEXT NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_audit_events_account ON audit_events(account_id);`,
      `CREATE INDEX IF NOT EXISTS idx_audit_events_project ON audit_events(project_id);`,
      `CREATE INDEX IF NOT EXISTS idx_audit_events_created ON audit_events(created_at);`,

      `CREATE TABLE IF NOT EXISTS auth_requests_log (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        api_key_id TEXT REFERENCES api_keys(id) ON DELETE SET NULL,
        endpoint TEXT NOT NULL,
        method TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        success INTEGER NOT NULL,
        latency_ms INTEGER NOT NULL,
        ip_address TEXT,
        created_at TEXT NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_auth_requests_project_created ON auth_requests_log(project_id, created_at);`,

      `CREATE TABLE IF NOT EXISTS subscription_plans (
        id TEXT PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        audience TEXT NOT NULL,
        price_monthly_cents INTEGER NOT NULL,
        project_limit INTEGER NOT NULL,
        monthly_mau_limit INTEGER NOT NULL,
        api_request_limit INTEGER NOT NULL,
        storage_limit_bytes INTEGER NOT NULL,
        features_json TEXT NOT NULL
      );`,

      `CREATE TABLE IF NOT EXISTS subscriptions (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
        plan_code TEXT NOT NULL REFERENCES subscription_plans(code),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'past_due', 'canceled')),
        current_period_start TEXT NOT NULL,
        current_period_end TEXT NOT NULL,
        payment_provider TEXT,
        external_ref TEXT,
        updated_at TEXT NOT NULL
      );`,

      `CREATE TABLE IF NOT EXISTS billing_history (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        plan_code TEXT NOT NULL,
        amount_cents INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'usd',
        status TEXT NOT NULL,
        invoice_number TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL
      );`,

      `CREATE TABLE IF NOT EXISTS email_delivery_logs (
        id TEXT PRIMARY KEY,
        account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
        project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
        recipient_email TEXT NOT NULL,
        template_type TEXT NOT NULL,
        subject TEXT NOT NULL,
        provider TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('sent', 'failed', 'queued', 'unconfigured')),
        provider_message_id TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_email_logs_account ON email_delivery_logs(account_id);`,

      `CREATE TABLE IF NOT EXISTS platform_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_by TEXT,
        updated_at TEXT NOT NULL
      );`,

      `CREATE TABLE IF NOT EXISTS contact_submissions (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        company TEXT,
        subject TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at TEXT NOT NULL
      );`,
    ],
  },
  {
    version: '002_seed_plans_and_settings',
    name: 'Seed subscription plans and baseline platform settings idempotently',
    statements: [
      `INSERT OR IGNORE INTO subscription_plans (id, code, name, audience, price_monthly_cents, project_limit, monthly_mau_limit, api_request_limit, storage_limit_bytes, features_json) VALUES
        ('plan_free', 'free', 'Free', 'For solo builders & prototypes', 0, 3, 10000, 50000, 104857600, '["Email & Password Auth","3 Projects","10,000 Monthly Active Users","50,000 API Requests/mo","100 MB Private File Vault","Community Support"]'),
        ('plan_starter', 'starter', 'Starter', 'For early-stage teams', 2900, 10, 50000, 500000, 2147483648, '["Everything in Free","10 Projects","50,000 Monthly Active Users","500,000 API Requests/mo","2 GB Private File Vault","Signed Webhooks & Audit Retention"]'),
        ('plan_growth', 'growth', 'Growth', 'For scaling operations', 9900, 50, 250000, 3000000, 21474836480, '["Everything in Starter","50 Projects","250,000 Monthly Active Users","3M API Requests/mo","20 GB Backblaze B2 Storage","Custom Domains & Priority Email"]'),
        ('plan_business', 'business', 'Business', 'For enterprise organizations', 29900, 250, 1000000, 20000000, 107374182400, '["Everything in Growth","250 Projects","1,000,000 Monthly Active Users","20M API Requests/mo","100 GB Backblaze B2 Storage","Dedicated Security SLA & RBAC"]');`,

      `INSERT OR IGNORE INTO platform_settings (key, value_json, updated_by, updated_at) VALUES
        ('registration_enabled', '{"enabled":true}', 'system', '2026-01-01T00:00:00.000Z'),
        ('maintenance_mode', '{"enabled":false,"message":""}', 'system', '2026-01-01T00:00:00.000Z'),
        ('default_rate_limit_rpm', '{"requestsPerMinute":120}', 'system', '2026-01-01T00:00:00.000Z'),
        ('official_domain', '{"domain":"https://auth.s-d.us.ci"}', 'system', '2026-01-01T00:00:00.000Z');`,
    ],
  },
  {
    version: '003_upi_gateway_billing',
    name: 'Add INR pricing column, UPI Gateway payment orders, webhook events, and Android notification logs',
    statements: [
      `ALTER TABLE subscription_plans ADD COLUMN price_monthly_inr_paise INTEGER NOT NULL DEFAULT 0;`,
      `UPDATE subscription_plans SET price_monthly_inr_paise = 49900 WHERE code = 'starter' AND price_monthly_inr_paise = 0;`,
      `UPDATE subscription_plans SET price_monthly_inr_paise = 199900 WHERE code = 'growth' AND price_monthly_inr_paise = 0;`,
      `UPDATE subscription_plans SET price_monthly_inr_paise = 499900 WHERE code = 'business' AND price_monthly_inr_paise = 0;`,

      `CREATE TABLE IF NOT EXISTS upi_payment_orders (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        plan_code TEXT NOT NULL REFERENCES subscription_plans(code),
        order_ref TEXT NOT NULL UNIQUE,
        gateway_order_id TEXT UNIQUE,
        idempotency_key TEXT NOT NULL UNIQUE,
        amount_minor INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'INR',
        checkout_url TEXT,
        upi_intent_url TEXT,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'pending_verification', 'needs_review', 'paid', 'failed')),
        provider_code TEXT,
        transaction_id TEXT,
        verified_by TEXT,
        verified_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_upi_orders_account ON upi_payment_orders(account_id, created_at);`,
      `CREATE INDEX IF NOT EXISTS idx_upi_orders_status ON upi_payment_orders(status);`,

      `CREATE TABLE IF NOT EXISTS payment_webhook_events (
        id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL UNIQUE,
        event_type TEXT NOT NULL CHECK (event_type IN ('payment.succeeded', 'payment.failed', 'payment.pending')),
        order_ref TEXT NOT NULL,
        amount_minor INTEGER NOT NULL,
        currency TEXT NOT NULL,
        transaction_id TEXT,
        provider_code TEXT,
        merchant_account_id TEXT,
        recorded_status TEXT NOT NULL,
        created_at TEXT NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_payment_webhooks_order ON payment_webhook_events(order_ref);`,

      `CREATE TABLE IF NOT EXISTS android_notification_events (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL CHECK (source IN ('google_pay', 'bank_sms', 'test')),
        title TEXT,
        message TEXT NOT NULL,
        sender TEXT,
        app TEXT,
        received_at TEXT,
        matched_order_ref TEXT,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      );`,
    ],
  },
  {
    version: '004_three_day_trial_autopay',
    name: 'Add 3-day free trial and UPI AutoPay mandate columns to subscriptions and orders',
    statements: [
      `ALTER TABLE subscriptions ADD COLUMN is_trial INTEGER NOT NULL DEFAULT 0;`,
      `ALTER TABLE subscriptions ADD COLUMN trial_started_at TEXT;`,
      `ALTER TABLE subscriptions ADD COLUMN trial_ends_at TEXT;`,
      `ALTER TABLE subscriptions ADD COLUMN trial_used INTEGER NOT NULL DEFAULT 0;`,
      `ALTER TABLE subscriptions ADD COLUMN auto_pay_enabled INTEGER NOT NULL DEFAULT 0;`,
      `ALTER TABLE subscriptions ADD COLUMN auto_pay_upi_id TEXT;`,
      `ALTER TABLE subscriptions ADD COLUMN auto_pay_mandate_ref TEXT;`,
      `ALTER TABLE upi_payment_orders ADD COLUMN is_autopay INTEGER NOT NULL DEFAULT 0;`,
      `ALTER TABLE upi_payment_orders ADD COLUMN mandate_ref TEXT;`,
    ],
  },
  {
    version: '005_gateway_payment_orders',
    name: 'Add gateway orderRef, payment_type, mode, description, customer_name, expires_at, and error_message to upi_payment_orders',
    statements: [
      `ALTER TABLE upi_payment_orders ADD COLUMN payment_type TEXT NOT NULL DEFAULT 'plan_upgrade';`,
      `ALTER TABLE upi_payment_orders ADD COLUMN gateway_order_ref TEXT;`,
      `ALTER TABLE upi_payment_orders ADD COLUMN gateway_mode TEXT;`,
      `ALTER TABLE upi_payment_orders ADD COLUMN description TEXT;`,
      `ALTER TABLE upi_payment_orders ADD COLUMN customer_name TEXT;`,
      `ALTER TABLE upi_payment_orders ADD COLUMN expires_at TEXT;`,
      `ALTER TABLE upi_payment_orders ADD COLUMN error_message TEXT;`,
      `CREATE INDEX IF NOT EXISTS idx_upi_orders_gateway_ref ON upi_payment_orders(gateway_order_ref);`,
    ],
  },
  {
    version: '006_golden_prime_1h_plan',
    name: 'Seed ₹1 Golden Prime 1-hour subscription tier',
    statements: [
      `INSERT OR IGNORE INTO subscription_plans
        (id, code, name, audience, price_monthly_cents, price_monthly_inr_paise, project_limit, monthly_mau_limit, api_request_limit, storage_limit_bytes, features_json)
       VALUES
        ('plan_prime_1h', 'prime_1h', 'Prime (1 Hour)', '1-Hour Golden Prime Pass · Instant ₹1 Access', 1, 100, 50, 250000, 3000000, 21474836480,
         '["1-Hour Full Golden Prime Access","50 Projects","250,000 Monthly Active Users","3M API Requests/mo","20 GB Private File Vault","Auto-expires after 1 hour"]');`,
    ],
  },
  {
    version: '007_project_auth_providers',
    name: 'Add per-project Google Sign-In, Email & Password, and GitHub toggle columns plus end-user auth_provider',
    statements: [
      `ALTER TABLE project_credentials ADD COLUMN google_enabled INTEGER NOT NULL DEFAULT 1;`,
      `ALTER TABLE project_credentials ADD COLUMN email_password_enabled INTEGER NOT NULL DEFAULT 1;`,
      `ALTER TABLE project_credentials ADD COLUMN github_enabled INTEGER NOT NULL DEFAULT 0;`,
      `ALTER TABLE project_users ADD COLUMN auth_provider TEXT NOT NULL DEFAULT 'password';`,
    ],
  },
];

export async function runMigrations(db: Client): Promise<{ applied: string[] }> {
  await db.execute(`PRAGMA foreign_keys = ON;`);
  await db.execute(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRes = await db.execute(`SELECT version FROM schema_migrations;`);
  const alreadyApplied = new Set(appliedRes.rows.map((r) => String(r.version)));
  const newlyApplied: string[] = [];

  for (const migration of MIGRATIONS) {
    if (alreadyApplied.has(migration.version)) continue;
    for (const stmt of migration.statements) {
      await db.execute(stmt);
    }
    await db.execute({
      sql: `INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)`,
      args: [migration.version, migration.name, new Date().toISOString()],
    });
    newlyApplied.push(migration.version);
  }

  return { applied: newlyApplied };
}
