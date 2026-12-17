export type AppRoute =
  | '/'
  | '/features'
  | '/pricing'
  | '/docs'
  | '/api-reference'
  | '/security'
  | '/about'
  | '/contact'
  | '/privacy'
  | '/terms'
  | '/status'
  | '/login'
  | '/register'
  | '/forgot-password'
  | '/verify-email'
  | '/dashboard'
  | '/billing'
  | '/admin';

export interface AccountInfo {
  id: string;
  email: string;
  name: string;
  role: 'developer' | 'admin';
  emailVerified: boolean;
}

export interface SubscriptionPlan {
  id: string;
  code: string;
  name: string;
  audience: string;
  price_monthly_cents: number;
  price_monthly_inr_paise?: number;
  project_limit: number;
  monthly_mau_limit: number;
  api_request_limit: number;
  storage_limit_bytes: number;
  features_json: string;
}

export interface ProjectSummary {
  id: string;
  name: string;
  slug: string;
  environment: 'development' | 'staging' | 'production';
  allowed_domains_json: string;
  redirect_urls_json: string;
  status: 'active' | 'paused';
  public_client_id: string;
  session_ttl_seconds: number;
  require_email_verification: number;
  google_enabled: number;
  email_password_enabled: number;
  github_enabled: number;
  user_count: number;
  active_keys: number;
  created_at: string;
  updated_at: string;
}
