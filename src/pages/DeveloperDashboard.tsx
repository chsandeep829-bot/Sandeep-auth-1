import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BarChart3,
  Bolt,
  Check,
  Copy,
  CreditCard,
  Download,
  FileArchive,
  FolderKanban,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Mail,
  Menu,
  Moon,
  Plus,
  RefreshCw,
  ScrollText,
  Shield,
  ShieldAlert,
  Sun,
  Terminal,
  Trash2,
  Upload,
  Users,
  Webhook,
  X,
} from 'lucide-react';
import { GoldenPrimeLogo } from '../components/GoldenPrimeLogo';
import { apiRequest } from '../lib/api';
import {
  fetchRecentGmailMessages,
  formatGoogleAuthError,
  signInWithGoogleWorkspace,
  type GmailMessageSummary,
} from '../lib/firebaseGmail';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { GoogleSignInButton } from '../components/GoogleSignInButton';
import type { AccountInfo, AppRoute, ProjectSummary, SubscriptionPlan } from '../types';

type DashboardTab =
  | 'overview'
  | 'projects'
  | 'keys'
  | 'users'
  | 'files'
  | 'analytics'
  | 'webhooks'
  | 'playground'
  | 'email'
  | 'audit'
  | 'billing'
  | 'account';

interface DeveloperDashboardProps {
  account: AccountInfo;
  accessToken: string;
  gmailAccessToken: string | null;
  onSetGmailToken: (token: string | null) => void;
  onAccountUpdated: () => Promise<void>;
  onLogout: () => Promise<void>;
  navigate: (route: AppRoute) => void;
  theme: 'light' | 'dark';
  toggleTheme: () => void;
  initialTab?: DashboardTab;
}

const PENDING_CHECKOUT_STORAGE_KEY = 'sa_pending_checkout_id';

interface CompletedPaymentSummary {
  id: string;
  orderRef: string;
  gatewayOrderRef?: string | null;
  planCode: string;
  planName: string;
  paymentType?: string | null;
  amountMinor: number;
  transactionId?: string | null;
  paidAt?: string | null;
  periodEnd?: string | null;
}

function readPendingCheckoutStorage(): string | null {
  try {
    return window.localStorage.getItem(PENDING_CHECKOUT_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writePendingCheckoutStorage(orderId: string) {
  try {
    window.localStorage.setItem(PENDING_CHECKOUT_STORAGE_KEY, orderId);
  } catch {
    // Ignore storage errors
  }
}

const DISMISSED_PAID_STORAGE_KEY = 'sa_dismissed_paid_orders';

function readDismissedPaidOrderIds(): string[] {
  try {
    const raw = window.sessionStorage.getItem(DISMISSED_PAID_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function addDismissedPaidOrderId(orderId: string) {
  try {
    const cur = readDismissedPaidOrderIds();
    if (!cur.includes(orderId)) {
      window.sessionStorage.setItem(DISMISSED_PAID_STORAGE_KEY, JSON.stringify([...cur.slice(-19), orderId]));
    }
  } catch {
    // Ignore storage errors
  }
}

function clearPendingCheckoutStorage() {
  try {
    window.localStorage.removeItem(PENDING_CHECKOUT_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

function detectInitialTab(initialTab?: DashboardTab): DashboardTab {
  if (initialTab) return initialTab;
  if (typeof window === 'undefined') return 'overview';
  if (window.location.pathname.replace(/\/+$/, '') === '/billing') return 'billing';
  const params = new URLSearchParams(window.location.search);
  const tabParam = (params.get('tab') || '').toLowerCase();
  if (
    tabParam === 'billing' ||
    params.has('billing') ||
    params.has('orderId') ||
    params.has('orderRef') ||
    params.has('gatewayOrderId') ||
    Boolean(readPendingCheckoutStorage())
  ) {
    return 'billing';
  }
  return 'overview';
}

export const DeveloperDashboard: React.FC<DeveloperDashboardProps> = ({
  account,
  accessToken,
  gmailAccessToken,
  onSetGmailToken,
  onAccountUpdated,
  onLogout,
  navigate,
  theme,
  toggleTheme,
  initialTab,
}) => {
  const [tab, setTab] = useState<DashboardTab>(() => detectInitialTab(initialTab));
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Core data state
  const [overview, setOverview] = useState<any>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [loadingProjects, setLoadingProjects] = useState(true);

  // Sub-tab states
  const [keys, setKeys] = useState<any[]>([]);
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);
  const [projectUsers, setProjectUsers] = useState<any[]>([]);
  const [userSearch, setUserSearch] = useState('');
  const [userStatusFilter, setUserStatusFilter] = useState<string>('all');
  const [files, setFiles] = useState<any[]>([]);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [b2TestResult, setB2TestResult] = useState<any>(null);
  const [analytics, setAnalytics] = useState<{ daily: any[]; byEndpoint: any[] }>({ daily: [], byEndpoint: [] });
  const [webhooks, setWebhooks] = useState<{ webhooks: any[]; deliveries: any[] }>({ webhooks: [], deliveries: [] });
  const [revealedWebhookSecret, setRevealedWebhookSecret] = useState<string | null>(null);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [emailLogs, setEmailLogs] = useState<any[]>([]);
  const [gmailMessages, setGmailMessages] = useState<GmailMessageSummary[]>([]);
  const [gmailLoading, setGmailLoading] = useState(false);
  const [gmailConnecting, setGmailConnecting] = useState(false);
  const [gmailError, setGmailError] = useState<string | null>(null);
  const [billing, setBilling] = useState<{
    plans: SubscriptionPlan[];
    current: any;
    history: any[];
    orders: any[];
    upiConfigured: boolean;
    gatewayMode: string;
    trialEligible?: boolean;
    trialDays?: number;
  } | null>(null);
  const [trialUpiId, setTrialUpiId] = useState('');
  const [utrByOrder, setUtrByOrder] = useState<Record<string, string>>({});
  const [utrBusyOrderId, setUtrBusyOrderId] = useState<string | null>(null);
  const [creatingPlanCode, setCreatingPlanCode] = useState<string | null>(null);
  const [payNowError, setPayNowError] = useState<string | null>(null);
  const [activeCheckout, setActiveCheckout] = useState<{
    id: string;
    orderRef: string;
    gatewayOrderRef?: string | null;
    amountMinor: number;
    status: string;
    checkoutUrl?: string | null;
    upiIntentUrl?: string | null;
    expiresAt?: string | null;
    mode?: string | null;
    description?: string | null;
  } | null>(null);
  const [completedPayment, setCompletedPayment] = useState<CompletedPaymentSummary | null>(null);
  const [checkingPaymentStatus, setCheckingPaymentStatus] = useState(false);
  const [sessions, setSessions] = useState<any[]>([]);
  const [aiAuditSummary, setAiAuditSummary] = useState<{ text: string; latencyMs: number; model: string } | null>(null);
  const [aiSummaryBusy, setAiSummaryBusy] = useState(false);

  // Forms
  const [newProjName, setNewProjName] = useState('');
  const [newProjEnv, setNewProjEnv] = useState<'development' | 'staging' | 'production'>('production');
  const [newProjGoogle, setNewProjGoogle] = useState(true);
  const [newProjEmailPassword, setNewProjEmailPassword] = useState(true);
  const [newProjGithub, setNewProjGithub] = useState(false);
  const [editDomains, setEditDomains] = useState('');
  const [editRedirects, setEditRedirects] = useState('');
  const [editProjName, setEditProjName] = useState('');
  const [editGoogleEnabled, setEditGoogleEnabled] = useState(true);
  const [editEmailPasswordEnabled, setEditEmailPasswordEnabled] = useState(true);
  const [editGithubEnabled, setEditGithubEnabled] = useState(false);
  const [togglingProviderKey, setTogglingProviderKey] = useState<string | null>(null);
  const [newKeyName, setNewKeyName] = useState('');
  const [newKeyPerms, setNewKeyPerms] = useState<string[]>(['auth:read', 'auth:write', 'projects:read', 'analytics:read']);
  const [newHookUrl, setNewHookUrl] = useState('');
  const [newHookEvents, setNewHookEvents] = useState<string[]>(['user.registered', 'user.verified', 'user.signed_in']);
  const [emailRecipient, setEmailRecipient] = useState(account.email);
  const [emailTemplate, setEmailTemplate] = useState('welcome');

  // Account settings forms
  const [profileName, setProfileName] = useState(account.name);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [emailChangeToken, setEmailChangeToken] = useState('');

  // Live SDK Playground state
  const [pgApiKey, setPgApiKey] = useState('');
  const [pgEmail, setPgEmail] = useState('demo.enduser@example.com');
  const [pgPassword, setPgPassword] = useState('EndUserPass123!');
  const [pgName, setPgName] = useState('Demo End User');
  const [pgVerifyToken, setPgVerifyToken] = useState('');
  const [pgUserJwt, setPgUserJwt] = useState('');
  const [pgLog, setPgLog] = useState<string>('');

  // Confirmation modal state
  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    description: string;
    confirmLabel: string;
    destructive?: boolean;
    requireTypedText?: string;
    action: () => Promise<void>;
  } | null>(null);

  const selectedProject = projects.find((p) => p.id === selectedProjectId) || null;

  const flash = (type: 'ok' | 'err', text: string) => {
    setNotice({ type, text });
    setTimeout(() => setNotice(null), 5000);
  };

  const safeParseList = (raw?: string | null): string[] => {
    try {
      const parsed = JSON.parse(raw || '[]');
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  };

  const loadOverviewAndProjects = useCallback(async () => {
    setLoadingProjects(true);
    try {
      const [ov, pr] = await Promise.all([
        apiRequest('/api/dashboard/overview', { token: accessToken }),
        apiRequest<{ projects: ProjectSummary[] }>('/api/dashboard/projects', { token: accessToken }),
      ]);
      setOverview(ov);
      setProjects(pr.projects);
      if (pr.projects.length > 0 && !pr.projects.some((p) => p.id === selectedProjectId)) {
        const first = pr.projects[0];
        setSelectedProjectId(first.id);
        setEditProjName(first.name);
        setEditDomains(safeParseList(first.allowed_domains_json).join(', '));
        setEditRedirects(safeParseList(first.redirect_urls_json).join(', '));
        setEditGoogleEnabled(first.google_enabled !== 0);
        setEditEmailPasswordEnabled(first.email_password_enabled !== 0);
        setEditGithubEnabled(first.github_enabled === 1);
      }
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Failed to load dashboard.');
    } finally {
      setLoadingProjects(false);
    }
  }, [accessToken, selectedProjectId]);

  useEffect(() => {
    loadOverviewAndProjects();
  }, [loadOverviewAndProjects]);

  useEffect(() => {
    if (!selectedProject) return;
    setEditProjName(selectedProject.name);
    setEditDomains(safeParseList(selectedProject.allowed_domains_json).join(', '));
    setEditRedirects(safeParseList(selectedProject.redirect_urls_json).join(', '));
    setEditGoogleEnabled(selectedProject.google_enabled !== 0);
    setEditEmailPasswordEnabled(selectedProject.email_password_enabled !== 0);
    setEditGithubEnabled(selectedProject.github_enabled === 1);
  }, [selectedProject]);

  const loadProjectScopedData = useCallback(async () => {
    if (!selectedProjectId) return;
    try {
      if (tab === 'keys') {
        const res = await apiRequest<{ keys: any[] }>(`/api/dashboard/projects/${selectedProjectId}/keys`, { token: accessToken });
        setKeys(res.keys);
      } else if (tab === 'users') {
        const qs = new URLSearchParams();
        if (userSearch) qs.set('q', userSearch);
        if (userStatusFilter !== 'all') qs.set('status', userStatusFilter);
        const res = await apiRequest<{ users: any[] }>(
          `/api/dashboard/projects/${selectedProjectId}/users?${qs.toString()}`,
          { token: accessToken }
        );
        setProjectUsers(res.users);
      } else if (tab === 'files') {
        const res = await apiRequest<{ files: any[] }>(`/api/dashboard/projects/${selectedProjectId}/files`, { token: accessToken });
        setFiles(res.files);
      } else if (tab === 'webhooks') {
        const res = await apiRequest<{ webhooks: any[]; deliveries: any[] }>(
          `/api/dashboard/projects/${selectedProjectId}/webhooks`,
          { token: accessToken }
        );
        setWebhooks(res);
      }
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Failed to load project resources.');
    }
  }, [selectedProjectId, tab, accessToken, userSearch, userStatusFilter]);

  useEffect(() => {
    loadProjectScopedData();
  }, [loadProjectScopedData]);

  useEffect(() => {
    if (initialTab) {
      setTab(initialTab);
    }
  }, [initialTab]);

  const applySettledOrderBanner = useCallback(
    async (ord: any, existingBilling?: any) => {
      clearPendingCheckoutStorage();
      setActiveCheckout(null);
      setTab('billing');
      const billingSnapshot =
        existingBilling || (await apiRequest<any>('/api/dashboard/billing', { token: accessToken }));
      setBilling(billingSnapshot);
      const matchedPlan = (billingSnapshot?.plans || []).find((pl: any) => pl.code === ord.plan_code);
      const fallbackName =
        ord.plan_code === 'prime_1h'
          ? 'Golden Prime (1 Hour)'
          : ord.payment_type === 'custom_payment'
            ? ord.description || 'UPI Gateway Payment'
            : matchedPlan?.name || ord.plan_code;
      setCompletedPayment({
        id: ord.id,
        orderRef: ord.order_ref,
        gatewayOrderRef: ord.gateway_order_ref ?? null,
        planCode: ord.plan_code,
        planName: matchedPlan?.name || fallbackName,
        paymentType: ord.payment_type ?? null,
        amountMinor: ord.amount_minor,
        transactionId: ord.transaction_id ?? null,
        paidAt: ord.verified_at || ord.updated_at || new Date().toISOString(),
        periodEnd: billingSnapshot?.current?.current_period_end ?? null,
      });
      await onAccountUpdated().catch(() => {});
      flash(
        'ok',
        `Payment completed & verified for Order ${ord.order_ref} (₹${(ord.amount_minor / 100).toLocaleString('en-IN', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })}).`
      );
    },
    [accessToken, onAccountUpdated]
  );

  useEffect(() => {
    if (tab === 'analytics') {
      const qs = selectedProjectId ? `?projectId=${encodeURIComponent(selectedProjectId)}` : '';
      apiRequest<{ daily: any[]; byEndpoint: any[] }>(`/api/dashboard/analytics${qs}`, { token: accessToken })
        .then(setAnalytics)
        .catch((err) => flash('err', err instanceof Error ? err.message : 'Failed to load analytics.'));
    } else if (tab === 'audit') {
      apiRequest<{ logs: any[] }>('/api/dashboard/audit-logs', { token: accessToken })
        .then((r) => setAuditLogs(r.logs))
        .catch((err) => flash('err', err instanceof Error ? err.message : 'Failed to load audit logs.'));
    } else if (tab === 'email') {
      apiRequest<{ logs: any[] }>('/api/dashboard/email-logs', { token: accessToken })
        .then((r) => setEmailLogs(r.logs))
        .catch((err) => flash('err', err instanceof Error ? err.message : 'Failed to load email logs.'));
    } else if (tab === 'billing') {
      let cancelled = false;
      (async () => {
        try {
          const params = new URLSearchParams(window.location.search);
          const urlOrderId = params.get('orderId')?.trim() || '';
          const urlOrderRef = (params.get('orderRef') || params.get('gatewayOrderId') || '').trim();
          const storedOrderId = readPendingCheckoutStorage();

          let settledOrder: any = null;
          let resumedOrder: any = null;

          if (urlOrderId) {
            const st = await apiRequest<{ order: any }>(
              `/api/dashboard/billing/orders/${encodeURIComponent(urlOrderId)}/status`,
              { token: accessToken }
            ).catch(() => null);
            if (st?.order) {
              if (st.order.status === 'paid') settledOrder = st.order;
              else if (['pending', 'pending_verification', 'needs_review'].includes(st.order.status)) {
                resumedOrder = st.order;
              } else {
                clearPendingCheckoutStorage();
              }
            }
          } else if (urlOrderRef) {
            const st = await apiRequest<{ order: any }>(
              `/api/dashboard/billing/orders/by-ref/${encodeURIComponent(urlOrderRef)}/status`,
              { token: accessToken }
            ).catch(() => null);
            if (st?.order) {
              if (st.order.status === 'paid') settledOrder = st.order;
              else if (['pending', 'pending_verification', 'needs_review'].includes(st.order.status)) {
                resumedOrder = st.order;
              } else {
                clearPendingCheckoutStorage();
              }
            }
          } else if (storedOrderId) {
            const st = await apiRequest<{ order: any }>(
              `/api/dashboard/billing/orders/${encodeURIComponent(storedOrderId)}/status`,
              { token: accessToken }
            ).catch(() => null);
            if (st?.order) {
              if (st.order.status === 'paid') settledOrder = st.order;
              else if (['pending', 'pending_verification', 'needs_review'].includes(st.order.status)) {
                resumedOrder = st.order;
              } else {
                clearPendingCheckoutStorage();
              }
            } else {
              clearPendingCheckoutStorage();
            }
          }

          const b = await apiRequest<any>('/api/dashboard/billing?sync=1', { token: accessToken });
          if (cancelled) return;
          setBilling(b);

          const dismissedIds = readDismissedPaidOrderIds();
          if (!settledOrder && b?.recentlySettledOrder && !dismissedIds.includes(b.recentlySettledOrder.id)) {
            settledOrder = b.recentlySettledOrder;
          }

          if (settledOrder) {
            await applySettledOrderBanner(settledOrder, b);
          } else {
            if (!resumedOrder && Array.isArray(b?.orders)) {
              const twoHoursAgoMs = Date.now() - 2 * 60 * 60 * 1000;
              resumedOrder =
                b.orders.find(
                  (o: any) =>
                    ['pending', 'pending_verification', 'needs_review'].includes(o.status) &&
                    new Date(o.created_at).getTime() >= twoHoursAgoMs
                ) || null;
            }
            if (resumedOrder) {
              writePendingCheckoutStorage(resumedOrder.id);
              setActiveCheckout((prev) =>
                prev && prev.id === resumedOrder.id
                  ? { ...prev, status: resumedOrder.status, gatewayOrderRef: resumedOrder.gateway_order_ref }
                  : {
                      id: resumedOrder.id,
                      orderRef: resumedOrder.order_ref,
                      gatewayOrderRef: resumedOrder.gateway_order_ref ?? null,
                      amountMinor: resumedOrder.amount_minor,
                      status: resumedOrder.status,
                      checkoutUrl: resumedOrder.checkout_url ?? null,
                      upiIntentUrl: resumedOrder.upi_intent_url ?? null,
                    }
              );
            }
          }

          if (
            params.has('orderId') ||
            params.has('orderRef') ||
            params.has('gatewayOrderId') ||
            params.has('status')
          ) {
            const targetPath =
              window.location.pathname.replace(/\/+$/, '') === '/billing' ? '/billing' : '/dashboard?tab=billing';
            window.history.replaceState({}, '', targetPath);
          }
        } catch (err) {
          if (!cancelled) {
            flash('err', err instanceof Error ? err.message : 'Failed to load billing details.');
          }
        }
      })();
      return () => {
        cancelled = true;
      };
    } else if (tab === 'account') {
      apiRequest<{ sessions: any[] }>('/api/account/sessions', { token: accessToken })
        .then((r) => setSessions(r.sessions))
        .catch((err) => flash('err', err instanceof Error ? err.message : 'Failed to load active sessions.'));
    }
  }, [tab, selectedProjectId, accessToken, applySettledOrderBanner]);

  // Automatic polling (every 2.5s) + tab focus / visibility sync while a checkout payment is awaiting confirmation
  useEffect(() => {
    const targetOrderId =
      activeCheckout && ['pending', 'pending_verification', 'needs_review'].includes(activeCheckout.status)
        ? activeCheckout.id
        : null;
    if (tab !== 'billing' || !targetOrderId) return;

    let cancelled = false;
    let inFlight = false;

    const checkNow = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        setCheckingPaymentStatus(true);
        const st = await apiRequest<{ order: any }>(
          `/api/dashboard/billing/orders/${encodeURIComponent(targetOrderId)}/status`,
          { token: accessToken }
        );
        if (cancelled) return;
        const ord = st.order;
        if (ord.status === 'paid') {
          await applySettledOrderBanner(ord);
        } else if (ord.status === 'failed') {
          clearPendingCheckoutStorage();
          setActiveCheckout((prev) => (prev ? { ...prev, status: 'failed' } : null));
          const b = await apiRequest<any>('/api/dashboard/billing', { token: accessToken });
          if (!cancelled) setBilling(b);
          flash('err', `Payment order ${ord.order_ref} expired or failed. Please try again.`);
        } else {
          setActiveCheckout((prev) =>
            prev && prev.id === ord.id
              ? {
                  ...prev,
                  status: ord.status,
                  gatewayOrderRef: ord.gateway_order_ref ?? prev.gatewayOrderRef,
                }
              : prev
          );
        }
      } catch {
        // Keep silent on background poll errors; manual refresh stays available
      } finally {
        if (!cancelled) setCheckingPaymentStatus(false);
        inFlight = false;
      }
    };

    const intervalId = window.setInterval(checkNow, 2500);
    const onFocusOrVisible = () => {
      if (!document.hidden) {
        void checkNow();
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [tab, activeCheckout?.id, activeCheckout?.status, accessToken, applySettledOrderBanner]);

  const loadGmailInbox = useCallback(async () => {
    if (!gmailAccessToken) return;
    setGmailLoading(true);
    setGmailError(null);
    try {
      const msgs = await fetchRecentGmailMessages(gmailAccessToken, 8);
      setGmailMessages(msgs);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to read Gmail messages.';
      if (msg === 'GMAIL_UNAUTHORIZED') {
        onSetGmailToken(null);
        setGmailError('Gmail session expired. Sign in with Google again to reconnect.');
      } else {
        setGmailError(msg);
      }
    } finally {
      setGmailLoading(false);
    }
  }, [gmailAccessToken, onSetGmailToken]);

  useEffect(() => {
    if (tab === 'email' && gmailAccessToken) {
      loadGmailInbox();
    }
  }, [tab, gmailAccessToken, loadGmailInbox]);

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiRequest<{ project: ProjectSummary }>('/api/dashboard/projects', {
        method: 'POST',
        token: accessToken,
        body: {
          name: newProjName,
          environment: newProjEnv,
          googleEnabled: newProjGoogle,
          emailPasswordEnabled: newProjEmailPassword,
          githubEnabled: newProjGithub,
        },
      });
      setNewProjName('');
      await loadOverviewAndProjects();
      setSelectedProjectId(res.project.id);
      flash('ok', `Project "${res.project.name}" created.`);
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Failed to create project.');
    }
  };

  const handleUpdateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProject) return;
    try {
      await apiRequest(`/api/dashboard/projects/${selectedProject.id}`, {
        method: 'PATCH',
        token: accessToken,
        body: {
          name: editProjName,
          allowedDomains: editDomains.split(',').map((s) => s.trim()).filter(Boolean),
          redirectUrls: editRedirects.split(',').map((s) => s.trim()).filter(Boolean),
          googleEnabled: editGoogleEnabled,
          emailPasswordEnabled: editEmailPasswordEnabled,
          githubEnabled: editGithubEnabled,
        },
      });
      await loadOverviewAndProjects();
      flash('ok', 'Project settings saved.');
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Failed to update project.');
    }
  };

  const handleToggleProjectProvider = async (
    proj: ProjectSummary,
    provider: 'google' | 'emailPassword' | 'github',
    nextEnabled: boolean
  ) => {
    const busyKey = `${proj.id}:${provider}`;
    setTogglingProviderKey(busyKey);
    const body =
      provider === 'google'
        ? { googleEnabled: nextEnabled }
        : provider === 'emailPassword'
          ? { emailPasswordEnabled: nextEnabled }
          : { githubEnabled: nextEnabled };
    const colName =
      provider === 'google'
        ? 'google_enabled'
        : provider === 'emailPassword'
          ? 'email_password_enabled'
          : 'github_enabled';
    const label =
      provider === 'google' ? 'Google Sign-In' : provider === 'emailPassword' ? 'Email & Password' : 'GitHub Sign-In';

    try {
      await apiRequest(`/api/dashboard/projects/${proj.id}`, {
        method: 'PATCH',
        token: accessToken,
        body,
      });
      setProjects((prev) =>
        prev.map((item) => (item.id === proj.id ? { ...item, [colName]: nextEnabled ? 1 : 0 } : item))
      );
      if (selectedProjectId === proj.id) {
        if (provider === 'google') setEditGoogleEnabled(nextEnabled);
        else if (provider === 'emailPassword') setEditEmailPasswordEnabled(nextEnabled);
        else setEditGithubEnabled(nextEnabled);
      }
      flash('ok', `${label} ${nextEnabled ? 'enabled' : 'disabled'} for ${proj.name}.`);
    } catch (err) {
      flash('err', err instanceof Error ? err.message : `Failed to update ${label}.`);
    } finally {
      setTogglingProviderKey(null);
    }
  };

  const handleCreateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProject) return;
    try {
      const res = await apiRequest<{ secretKey: string }>(`/api/dashboard/projects/${selectedProject.id}/keys`, {
        method: 'POST',
        token: accessToken,
        body: { name: newKeyName, permissions: newKeyPerms },
      });
      setRevealedSecret(res.secretKey);
      setPgApiKey(res.secretKey);
      setNewKeyName('');
      await loadProjectScopedData();
      flash('ok', 'API key created. Copy the secret key now — it will not be shown again.');
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Failed to create key.');
    }
  };

  const handleFileUpload = async (file: File) => {
    if (!selectedProject) return;
    if (file.size > 10 * 1024 * 1024) {
      return flash('err', 'File exceeds 10 MB size limit.');
    }
    setUploadProgress(10);
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const resultStr = String(reader.result || '');
        const base64 = resultStr.includes(',') ? resultStr.split(',')[1] : resultStr;
        setUploadProgress(55);
        await apiRequest(`/api/dashboard/projects/${selectedProject.id}/files`, {
          method: 'POST',
          token: accessToken,
          body: {
            filename: file.name,
            mimeType: file.type || 'application/octet-stream',
            contentBase64: base64,
          },
        });
        setUploadProgress(100);
        setTimeout(() => setUploadProgress(null), 600);
        await loadProjectScopedData();
        flash('ok', `Uploaded "${file.name}".`);
      } catch (err) {
        setUploadProgress(null);
        flash('err', err instanceof Error ? err.message : 'File upload failed.');
      }
    };
    reader.readAsDataURL(file);
  };

  const handleDownloadFile = async (fileId: string, filename: string) => {
    if (!selectedProject) return;
    try {
      const res = await fetch(`/api/dashboard/projects/${selectedProject.id}/files/${fileId}/download`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) throw new Error('Download failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Download failed.');
    }
  };

  const runPlaygroundStep = async (step: 'providers' | 'register' | 'verify' | 'login' | 'me' | 'logout') => {
    if (!pgApiKey.trim()) {
      return setPgLog('Provide a project secret key (sa_live_...) first.');
    }
    try {
      let data: any;
      if (step === 'providers') {
        data = await apiRequest('/v1/auth/providers', {
          method: 'GET',
          headers: { 'X-Sandeep-Key': pgApiKey.trim() },
        });
      } else if (step === 'register') {
        data = await apiRequest('/v1/auth/register', {
          method: 'POST',
          headers: { 'X-Sandeep-Key': pgApiKey.trim() },
          body: { email: pgEmail, password: pgPassword, name: pgName },
        });
      } else if (step === 'verify') {
        data = await apiRequest('/v1/auth/verify-email', {
          method: 'POST',
          headers: { 'X-Sandeep-Key': pgApiKey.trim() },
          body: { token: pgVerifyToken },
        });
      } else if (step === 'login') {
        data = await apiRequest('/v1/auth/login', {
          method: 'POST',
          headers: { 'X-Sandeep-Key': pgApiKey.trim() },
          body: { email: pgEmail, password: pgPassword },
        });
        if (data.accessToken) setPgUserJwt(data.accessToken);
      } else if (step === 'me') {
        data = await apiRequest('/v1/auth/me', {
          method: 'GET',
          headers: { 'X-Sandeep-Key': pgApiKey.trim(), 'X-User-Token': pgUserJwt },
        });
      } else if (step === 'logout') {
        data = await apiRequest('/v1/auth/logout', {
          method: 'POST',
          headers: { 'X-Sandeep-Key': pgApiKey.trim() },
          body: { accessToken: pgUserJwt },
        });
        setPgUserJwt('');
      }
      setPgLog(JSON.stringify(data, null, 2));
      loadOverviewAndProjects();
    } catch (err) {
      setPgLog(`Error: ${err instanceof Error ? err.message : 'Request failed'}`);
    }
  };

  const navItems: Array<{ id: DashboardTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'projects', label: 'Projects', icon: FolderKanban },
    { id: 'keys', label: 'API Keys', icon: KeyRound },
    { id: 'users', label: 'Project Users', icon: Users },
    { id: 'files', label: 'Project Files', icon: FileArchive },
    { id: 'analytics', label: 'Analytics', icon: BarChart3 },
    { id: 'webhooks', label: 'Webhooks', icon: Webhook },
    { id: 'playground', label: 'SDK Playground', icon: Terminal },
    { id: 'email', label: 'Email & Gmail', icon: Mail },
    { id: 'audit', label: 'Audit Logs', icon: ScrollText },
    { id: 'billing', label: 'Billing', icon: CreditCard },
    { id: 'account', label: 'Account & Security', icon: Shield },
  ];

  const currentTabLabel = navItems.find((n) => n.id === tab)?.label || 'Overview';

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-64 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col transition-transform lg:static lg:translate-x-0 ${
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-16 px-5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <button
            type="button"
            onClick={() => navigate('/')}
            className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-white cursor-pointer"
          >
            Sandeep Auth
          </button>
          <button type="button" onClick={() => setMobileNavOpen(false)} className="lg:hidden p-1">
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Active Project Selector */}
        <div className="p-4 border-b border-slate-200 dark:border-slate-800">
          <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">Active Project</label>
          <select
            value={selectedProjectId}
            onChange={(e) => setSelectedProjectId(e.target.value)}
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-2 text-xs font-medium"
          >
            {projects.length === 0 && <option value="">No projects yet</option>}
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.environment})
              </option>
            ))}
          </select>
        </div>

        <nav className="flex-1 overflow-y-auto p-3 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setTab(item.id);
                  setMobileNavOpen(false);
                }}
                className={`w-full flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}

          {account.role === 'admin' && (
            <button
              type="button"
              onClick={() => navigate('/admin')}
              className="w-full mt-3 flex items-center gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm font-semibold text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 cursor-pointer"
            >
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>Platform Admin</span>
            </button>
          )}
        </nav>

        <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
          <div className="text-xs">
            <div className="font-semibold text-slate-900 dark:text-white truncate">{account.name}</div>
            <div className="text-slate-500 dark:text-slate-400 truncate">{account.email}</div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleTheme}
              className="flex-1 flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
            </button>
            <button
              type="button"
              onClick={onLogout}
              className="flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-500/10 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden rounded-lg border border-slate-200 dark:border-slate-800 p-2"
              aria-label="Open sidebar"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="text-sm text-slate-500 dark:text-slate-400 truncate">
              Console / <span className="font-semibold text-slate-900 dark:text-white">{currentTabLabel}</span>
              {selectedProject ? ` · ${selectedProject.name}` : ''}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => navigate('/docs')}
              className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Docs
            </button>
            <button
              type="button"
              onClick={() => setTab('projects')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>New Project</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-6xl w-full mx-auto space-y-6">
          {!account.emailVerified && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-sm text-amber-800 dark:text-amber-200">
                Your email address is not yet verified. Verify your account to unlock full production trust indicators.
              </div>
              <button
                type="button"
                onClick={() => navigate('/verify-email')}
                className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Verify Email
              </button>
            </div>
          )}

          {notice && (
            <div
              className={`rounded-xl border p-4 text-sm ${
                notice.type === 'ok'
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
              }`}
            >
              {notice.text}
            </div>
          )}

          {/* OVERVIEW TAB */}
          {tab === 'overview' && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                {[
                  { label: 'Total Projects', val: overview?.metrics.totalProjects ?? 0 },
                  { label: 'Active Projects', val: overview?.metrics.activeProjects ?? 0 },
                  { label: 'Total End-Users', val: overview?.metrics.totalUsers ?? 0 },
                  { label: 'Auth API Requests', val: overview?.metrics.authRequests ?? 0 },
                ].map((m) => (
                  <div key={m.label} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
                    <div className="text-xs text-slate-500 dark:text-slate-400">{m.label}</div>
                    <div className="mt-2 font-display text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
                      {loadingProjects ? '—' : Number(m.val).toLocaleString()}
                    </div>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="font-display text-base font-bold">Recent Activity</h2>
                    <button
                      type="button"
                      onClick={() => setTab('audit')}
                      className="text-xs text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      View all
                    </button>
                  </div>
                  {(!overview?.recentActivity || overview.recentActivity.length === 0) ? (
                    <p className="text-sm text-slate-500">No activity recorded yet.</p>
                  ) : (
                    <div className="divide-y divide-slate-200 dark:divide-slate-800">
                      {overview.recentActivity.slice(0, 6).map((ev: any) => (
                        <div key={ev.id} className="py-2.5 flex items-center justify-between text-xs gap-3">
                          <div>
                            <div className="font-mono font-medium text-slate-900 dark:text-slate-100">{ev.action}</div>
                            <div className="text-slate-500">{ev.actor_email}</div>
                          </div>
                          <div className="text-slate-500 tabular-nums whitespace-nowrap">
                            {new Date(ev.created_at).toLocaleString()}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="font-display text-base font-bold">Security Notifications & AI Triage</h2>
                    <button
                      type="button"
                      disabled={aiSummaryBusy}
                      onClick={async () => {
                        setAiSummaryBusy(true);
                        try {
                          const res = await apiRequest<{ text: string; latencyMs: number; model: string }>(
                            '/api/ai/summarize-audit',
                            { method: 'POST', token: accessToken }
                          );
                          setAiAuditSummary(res);
                        } catch (err) {
                          flash('err', err instanceof Error ? err.message : 'AI summary failed.');
                        } finally {
                          setAiSummaryBusy(false);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-2.5 py-1 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Bolt className="h-3.5 w-3.5 text-blue-500" />
                      <span>{aiSummaryBusy ? 'Analyzing...' : 'Summarize Events'}</span>
                    </button>
                  </div>

                  {aiAuditSummary && (
                    <div className="rounded-lg border border-blue-500/30 bg-blue-500/5 p-3 text-xs space-y-1">
                      <div className="font-mono text-slate-500 tabular-nums">
                        {aiAuditSummary.model} · {aiAuditSummary.latencyMs} ms
                      </div>
                      <div className="text-slate-700 dark:text-slate-200 whitespace-pre-wrap leading-relaxed">
                        {aiAuditSummary.text}
                      </div>
                    </div>
                  )}

                  {(!overview?.securityNotifications || overview.securityNotifications.length === 0) ? (
                    <p className="text-sm text-slate-500">No security alerts recorded.</p>
                  ) : (
                    <div className="divide-y divide-slate-200 dark:divide-slate-800">
                      {overview.securityNotifications.map((n: any) => (
                        <div key={n.id} className="py-2.5 flex items-center justify-between text-xs">
                          <span className="font-mono text-slate-800 dark:text-slate-200">{n.action}</span>
                          <span className="text-slate-500 tabular-nums">{new Date(n.created_at).toLocaleDateString()}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* PROJECTS TAB */}
          {tab === 'projects' && (
            <div className="space-y-6">
              <form
                onSubmit={handleCreateProject}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
              >
                <h2 className="font-display text-base font-bold">Create New Project</h2>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <input
                    required
                    value={newProjName}
                    onChange={(e) => setNewProjName(e.target.value)}
                    placeholder="Project name (e.g. Acme Portal)"
                    className="sm:col-span-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                  <select
                    value={newProjEnv}
                    onChange={(e) => setNewProjEnv(e.target.value as any)}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  >
                    <option value="production">Production</option>
                    <option value="staging">Staging</option>
                    <option value="development">Development</option>
                  </select>
                </div>

                <div className="space-y-2">
                  <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    Sign-In Methods (ON / OFF)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {[
                      {
                        id: 'google',
                        label: 'Google Sign-In',
                        checked: newProjGoogle,
                        onToggle: () => setNewProjGoogle((v) => !v),
                      },
                      {
                        id: 'emailPassword',
                        label: 'Email & Password',
                        checked: newProjEmailPassword,
                        onToggle: () => setNewProjEmailPassword((v) => !v),
                      },
                      {
                        id: 'github',
                        label: 'GitHub',
                        checked: newProjGithub,
                        onToggle: () => setNewProjGithub((v) => !v),
                      },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        role="switch"
                        aria-checked={opt.checked}
                        onClick={opt.onToggle}
                        className={`flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-left transition-colors cursor-pointer ${
                          opt.checked
                            ? 'border-blue-500/40 bg-blue-500/10 text-slate-900 dark:text-white'
                            : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        <span className="text-xs font-semibold">{opt.label}</span>
                        <span className="inline-flex items-center gap-2 shrink-0">
                          <span
                            className={`text-[11px] font-bold uppercase ${
                              opt.checked ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'
                            }`}
                          >
                            {opt.checked ? 'ON' : 'OFF'}
                          </span>
                          <span
                            className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                              opt.checked ? 'bg-blue-600' : 'bg-slate-300 dark:bg-slate-700'
                            }`}
                          >
                            <span
                              className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                                opt.checked ? 'translate-x-4.5' : 'translate-x-1'
                              }`}
                            />
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  type="submit"
                  className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 cursor-pointer"
                >
                  Create Project
                </button>
              </form>

              {/* All Projects — Per-Project Authentication Methods */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-display text-base font-bold">All Projects — Sign-In Providers</h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Turn Google Sign-In, Email &amp; Password, and GitHub ON or OFF independently for every project.
                    </p>
                  </div>
                  <div className="text-xs text-slate-500 tabular-nums">
                    {projects.length} {projects.length === 1 ? 'project' : 'projects'}
                  </div>
                </div>

                {loadingProjects ? (
                  <div className="h-24 rounded-lg bg-slate-100 dark:bg-slate-800 animate-pulse" />
                ) : projects.length === 0 ? (
                  <p className="text-sm text-slate-500">
                    No projects yet. Create your first project above to configure sign-in methods.
                  </p>
                ) : (
                  <div className="space-y-3">
                    {projects.map((proj) => {
                      const googleOn = proj.google_enabled !== 0;
                      const emailOn = proj.email_password_enabled !== 0;
                      const githubOn = proj.github_enabled === 1;
                      const allOff = !googleOn && !emailOn && !githubOn;
                      const isSelected = selectedProjectId === proj.id;
                      const items: Array<{
                        key: 'google' | 'emailPassword' | 'github';
                        label: string;
                        enabled: boolean;
                      }> = [
                        { key: 'google', label: 'Google Sign-In', enabled: googleOn },
                        { key: 'emailPassword', label: 'Email & Password', enabled: emailOn },
                        { key: 'github', label: 'GitHub', enabled: githubOn },
                      ];
                      return (
                        <div
                          key={proj.id}
                          className={`rounded-xl border p-4 space-y-3 transition-colors ${
                            isSelected
                              ? 'border-blue-500/50 bg-blue-500/5'
                              : 'border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-display text-sm font-bold text-slate-900 dark:text-white">
                                  {proj.name}
                                </span>
                                <span className="rounded bg-slate-200 dark:bg-slate-800 px-2 py-0.5 text-[11px] font-medium capitalize text-slate-700 dark:text-slate-300">
                                  {proj.environment}
                                </span>
                                <span className="text-[11px] text-slate-500 tabular-nums">
                                  {proj.user_count} users · {proj.active_keys} keys
                                </span>
                              </div>
                              <div className="font-mono text-[11px] text-slate-500 truncate mt-0.5">
                                Client ID: {proj.public_client_id}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => setSelectedProjectId(proj.id)}
                              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                                isSelected
                                  ? 'border-blue-600 bg-blue-600 text-white'
                                  : 'border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                              }`}
                            >
                              {isSelected ? 'Editing Settings' : 'Configure Settings'}
                            </button>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                            {items.map((item) => {
                              const isBusy = togglingProviderKey === `${proj.id}:${item.key}`;
                              return (
                                <button
                                  key={item.key}
                                  type="button"
                                  role="switch"
                                  aria-checked={item.enabled}
                                  aria-label={`${item.label} for ${proj.name}`}
                                  disabled={isBusy}
                                  onClick={() => handleToggleProjectProvider(proj, item.key, !item.enabled)}
                                  className={`flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-left transition-colors cursor-pointer disabled:opacity-60 ${
                                    item.enabled
                                      ? 'border-emerald-500/30 bg-emerald-500/5 text-slate-900 dark:text-white'
                                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400'
                                  }`}
                                >
                                  <span className="text-xs font-semibold">{item.label}</span>
                                  <span className="inline-flex items-center gap-2 shrink-0">
                                    <span
                                      className={`text-[11px] font-bold uppercase ${
                                        item.enabled ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'
                                      }`}
                                    >
                                      {isBusy ? '...' : item.enabled ? 'ON' : 'OFF'}
                                    </span>
                                    <span
                                      className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                                        item.enabled ? 'bg-emerald-600' : 'bg-slate-300 dark:bg-slate-700'
                                      }`}
                                    >
                                      <span
                                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                                          item.enabled ? 'translate-x-4.5' : 'translate-x-1'
                                        }`}
                                      />
                                    </span>
                                  </span>
                                </button>
                              );
                            })}
                          </div>

                          {allOff && (
                            <div className="text-xs text-amber-600 dark:text-amber-400">
                              All sign-in methods are turned OFF for this project. Enable at least one method for end-user sign-in.
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {selectedProject && (
                <form
                  onSubmit={handleUpdateProject}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="font-display text-base font-bold">Project Settings — {selectedProject.name}</h2>
                      <div className="text-xs font-mono text-slate-500 mt-0.5">
                        Public Client ID: {selectedProject.public_client_id}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setConfirmState({
                          open: true,
                          title: `Delete "${selectedProject.name}"?`,
                          description: 'This will permanently disable the project and revoke all associated API keys.',
                          confirmLabel: 'Delete Project',
                          destructive: true,
                          requireTypedText: selectedProject.name,
                          action: async () => {
                            try {
                              await apiRequest(`/api/dashboard/projects/${selectedProject.id}`, {
                                method: 'DELETE',
                                token: accessToken,
                                body: { confirmation: selectedProject.name },
                              });
                              setConfirmState(null);
                              setSelectedProjectId('');
                              await loadOverviewAndProjects();
                              flash('ok', 'Project deleted.');
                            } catch (err) {
                              setConfirmState(null);
                              flash('err', err instanceof Error ? err.message : 'Failed to delete project.');
                            }
                          },
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/30 px-3 py-1.5 text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-500/10 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Delete Project</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-slate-500 mb-1">Project Name</label>
                      <input
                        value={editProjName}
                        onChange={(e) => setEditProjName(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-500 mb-1">Allowed Domains (comma-separated)</label>
                      <input
                        value={editDomains}
                        onChange={(e) => setEditDomains(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-500 mb-1">Allowed Redirect URLs (comma-separated)</label>
                    <input
                      value={editRedirects}
                      onChange={(e) => setEditRedirects(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                    />
                  </div>

                  <div className="space-y-2 pt-1">
                    <div className="text-xs font-medium text-slate-500">Authentication Providers for {selectedProject.name}</div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      {[
                        {
                          id: 'google',
                          label: 'Google Sign-In',
                          checked: editGoogleEnabled,
                          onToggle: () => setEditGoogleEnabled((v) => !v),
                        },
                        {
                          id: 'emailPassword',
                          label: 'Email & Password',
                          checked: editEmailPasswordEnabled,
                          onToggle: () => setEditEmailPasswordEnabled((v) => !v),
                        },
                        {
                          id: 'github',
                          label: 'GitHub',
                          checked: editGithubEnabled,
                          onToggle: () => setEditGithubEnabled((v) => !v),
                        },
                      ].map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          role="switch"
                          aria-checked={opt.checked}
                          onClick={opt.onToggle}
                          className={`flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-left transition-colors cursor-pointer ${
                            opt.checked
                              ? 'border-emerald-500/30 bg-emerald-500/5 text-slate-900 dark:text-white'
                              : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          <span className="text-xs font-semibold">{opt.label}</span>
                          <span className="inline-flex items-center gap-2 shrink-0">
                            <span
                              className={`text-[11px] font-bold uppercase ${
                                opt.checked ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'
                              }`}
                            >
                              {opt.checked ? 'ON' : 'OFF'}
                            </span>
                            <span
                              className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                                opt.checked ? 'bg-emerald-600' : 'bg-slate-300 dark:bg-slate-700'
                              }`}
                            >
                              <span
                                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                                  opt.checked ? 'translate-x-4.5' : 'translate-x-1'
                                }`}
                              />
                            </span>
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <button
                    type="submit"
                    className="rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 px-4 py-2 text-sm font-semibold cursor-pointer"
                  >
                    Save Project Settings
                  </button>
                </form>
              )}
            </div>
          )}

          {/* API KEYS TAB */}
          {tab === 'keys' && (
            <div className="space-y-6">
              {!selectedProject ? (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500">
                  Create a project first to generate scoped API keys.
                </div>
              ) : (
                <>
                  {revealedSecret && (
                    <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-5 space-y-2">
                      <div className="text-sm font-bold text-emerald-800 dark:text-emerald-200">
                        Copy your secret API key now — it is displayed only once
                      </div>
                      <div className="flex items-center gap-2">
                        <code className="flex-1 rounded bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 break-all">
                          {revealedSecret}
                        </code>
                        <button
                          type="button"
                          onClick={() => navigator.clipboard.writeText(revealedSecret)}
                          className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white cursor-pointer"
                        >
                          <Copy className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  )}

                  <form
                    onSubmit={handleCreateKey}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
                  >
                    <h2 className="font-display text-base font-bold">Generate Scoped API Key</h2>
                    <input
                      required
                      value={newKeyName}
                      onChange={(e) => setNewKeyName(e.target.value)}
                      placeholder="Key label (e.g. Backend Production Server)"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                    />
                    <div className="flex flex-wrap gap-3">
                      {['auth:read', 'auth:write', 'users:manage', 'projects:read', 'analytics:read'].map((perm) => (
                        <label key={perm} className="inline-flex items-center gap-2 text-xs font-mono cursor-pointer">
                          <input
                            type="checkbox"
                            checked={newKeyPerms.includes(perm)}
                            onChange={(e) =>
                              setNewKeyPerms((prev) =>
                                e.target.checked ? [...prev, perm] : prev.filter((p) => p !== perm)
                              )
                            }
                          />
                          <span>{perm}</span>
                        </label>
                      ))}
                    </div>
                    <button
                      type="submit"
                      disabled={newKeyPerms.length === 0}
                      className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 cursor-pointer"
                    >
                      Generate API Key
                    </button>
                  </form>

                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                        <tr>
                          <th className="p-4">Name</th>
                          <th className="p-4">Prefix</th>
                          <th className="p-4">Usage</th>
                          <th className="p-4">Status</th>
                          <th className="p-4 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {keys.length === 0 && (
                          <tr>
                            <td colSpan={5} className="p-6 text-center text-slate-500">
                              No API keys created for this project yet.
                            </td>
                          </tr>
                        )}
                        {keys.map((k) => (
                          <tr key={k.id}>
                            <td className="p-4 font-medium">{k.name}</td>
                            <td className="p-4 font-mono text-xs">{k.key_prefix}</td>
                            <td className="p-4 font-mono text-xs tabular-nums">{k.request_count} reqs</td>
                            <td className="p-4 text-xs capitalize">{k.status}</td>
                            <td className="p-4 text-right space-x-2">
                              {k.status === 'active' && (
                                <>
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      try {
                                        const res = await apiRequest<{ secretKey: string }>(
                                          `/api/dashboard/projects/${selectedProject.id}/keys/${k.id}/rotate`,
                                          { method: 'POST', token: accessToken }
                                        );
                                        setRevealedSecret(res.secretKey);
                                        await loadProjectScopedData();
                                        flash('ok', 'Key rotated and previous key revoked.');
                                      } catch (err) {
                                        flash('err', err instanceof Error ? err.message : 'Failed to rotate API key.');
                                      }
                                    }}
                                    className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                                  >
                                    Rotate
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setConfirmState({
                                        open: true,
                                        title: `Revoke API key "${k.name}"?`,
                                        description: 'Applications using this key will immediately receive 401 unauthorized responses.',
                                        confirmLabel: 'Revoke Key',
                                        destructive: true,
                                        action: async () => {
                                          try {
                                            await apiRequest(
                                              `/api/dashboard/projects/${selectedProject.id}/keys/${k.id}`,
                                              { method: 'DELETE', token: accessToken }
                                            );
                                            setConfirmState(null);
                                            await loadProjectScopedData();
                                            flash('ok', 'API key revoked.');
                                          } catch (err) {
                                            setConfirmState(null);
                                            flash('err', err instanceof Error ? err.message : 'Failed to revoke API key.');
                                          }
                                        },
                                      })
                                    }
                                    className="text-xs font-medium text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                                  >
                                    Revoke
                                  </button>
                                </>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}

          {/* PROJECT USERS TAB */}
          {tab === 'users' && (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-3">
                <input
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder="Search project end-users by email or name..."
                  className="flex-1 min-w-[220px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
                />
                <select
                  value={userStatusFilter}
                  onChange={(e) => setUserStatusFilter(e.target.value)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
                >
                  <option value="all">All Statuses</option>
                  <option value="active">Active</option>
                  <option value="disabled">Disabled</option>
                </select>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                    <tr>
                      <th className="p-4">Email</th>
                      <th className="p-4">Name</th>
                      <th className="p-4">Provider</th>
                      <th className="p-4">Verified</th>
                      <th className="p-4">Status</th>
                      <th className="p-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {projectUsers.length === 0 && (
                      <tr>
                        <td colSpan={6} className="p-6 text-center text-slate-500">
                          No end-users registered in this project yet. Use SDK Playground to register one.
                        </td>
                      </tr>
                    )}
                    {projectUsers.map((u) => (
                      <tr key={u.id}>
                        <td className="p-4 font-mono text-xs">{u.email}</td>
                        <td className="p-4">{u.name}</td>
                        <td className="p-4 text-xs capitalize">{u.auth_provider || 'password'}</td>
                        <td className="p-4 text-xs">{u.email_verified ? 'Verified' : 'Pending'}</td>
                        <td className="p-4 text-xs capitalize">{u.status}</td>
                        <td className="p-4 text-right space-x-3">
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await apiRequest(`/api/dashboard/projects/${selectedProjectId}/users/${u.id}`, {
                                  method: 'PATCH',
                                  token: accessToken,
                                  body: { status: u.status === 'active' ? 'disabled' : 'active' },
                                });
                                await loadProjectScopedData();
                              } catch (err) {
                                flash('err', err instanceof Error ? err.message : 'Failed to update user status.');
                              }
                            }}
                            className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                          >
                            {u.status === 'active' ? 'Disable' : 'Enable'}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmState({
                                open: true,
                                title: `Remove user ${u.email}?`,
                                description: 'This permanently removes the end-user from this project.',
                                confirmLabel: 'Remove User',
                                destructive: true,
                                action: async () => {
                                  try {
                                    await apiRequest(`/api/dashboard/projects/${selectedProjectId}/users/${u.id}`, {
                                      method: 'DELETE',
                                      token: accessToken,
                                    });
                                    setConfirmState(null);
                                    await loadProjectScopedData();
                                    flash('ok', 'User removed.');
                                  } catch (err) {
                                    setConfirmState(null);
                                    flash('err', err instanceof Error ? err.message : 'Failed to remove user.');
                                  }
                                },
                              })
                            }
                            className="text-xs font-medium text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* FILES (BACKBLAZE B2 + PRIVATE VAULT) TAB */}
          {tab === 'files' && (
            <div className="space-y-6">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h2 className="font-display text-base font-bold">Project File Vault (Backblaze B2)</h2>
                  <p className="text-xs text-slate-500 mt-1">
                    Private bucket storage with MIME validation, 10 MB cap, and SHA-256 integrity checks.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const res = await apiRequest('/api/dashboard/storage/test-b2', {
                          method: 'POST',
                          token: accessToken,
                        });
                        setB2TestResult(res);
                      } catch (err) {
                        flash('err', err instanceof Error ? err.message : 'B2 connectivity check failed.');
                      }
                    }}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Test B2 Connectivity
                  </button>
                  <label className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 cursor-pointer">
                    <Upload className="h-3.5 w-3.5" />
                    <span>Upload File</span>
                    <input
                      type="file"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) handleFileUpload(f);
                      }}
                    />
                  </label>
                </div>
              </div>

              {b2TestResult && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 text-xs">
                  <span className="font-semibold">{b2TestResult.provider}:</span> {b2TestResult.message}
                </div>
              )}

              {uploadProgress !== null && (
                <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div className="h-full bg-blue-600 transition-all" style={{ width: `${uploadProgress}%` }} />
                </div>
              )}

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                    <tr>
                      <th className="p-4">Filename</th>
                      <th className="p-4">Provider</th>
                      <th className="p-4">Size</th>
                      <th className="p-4">SHA-256</th>
                      <th className="p-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {files.length === 0 && (
                      <tr>
                        <td colSpan={5} className="p-6 text-center text-slate-500">
                          No files uploaded for this project yet.
                        </td>
                      </tr>
                    )}
                    {files.map((f) => (
                      <tr key={f.id}>
                        <td className="p-4 font-medium">{f.filename}</td>
                        <td className="p-4 font-mono text-xs">{f.storage_provider}</td>
                        <td className="p-4 font-mono text-xs tabular-nums">{(f.size_bytes / 1024).toFixed(1)} KB</td>
                        <td className="p-4 font-mono text-xs">{String(f.sha256_hash).slice(0, 14)}...</td>
                        <td className="p-4 text-right space-x-3">
                          <button
                            type="button"
                            onClick={() => handleDownloadFile(f.id, f.filename)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>Download</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmState({
                                open: true,
                                title: `Delete "${f.filename}"?`,
                                description: 'This permanently deletes the file from storage.',
                                confirmLabel: 'Delete File',
                                destructive: true,
                                action: async () => {
                                  try {
                                    await apiRequest(`/api/dashboard/projects/${selectedProjectId}/files/${f.id}`, {
                                      method: 'DELETE',
                                      token: accessToken,
                                    });
                                    setConfirmState(null);
                                    await loadProjectScopedData();
                                    flash('ok', 'File deleted.');
                                  } catch (err) {
                                    setConfirmState(null);
                                    flash('err', err instanceof Error ? err.message : 'Failed to delete file.');
                                  }
                                },
                              })
                            }
                            className="text-xs font-medium text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ANALYTICS TAB */}
          {tab === 'analytics' && (
            <div className="space-y-6">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
                <h2 className="font-display text-base font-bold">Daily Authentication Requests</h2>
                {analytics.daily.length === 0 ? (
                  <p className="text-sm text-slate-500">
                    No API telemetry recorded yet. Call /v1/auth endpoints via SDK Playground to populate real analytics.
                  </p>
                ) : (
                  <div className="space-y-3">
                    {analytics.daily.map((d) => {
                      const maxTotal = Math.max(...analytics.daily.map((x) => Number(x.total)), 1);
                      const pct = Math.round((Number(d.total) / maxTotal) * 100);
                      return (
                        <div key={d.day} className="space-y-1 text-xs">
                          <div className="flex justify-between font-mono tabular-nums">
                            <span>{d.day}</span>
                            <span>
                              {d.total} total · {d.succeeded} ok · {d.failed} failed · {d.avgLatency} ms avg
                            </span>
                          </div>
                          <div className="h-2.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                            <div className="h-full bg-blue-600" style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                    <tr>
                      <th className="p-4">Endpoint</th>
                      <th className="p-4">Requests</th>
                      <th className="p-4">Succeeded</th>
                      <th className="p-4">Avg Latency</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800 font-mono text-xs tabular-nums">
                    {analytics.byEndpoint.map((ep) => (
                      <tr key={ep.endpoint}>
                        <td className="p-4">{ep.endpoint}</td>
                        <td className="p-4">{ep.total}</td>
                        <td className="p-4">{ep.succeeded}</td>
                        <td className="p-4">{ep.avgLatency} ms</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* WEBHOOKS TAB */}
          {tab === 'webhooks' && (
            <div className="space-y-6">
              {revealedWebhookSecret && (
                <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4 text-xs space-y-1">
                  <div className="font-bold">Webhook Signing Secret (displayed once):</div>
                  <code className="block font-mono break-all">{revealedWebhookSecret}</code>
                </div>
              )}

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!selectedProject) return;
                  try {
                    const res = await apiRequest<{ signingSecret: string }>(
                      `/api/dashboard/projects/${selectedProject.id}/webhooks`,
                      {
                        method: 'POST',
                        token: accessToken,
                        body: { url: newHookUrl, events: newHookEvents },
                      }
                    );
                    setRevealedWebhookSecret(res.signingSecret);
                    setNewHookUrl('');
                    await loadProjectScopedData();
                    flash('ok', 'Webhook created.');
                  } catch (err) {
                    flash('err', err instanceof Error ? err.message : 'Failed to create webhook.');
                  }
                }}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
              >
                <h2 className="font-display text-base font-bold">Register Webhook Endpoint</h2>
                <input
                  type="url"
                  required
                  value={newHookUrl}
                  onChange={(e) => setNewHookUrl(e.target.value)}
                  placeholder="https://api.yourapp.com/webhooks/sandeep-auth"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                />
                <div className="flex flex-wrap gap-3 text-xs font-mono">
                  {['user.registered', 'user.verified', 'user.signed_in', 'webhook.test'].map((ev) => (
                    <label key={ev} className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={newHookEvents.includes(ev)}
                        onChange={(e) =>
                          setNewHookEvents((prev) =>
                            e.target.checked ? [...prev, ev] : prev.filter((x) => x !== ev)
                          )
                        }
                      />
                      <span>{ev}</span>
                    </label>
                  ))}
                </div>
                <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white cursor-pointer">
                  Create Webhook
                </button>
              </form>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800">
                {webhooks.webhooks.length === 0 && (
                  <div className="p-6 text-sm text-slate-500">No webhooks registered for this project.</div>
                )}
                {webhooks.webhooks.map((w) => (
                  <div key={w.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <div className="font-mono text-xs font-semibold">{w.url}</div>
                      <div className="text-xs text-slate-500 mt-0.5">
                        {w.status} · Secret {w.secret_prefix}
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await apiRequest(`/api/dashboard/projects/${selectedProjectId}/webhooks/${w.id}/test`, {
                              method: 'POST',
                              token: accessToken,
                            });
                            await loadProjectScopedData();
                            flash('ok', 'Test webhook delivery recorded.');
                          } catch (err) {
                            flash('err', err instanceof Error ? err.message : 'Webhook test failed.');
                          }
                        }}
                        className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                      >
                        Send Test
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await apiRequest(`/api/dashboard/projects/${selectedProjectId}/webhooks/${w.id}`, {
                              method: 'DELETE',
                              token: accessToken,
                            });
                            await loadProjectScopedData();
                            flash('ok', 'Webhook revoked.');
                          } catch (err) {
                            flash('err', err instanceof Error ? err.message : 'Failed to revoke webhook.');
                          }
                        }}
                        className="text-xs font-medium text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                      >
                        Revoke
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* SDK PLAYGROUND TAB */}
          {tab === 'playground' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="font-display text-base font-bold">Live /v1 Authentication API Playground</h2>
                  <p className="text-xs text-slate-500 mt-1">
                    Execute real /v1/auth/* calls against your project API key. Disabled sign-in methods automatically return 403 auth_method_disabled.
                  </p>
                </div>
                {selectedProject && (
                  <div className="text-xs text-slate-500 flex flex-wrap items-center gap-3">
                    <span>
                      Google:{' '}
                      <strong className={selectedProject.google_enabled !== 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}>
                        {selectedProject.google_enabled !== 0 ? 'ON' : 'OFF'}
                      </strong>
                    </span>
                    <span>
                      Email/Pass:{' '}
                      <strong className={selectedProject.email_password_enabled !== 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}>
                        {selectedProject.email_password_enabled !== 0 ? 'ON' : 'OFF'}
                      </strong>
                    </span>
                    <span>
                      GitHub:{' '}
                      <strong className={selectedProject.github_enabled === 1 ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}>
                        {selectedProject.github_enabled === 1 ? 'ON' : 'OFF'}
                      </strong>
                    </span>
                  </div>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  value={pgApiKey}
                  onChange={(e) => setPgApiKey(e.target.value)}
                  placeholder="Paste project secret key (sa_live_...)"
                  className="sm:col-span-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono"
                />
                <input
                  value={pgEmail}
                  onChange={(e) => setPgEmail(e.target.value)}
                  placeholder="End-user email"
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
                <input
                  value={pgName}
                  onChange={(e) => setPgName(e.target.value)}
                  placeholder="End-user name"
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
                <input
                  type="password"
                  value={pgPassword}
                  onChange={(e) => setPgPassword(e.target.value)}
                  placeholder="End-user password"
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
                <input
                  value={pgVerifyToken}
                  onChange={(e) => setPgVerifyToken(e.target.value)}
                  placeholder="Verification token from delivered email"
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono"
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => runPlaygroundStep('providers')} className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-semibold cursor-pointer">
                  0. /v1/auth/providers
                </button>
                <button type="button" onClick={() => runPlaygroundStep('register')} className="rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white cursor-pointer">
                  1. /v1/auth/register
                </button>
                <button type="button" onClick={() => runPlaygroundStep('verify')} className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-semibold cursor-pointer">
                  2. /v1/auth/verify-email
                </button>
                <button type="button" onClick={() => runPlaygroundStep('login')} className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-semibold cursor-pointer">
                  3. /v1/auth/login
                </button>
                <button type="button" onClick={() => runPlaygroundStep('me')} className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-semibold cursor-pointer">
                  4. /v1/auth/me
                </button>
                <button type="button" onClick={() => runPlaygroundStep('logout')} className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-semibold cursor-pointer">
                  5. /v1/auth/logout
                </button>
              </div>
              {pgLog && (
                <pre className="rounded-lg bg-slate-950 p-4 text-xs text-slate-100 font-mono overflow-x-auto">{pgLog}</pre>
              )}
            </div>
          )}

          {/* EMAIL & GMAIL WORKSPACE TAB */}
          {tab === 'email' && (
            <div className="space-y-6">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <h2 className="font-display text-base font-bold">Gmail Workspace Delivery</h2>
                    <p className="text-xs text-slate-500 mt-1">
                      Connect your Google account via Gmail Workspace OAuth to dispatch transactional verification emails and inspect live delivery logs.
                    </p>
                  </div>
                  {gmailAccessToken ? (
                    <button
                      type="button"
                      onClick={loadGmailInbox}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-semibold cursor-pointer"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>Refresh Gmail</span>
                    </button>
                  ) : (
                    <div className="w-full sm:w-64">
                      <GoogleSignInButton
                        label={gmailConnecting ? 'Connecting Gmail...' : 'Connect Gmail via Google'}
                        disabled={gmailConnecting}
                        onClick={async () => {
                          setGmailConnecting(true);
                          setGmailError(null);
                          try {
                            const res = await signInWithGoogleWorkspace(account.email);
                            onSetGmailToken(res.accessToken);
                            flash('ok', 'Gmail connected for this session.');
                          } catch (err) {
                            const msg = formatGoogleAuthError(err, 'gmail');
                            setGmailError(msg);
                            flash('err', msg);
                          } finally {
                            setGmailConnecting(false);
                          }
                        }}
                      />
                    </div>
                  )}
                </div>

                {gmailError && (
                  <div className="rounded-lg bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-400">{gmailError}</div>
                )}

                {gmailAccessToken && (
                  <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                    <div className="text-xs font-semibold text-slate-500">Recent Gmail Messages (Live API)</div>
                    {gmailLoading ? (
                      <div className="h-24 rounded-lg bg-slate-100 dark:bg-slate-800 animate-pulse" />
                    ) : gmailMessages.length === 0 ? (
                      <div className="text-xs text-slate-500">No messages returned from Gmail.</div>
                    ) : (
                      <div className="divide-y divide-slate-200 dark:divide-slate-800">
                        {gmailMessages.map((m) => (
                          <div key={m.id} className="py-2 text-xs">
                            <div className="font-semibold text-slate-900 dark:text-white">{m.subject}</div>
                            <div className="text-slate-500">{m.from} · {m.date}</div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Branded Template Dispatch with Mandatory Confirmation */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
                <h2 className="font-display text-base font-bold">Dispatch Branded Transactional Email</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type="email"
                    value={emailRecipient}
                    onChange={(e) => setEmailRecipient(e.target.value)}
                    placeholder="Recipient email"
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                  <select
                    value={emailTemplate}
                    onChange={(e) => setEmailTemplate(e.target.value)}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  >
                    <option value="welcome">Welcome Email</option>
                    <option value="verify_email">Email Verification</option>
                    <option value="reset_password">Password Reset</option>
                    <option value="login_notification">Login Notification</option>
                    <option value="security_alert">Security Alert</option>
                    <option value="project_invitation">Project Invitation</option>
                    <option value="usage_notification">Usage Notification</option>
                  </select>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setConfirmState({
                      open: true,
                      title: `Send "${emailTemplate}" email?`,
                      description: `Confirm sending a branded Sandeep Auth "${emailTemplate}" email to ${emailRecipient}${
                        gmailAccessToken ? ' using your connected Gmail account' : ''
                      }.`,
                      confirmLabel: 'Send Email',
                      action: async () => {
                        try {
                          const res = await apiRequest<{ delivered: boolean; provider: string; error?: string }>(
                            '/api/dashboard/email/send-test',
                            {
                              method: 'POST',
                              token: accessToken,
                              body: {
                                recipientEmail: emailRecipient,
                                templateType: emailTemplate,
                                projectName: selectedProject?.name,
                                gmailAccessToken: gmailAccessToken || undefined,
                              },
                            }
                          );
                          setConfirmState(null);
                          const logsRes = await apiRequest<{ logs: any[] }>('/api/dashboard/email-logs', { token: accessToken });
                          setEmailLogs(logsRes.logs);
                          if (res.delivered) {
                            flash('ok', `Email sent via ${res.provider}.`);
                          } else {
                            flash('err', res.error || 'Email provider not configured.');
                          }
                        } catch (err) {
                          setConfirmState(null);
                          flash('err', err instanceof Error ? err.message : 'Failed to send test email.');
                        }
                      },
                    })
                  }
                  className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white cursor-pointer"
                >
                  Send Transactional Email
                </button>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                    <tr>
                      <th className="p-4">Recipient</th>
                      <th className="p-4">Template</th>
                      <th className="p-4">Provider</th>
                      <th className="p-4">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                    {emailLogs.map((l) => (
                      <tr key={l.id}>
                        <td className="p-4 font-mono">{l.recipient_email}</td>
                        <td className="p-4">{l.template_type}</td>
                        <td className="p-4 font-mono">{l.provider}</td>
                        <td className="p-4 font-semibold capitalize">{l.status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* AUDIT LOGS TAB */}
          {tab === 'audit' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                  <tr>
                    <th className="p-4">Timestamp</th>
                    <th className="p-4">Action</th>
                    <th className="p-4">Actor</th>
                    <th className="p-4">Resource</th>
                    <th className="p-4">IP</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800 font-mono text-xs tabular-nums">
                  {auditLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="p-4 whitespace-nowrap">{new Date(log.created_at).toLocaleString()}</td>
                      <td className="p-4 font-semibold">{log.action}</td>
                      <td className="p-4">{log.actor_email}</td>
                      <td className="p-4">{log.resource_type}</td>
                      <td className="p-4">{log.ip_address || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* BILLING TAB (UPI Gateway + 3-Day Free Trial + Required Auto-Pay + Payment Confirmation) */}
          {tab === 'billing' && billing && (
            <div className="space-y-6">
              <div
                className={`rounded-xl border p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
                  billing.current?.plan_code === 'prime_1h'
                    ? 'border-amber-400/70 dark:border-amber-500/60 bg-gradient-to-r from-amber-500/10 via-white to-white dark:from-amber-500/15 dark:via-slate-900 dark:to-slate-900'
                    : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                }`}
              >
                <div>
                  <div className="flex items-center gap-2 text-xs text-slate-500">
                    <span>Current Subscription</span>
                    {billing.current?.plan_code === 'prime_1h' && <GoldenPrimeLogo size="sm" showLabel />}
                  </div>
                  <div className="font-display text-xl font-bold mt-0.5 flex items-center gap-2">
                    <span>
                      {billing.current?.plan_name || 'Free'} Plan ·{' '}
                      {billing.current?.is_trial ? '3-Day Free Trial' : billing.current?.status}
                    </span>
                  </div>
                  {billing.current?.plan_code === 'prime_1h' && billing.current?.current_period_end && (
                    <div className="text-xs font-medium text-amber-600 dark:text-amber-400 mt-1">
                      1-Hour Golden Prime active until {new Date(billing.current.current_period_end).toLocaleTimeString()}
                    </div>
                  )}
                  {billing.current?.is_trial === 1 && billing.current?.trial_ends_at && (
                    <div className="text-xs text-blue-600 dark:text-blue-400 mt-1">
                      Trial ends {new Date(billing.current.trial_ends_at).toLocaleString()} · UPI Auto-Pay required &amp; active
                      {billing.current.auto_pay_upi_id ? ` (${billing.current.auto_pay_upi_id})` : ''}
                      {billing.current.auto_pay_mandate_ref ? ` · Ref ${billing.current.auto_pay_mandate_ref}` : ''}
                    </div>
                  )}
                </div>
                <div className="flex flex-col sm:items-end gap-2">
                  <div className="text-xs text-slate-500">
                    Payment provider:{' '}
                    {billing.upiConfigured
                      ? `Sandeep UPI Gateway (${billing.gatewayMode === 'test' ? 'Test Mode /api/v1/orders' : 'Live Intent /api/v1/live/orders'})`
                      : 'Sandeep UPI Gateway (Server env vars not yet configured)'}
                  </div>
                  <div className="text-[11px] font-mono text-slate-500">
                    Webhook: {typeof window !== 'undefined' ? `${window.location.origin}/api/webhooks/payments` : '/api/webhooks/payments'}
                  </div>
                  <div className="text-[11px] font-mono text-slate-500">
                    Return URL: {typeof window !== 'undefined' ? `${window.location.origin}/billing` : '/billing'}
                  </div>
                  {billing.current?.is_trial === 1 ? (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await apiRequest('/api/dashboard/billing/change-plan', {
                            method: 'POST',
                            token: accessToken,
                            body: { planCode: 'free' },
                          });
                          const b = await apiRequest<any>('/api/dashboard/billing', { token: accessToken });
                          setBilling(b);
                          flash('ok', 'Trial cancelled and reverted to Free plan.');
                        } catch (err) {
                          flash('err', err instanceof Error ? err.message : 'Unable to cancel trial.');
                        }
                      }}
                      className="rounded-lg border border-red-300 dark:border-red-800 px-3 py-1.5 text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-500/10 cursor-pointer"
                    >
                      Cancel Trial (Switch to Free)
                    </button>
                  ) : billing.current?.plan_code !== 'free' ? (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const nextEnabled = !billing.current?.auto_pay_enabled;
                          if (nextEnabled && !billing.current?.auto_pay_upi_id && !trialUpiId.trim()) {
                            flash('err', 'Enter your UPI ID (e.g. name@upi) below to enable Auto-Pay.');
                            return;
                          }
                          await apiRequest('/api/dashboard/billing/auto-pay', {
                            method: 'POST',
                            token: accessToken,
                            body: {
                              autoPayEnabled: nextEnabled,
                              upiId: trialUpiId.trim() || undefined,
                            },
                          });
                          const b = await apiRequest<any>('/api/dashboard/billing', { token: accessToken });
                          setBilling(b);
                          flash('ok', nextEnabled ? 'UPI Auto-Pay enabled for renewal.' : 'UPI Auto-Pay disabled.');
                        } catch (err) {
                          flash('err', err instanceof Error ? err.message : 'Unable to update Auto-Pay setting.');
                        }
                      }}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      {billing.current?.auto_pay_enabled ? 'Disable Auto-Pay' : 'Enable UPI Auto-Pay'}
                    </button>
                  ) : null}
                </div>
              </div>

              {payNowError && (
                <div className="rounded-xl border border-red-300 dark:border-red-800 bg-red-500/10 px-4 py-3 text-xs text-red-700 dark:text-red-300">
                  {payNowError}
                </div>
              )}

              {completedPayment && (
                <div
                  className={`rounded-xl border p-5 space-y-3 ${
                    completedPayment.planCode === 'prime_1h'
                      ? 'border-amber-400/80 dark:border-amber-500/70 bg-gradient-to-r from-emerald-500/10 via-amber-500/10 to-white dark:from-emerald-500/15 dark:via-amber-500/10 dark:to-slate-900'
                      : 'border-emerald-500/50 bg-emerald-500/10'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-start gap-3">
                      <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-white">
                        <Check className="h-4 w-4" />
                      </div>
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-display text-base font-bold text-emerald-700 dark:text-emerald-300">
                            Payment Completed &amp; Verified
                          </span>
                          {completedPayment.planCode === 'prime_1h' && <GoldenPrimeLogo size="sm" showLabel />}
                        </div>
                        <div className="text-xs text-slate-700 dark:text-slate-200">
                          <span className="font-semibold">{completedPayment.planName}</span> is now active on your account
                          {completedPayment.periodEnd
                            ? ` until ${new Date(completedPayment.periodEnd).toLocaleString()}`
                            : '.'}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        addDismissedPaidOrderId(completedPayment.id);
                        setCompletedPayment(null);
                      }}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 px-2.5 py-1 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-emerald-500/20 text-xs">
                    <div>
                      <div className="text-slate-500">Amount Paid</div>
                      <div className="font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                        ₹{(completedPayment.amountMinor / 100).toLocaleString('en-IN', {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Order Reference</div>
                      <div className="font-mono font-semibold text-slate-900 dark:text-white">
                        {completedPayment.orderRef}
                        {completedPayment.gatewayOrderRef ? ` (${completedPayment.gatewayOrderRef})` : ''}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">UTR / Transaction ID</div>
                      <div className="font-mono font-semibold text-slate-900 dark:text-white">
                        {completedPayment.transactionId || 'Verified via Gateway'}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Verified At</div>
                      <div className="font-mono text-slate-900 dark:text-white">
                        {completedPayment.paidAt ? new Date(completedPayment.paidAt).toLocaleString() : 'Just now'}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {activeCheckout && (
                <div className="rounded-xl border border-blue-500/40 bg-blue-500/5 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold text-blue-600 dark:text-blue-400">
                        UPI Payment Request Ready · Awaiting Payment &amp; Auto-Verification ({activeCheckout.status}
                        {checkingPaymentStatus ? ' · checking…' : ''})
                      </div>
                      <div className="font-mono text-sm font-bold mt-0.5 tabular-nums">
                        ₹{(activeCheckout.amountMinor / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} · Order {activeCheckout.orderRef}
                        {activeCheckout.gatewayOrderRef ? ` · Gateway Ref ${activeCheckout.gatewayOrderRef}` : ''}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {activeCheckout.checkoutUrl && (
                        <a
                          href={activeCheckout.checkoutUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700"
                        >
                          Proceed to Sandeep UPI Checkout →
                        </a>
                      )}
                      {activeCheckout.upiIntentUrl && (
                        <a
                          href={activeCheckout.upiIntentUrl}
                          className="rounded-lg border border-blue-600 px-3 py-2 text-xs font-semibold text-blue-600 dark:text-blue-400 hover:bg-blue-500/10"
                        >
                          Pay via UPI App (GPay / PhonePe / Paytm)
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            const st = await apiRequest<{ order: any }>(
                              `/api/dashboard/billing/orders/${activeCheckout.id}/status`,
                              { token: accessToken }
                            );
                            const b = await apiRequest<any>('/api/dashboard/billing', { token: accessToken });
                            setBilling(b);
                            if (st.order.status === 'paid') {
                              await applySettledOrderBanner(st.order, b);
                              return;
                            }
                            setActiveCheckout((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    status: st.order.status,
                                    gatewayOrderRef: st.order.gateway_order_ref ?? prev.gatewayOrderRef,
                                  }
                                : null
                            );
                            flash('ok', `Order ${activeCheckout.orderRef} status: ${st.order.status}.`);
                          } catch (err) {
                            flash('err', err instanceof Error ? err.message : 'Failed to refresh payment status.');
                          }
                        }}
                        className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        Refresh Payment Status
                      </button>
                    </div>
                  </div>
                  {!activeCheckout.checkoutUrl && !activeCheckout.upiIntentUrl && (
                    <div className="text-xs text-slate-600 dark:text-slate-300">
                      Gateway created this order in <span className="font-mono">{activeCheckout.mode || 'test'}</span> mode without a public checkout URL. Verify via gateway status polling or submit your UTR reference below once settled.
                    </div>
                  )}
                </div>
              )}

              {billing.trialEligible && (
                <div className="rounded-xl border border-blue-500/30 bg-blue-500/5 p-5 space-y-3">
                  <div>
                    <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white">
                      3-Day Free Trial (UPI Auto-Pay Required)
                    </h3>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                      Unlock Starter, Growth, or Business quotas free for {billing.trialDays ?? 3} days. A valid UPI ID is required for Auto-Pay — when your 3-day trial ends, a monthly UPI Auto-Pay renewal order is automatically generated unless you cancel first.
                    </p>
                  </div>
                  <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                      Required Auto-Pay UPI ID:
                    </label>
                    <input
                      value={trialUpiId}
                      onChange={(e) => setTrialUpiId(e.target.value)}
                      placeholder="yourname@upi (required for 3-day trial)"
                      className="sm:w-72 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs font-mono"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
                {billing.plans.map((p) => {
                  const isCurrent = billing.current?.plan_code === p.code;
                  const isPrime1h = p.code === 'prime_1h';
                  const isPaidPlan = (p.price_monthly_inr_paise ?? 0) > 0;
                  const inrRupees = ((p.price_monthly_inr_paise ?? 0) / 100).toLocaleString('en-IN');
                  const isBusy = creatingPlanCode === p.code;
                  const canTriggerPlanAction = !isBusy && (!isCurrent || Boolean(billing.current?.is_trial));

                  const openCheckoutTarget = (targetUrl: string) => {
                    try {
                      if (targetUrl.toLowerCase().startsWith('upi:')) {
                        window.location.assign(targetUrl);
                        return;
                      }
                      // Open hosted Sandeep UPI Checkout in a new tab so this Billing page stays open & auto-polls until verified
                      const link = document.createElement('a');
                      link.href = targetUrl;
                      link.target = '_blank';
                      link.rel = 'noopener noreferrer';
                      document.body.appendChild(link);
                      link.click();
                      link.remove();
                    } catch {
                      // Fallback link stays visible in activeCheckout card above
                    }
                  };

                  const handleSelectOrPayPlan = async () => {
                    if (!canTriggerPlanAction) return;
                    setPayNowError(null);
                    setCreatingPlanCode(p.code);
                    try {
                      const res = await apiRequest<{
                        pendingOrder?: any;
                        checkoutUrl?: string;
                        upiIntentUrl?: string;
                        updated?: boolean;
                        message?: string;
                      }>('/api/dashboard/billing/change-plan', {
                        method: 'POST',
                        token: accessToken,
                        body: { planCode: p.code },
                      });
                      if (res.pendingOrder) {
                        setCompletedPayment(null);
                        setActiveCheckout(res.pendingOrder);
                        writePendingCheckoutStorage(res.pendingOrder.id);
                      }
                      const b = await apiRequest<any>('/api/dashboard/billing', { token: accessToken });
                      setBilling(b);
                      const directTarget = res.checkoutUrl || res.upiIntentUrl;
                      if (directTarget) {
                        openCheckoutTarget(directTarget);
                        flash(
                          'ok',
                          res.message ||
                            `Checkout opened for ${p.name} (₹${inrRupees}). Status auto-updates once paid.`
                        );
                      } else if (res.pendingOrder) {
                        flash('ok', res.message || `UPI order ${res.pendingOrder.orderRef} created.`);
                      } else {
                        flash('ok', `Switched to ${p.name} plan.`);
                      }
                    } catch (err) {
                      const msg = err instanceof Error ? err.message : 'Unable to create UPI payment for plan.';
                      setPayNowError(msg);
                      flash('err', msg);
                    } finally {
                      setCreatingPlanCode(null);
                    }
                  };

                  return (
                    <div
                      key={p.code}
                      className={`rounded-xl border p-5 flex flex-col justify-between space-y-4 ${
                        isPrime1h
                          ? 'border-amber-400/80 dark:border-amber-500/70 bg-gradient-to-b from-amber-500/12 via-white to-white dark:from-amber-500/15 dark:via-slate-900 dark:to-slate-900 shadow-[0_0_24px_-10px_rgba(245,158,11,0.45)]'
                          : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                      }`}
                    >
                      <div>
                        {isPrime1h ? (
                          <div className="space-y-1.5">
                            <GoldenPrimeLogo size="md" showLabel />
                            <div className="font-display text-lg font-bold text-slate-900 dark:text-white">
                              {p.name}
                            </div>
                          </div>
                        ) : (
                          <div className="font-display text-lg font-bold">{p.name}</div>
                        )}

                        {isPaidPlan && canTriggerPlanAction ? (
                          <button
                            type="button"
                            onClick={handleSelectOrPayPlan}
                            disabled={isBusy}
                            title={`Tap to open ₹${inrRupees} checkout`}
                            className={`mt-1 text-left group inline-flex items-baseline gap-1 cursor-pointer rounded-md px-1.5 py-0.5 -ml-1.5 transition-colors ${
                              isPrime1h
                                ? 'hover:bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                : 'hover:bg-blue-500/10 text-slate-900 dark:text-white'
                            }`}
                          >
                            <span className="text-2xl font-bold tabular-nums underline decoration-dotted underline-offset-4">
                              ₹{inrRupees}
                            </span>
                            <span className="text-xs font-semibold text-slate-500">
                              {isPrime1h ? '/ 1 hr' : '/ mo'}
                            </span>
                          </button>
                        ) : (
                          <div className="text-2xl font-bold tabular-nums mt-1">
                            ₹{inrRupees}
                            <span className="text-xs font-semibold text-slate-500 ml-1">
                              {isPrime1h ? '/ 1 hr' : '/ mo'}
                            </span>
                          </div>
                        )}

                        {isPrime1h ? (
                          <div className="text-xs font-medium text-amber-600 dark:text-amber-400 mt-1">
                            1-hour instant pass · Auto-expires after 1 hr
                          </div>
                        ) : (
                          isPaidPlan && (
                            <div className="text-xs font-medium text-blue-600 dark:text-blue-400 mt-0.5">
                              3-day free trial · Auto-Pay required
                            </div>
                          )
                        )}
                        <div className="text-xs text-slate-500 mt-2 space-y-1 tabular-nums">
                          <div>{p.project_limit} Projects</div>
                          <div>{p.api_request_limit.toLocaleString()} Requests/mo</div>
                        </div>
                      </div>
                      <div className="space-y-2">
                        {isPaidPlan && !isPrime1h && !isCurrent && billing.trialEligible && (
                          <button
                            type="button"
                            onClick={async () => {
                              const cleanedUpi = trialUpiId.trim();
                              if (!/^[a-zA-Z0-9._-]{2,}@[a-zA-Z0-9.-]{2,}$/.test(cleanedUpi)) {
                                flash('err', 'Enter a valid Auto-Pay UPI ID (e.g. name@upi) above to start your 3-day free trial.');
                                return;
                              }
                              try {
                                const res = await apiRequest<{
                                  trialEndsAt: string;
                                  autoPayEnabled: boolean;
                                  planName: string;
                                }>('/api/dashboard/billing/start-trial', {
                                  method: 'POST',
                                  token: accessToken,
                                  body: {
                                    planCode: p.code,
                                    autoPayEnabled: true,
                                    upiId: cleanedUpi,
                                  },
                                });
                                const b = await apiRequest<any>('/api/dashboard/billing', { token: accessToken });
                                setBilling(b);
                                flash(
                                  'ok',
                                  `3-day free trial started for ${res.planName} until ${new Date(res.trialEndsAt).toLocaleDateString()} with UPI Auto-Pay (${cleanedUpi}).`
                                );
                              } catch (err) {
                                flash('err', err instanceof Error ? err.message : 'Unable to start 3-day free trial.');
                              }
                            }}
                            className="w-full rounded-lg border border-blue-600 text-blue-600 dark:text-blue-400 hover:bg-blue-500/10 px-3 py-2 text-xs font-semibold cursor-pointer"
                          >
                            Start 3-Day Free Trial
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={!canTriggerPlanAction}
                          onClick={handleSelectOrPayPlan}
                          className={`w-full rounded-lg px-3 py-2 text-xs font-semibold ${
                            !canTriggerPlanAction
                              ? 'bg-slate-100 dark:bg-slate-800 text-slate-500 cursor-default'
                              : isPrime1h
                                ? 'bg-gradient-to-r from-amber-500 via-yellow-500 to-amber-600 text-slate-950 hover:from-amber-400 hover:to-amber-500 shadow-sm cursor-pointer'
                                : 'bg-blue-600 text-white hover:bg-blue-700 cursor-pointer'
                          }`}
                        >
                          {isBusy
                            ? 'Opening Checkout...'
                            : isCurrent && !billing.current?.is_trial
                              ? isPrime1h
                                ? 'Active Prime Pass'
                                : 'Current Plan'
                              : isCurrent && billing.current?.is_trial
                                ? 'Upgrade Now via UPI'
                                : !isPaidPlan
                                  ? 'Switch to Free'
                                  : isPrime1h
                                    ? 'Pay ₹1 & Open Checkout'
                                    : `Pay ₹${inrRupees} via UPI`}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {billing.orders && billing.orders.length > 0 && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
                  <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-display font-bold text-sm">Recent UPI Checkout Orders &amp; Payment Confirmation</span>
                    <span className="text-xs text-slate-500">Complete payment via checkout link or enter your UPI UTR / Transaction ID</span>
                  </div>
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <tr>
                        <th className="p-3">Order / Gateway Ref</th>
                        <th className="p-3">Type / Plan</th>
                        <th className="p-3">Amount</th>
                        <th className="p-3">Status</th>
                        <th className="p-3">UTR / Txn Ref</th>
                        <th className="p-3 text-right">Confirm / Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {billing.orders.map((ord) => {
                        const canSubmitUtr = ord.status === 'pending' || ord.status === 'pending_verification';
                        const utrVal = utrByOrder[ord.id] ?? '';
                        return (
                          <tr key={ord.id}>
                            <td className="p-3 font-mono font-semibold">
                              <div>{ord.order_ref}</div>
                              {ord.gateway_order_ref && (
                                <div className="text-[10px] font-normal text-slate-500">{ord.gateway_order_ref}</div>
                              )}
                              {ord.is_autopay === 1 && (
                                <span className="text-[10px] font-sans font-semibold text-blue-600 dark:text-blue-400">
                                  Auto-Pay
                                </span>
                              )}
                            </td>
                            <td className="p-3 capitalize">
                              {ord.payment_type === 'custom_payment' ? (ord.description || 'Custom UPI Payment') : ord.plan_code}
                            </td>
                            <td className="p-3 font-mono tabular-nums">
                              ₹{(ord.amount_minor / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </td>
                            <td className="p-3 font-mono">{ord.status}</td>
                            <td className="p-3 font-mono text-slate-600 dark:text-slate-300">
                              {ord.transaction_id || '—'}
                            </td>
                            <td className="p-3 text-right">
                              <div className="flex flex-wrap items-center justify-end gap-2">
                                {ord.checkout_url && canSubmitUtr && (
                                  <a
                                    href={ord.checkout_url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={() => {
                                      writePendingCheckoutStorage(ord.id);
                                      setCompletedPayment(null);
                                      setActiveCheckout({
                                        id: ord.id,
                                        orderRef: ord.order_ref,
                                        gatewayOrderRef: ord.gateway_order_ref ?? null,
                                        amountMinor: ord.amount_minor,
                                        status: ord.status,
                                        checkoutUrl: ord.checkout_url,
                                        upiIntentUrl: ord.upi_intent_url ?? null,
                                      });
                                    }}
                                    className="font-semibold text-blue-600 dark:text-blue-400 hover:underline"
                                  >
                                    Open Checkout
                                  </a>
                                )}
                                {ord.upi_intent_url && canSubmitUtr && (
                                  <a
                                    href={ord.upi_intent_url}
                                    className="font-semibold text-blue-600 dark:text-blue-400 hover:underline"
                                  >
                                    Pay UPI App
                                  </a>
                                )}
                                {canSubmitUtr && (
                                  <div className="inline-flex items-center gap-1.5">
                                    <input
                                      value={utrVal}
                                      onChange={(e) => setUtrByOrder((prev) => ({ ...prev, [ord.id]: e.target.value }))}
                                      placeholder="Enter UTR / Txn ID"
                                      className="w-36 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-[11px] font-mono"
                                    />
                                    <button
                                      type="button"
                                      disabled={utrBusyOrderId === ord.id}
                                      onClick={async () => {
                                        const txId = (utrByOrder[ord.id] || '').trim();
                                        if (txId.length < 6) {
                                          flash('err', 'Enter a valid UPI Transaction ID / UTR (at least 6 characters).');
                                          return;
                                        }
                                        setUtrBusyOrderId(ord.id);
                                        try {
                                          const confirmRes = await apiRequest<{ message?: string }>(
                                            `/api/dashboard/billing/orders/${ord.id}/confirm`,
                                            {
                                              method: 'POST',
                                              token: accessToken,
                                              body: { transactionId: txId },
                                            }
                                          );
                                          writePendingCheckoutStorage(ord.id);
                                          setActiveCheckout({
                                            id: ord.id,
                                            orderRef: ord.order_ref,
                                            gatewayOrderRef: ord.gateway_order_ref ?? null,
                                            amountMinor: ord.amount_minor,
                                            status: 'needs_review',
                                            checkoutUrl: ord.checkout_url ?? null,
                                            upiIntentUrl: ord.upi_intent_url ?? null,
                                          });
                                          const b = await apiRequest<any>('/api/dashboard/billing?sync=1', { token: accessToken });
                                          setBilling(b);
                                          setUtrByOrder((prev) => {
                                            const copy = { ...prev };
                                            delete copy[ord.id];
                                            return copy;
                                          });
                                          if (b?.recentlySettledOrder?.id === ord.id) {
                                            await applySettledOrderBanner(b.recentlySettledOrder, b);
                                          } else {
                                            flash('ok', confirmRes.message || `Payment reference submitted for ${ord.order_ref}.`);
                                          }
                                        } catch (err) {
                                          flash('err', err instanceof Error ? err.message : 'Unable to confirm UPI payment.');
                                        } finally {
                                          setUtrBusyOrderId(null);
                                        }
                                      }}
                                      className="rounded bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                                    >
                                      Confirm Payment
                                    </button>
                                  </div>
                                )}
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      const stRes = await apiRequest<{ order: any }>(
                                        `/api/dashboard/billing/orders/${ord.id}/status`,
                                        { token: accessToken }
                                      );
                                      const b = await apiRequest<any>('/api/dashboard/billing', { token: accessToken });
                                      setBilling(b);
                                      if (stRes.order.status === 'paid') {
                                        await applySettledOrderBanner(stRes.order, b);
                                      } else {
                                        flash('ok', `Order ${ord.order_ref} status: ${stRes.order.status}.`);
                                      }
                                    } catch (err) {
                                      flash('err', err instanceof Error ? err.message : 'Unable to refresh order status.');
                                    }
                                  }}
                                  className="font-semibold text-slate-600 dark:text-slate-300 hover:underline cursor-pointer"
                                >
                                  Refresh Status
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {billing.history && billing.history.length > 0 && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
                  <div className="p-4 border-b border-slate-200 dark:border-slate-800 font-display font-bold text-sm">
                    Paid Invoices &amp; Billing History
                  </div>
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <tr>
                        <th className="p-3">Invoice</th>
                        <th className="p-3">Plan</th>
                        <th className="p-3">Amount</th>
                        <th className="p-3">Status</th>
                        <th className="p-3">Date</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {billing.history.map((inv) => (
                        <tr key={inv.id}>
                          <td className="p-3 font-mono font-semibold">{inv.invoice_number}</td>
                          <td className="p-3 capitalize">{inv.plan_code}</td>
                          <td className="p-3 font-mono tabular-nums">₹{(inv.amount_cents / 100).toLocaleString('en-IN')}</td>
                          <td className="p-3 font-mono text-emerald-600 dark:text-emerald-400">{inv.status}</td>
                          <td className="p-3 whitespace-nowrap">{new Date(inv.created_at).toLocaleString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* ACCOUNT & SECURITY TAB */}
          {tab === 'account' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    try {
                      await apiRequest('/api/account/me', {
                        method: 'PATCH',
                        token: accessToken,
                        body: { name: profileName },
                      });
                      await onAccountUpdated();
                      flash('ok', 'Profile updated.');
                    } catch (err) {
                      flash('err', err instanceof Error ? err.message : 'Profile update failed.');
                    }
                  }}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
                >
                  <h2 className="font-display text-base font-bold">Profile</h2>
                  <input
                    value={profileName}
                    onChange={(e) => setProfileName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                  <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white cursor-pointer">
                    Save Name
                  </button>
                </form>

                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    try {
                      await apiRequest('/api/account/change-password', {
                        method: 'POST',
                        token: accessToken,
                        body: { currentPassword, newPassword },
                      });
                      setCurrentPassword('');
                      setNewPassword('');
                      flash('ok', 'Password updated.');
                    } catch (err) {
                      flash('err', err instanceof Error ? err.message : 'Password update failed.');
                    }
                  }}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
                >
                  <h2 className="font-display text-base font-bold">Change Password</h2>
                  <input
                    type="password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="Current password (if set)"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="New password (min 8 chars)"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                  <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white cursor-pointer">
                    Update Password
                  </button>
                </form>
              </div>

              {/* Change Email */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
                <h2 className="font-display text-base font-bold">Change Email with Verification</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="flex gap-2">
                    <input
                      type="email"
                      value={newEmail}
                      onChange={(e) => setNewEmail(e.target.value)}
                      placeholder="New email address"
                      className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        const normalized = newEmail.trim().toLowerCase();
                        if (!normalized || !normalized.includes('@')) {
                          flash('err', 'Please enter a valid new email address.');
                          return;
                        }
                        if (normalized === account.email.toLowerCase()) {
                          flash('err', 'Please enter a different email address.');
                          return;
                        }
                        try {
                          const res = await apiRequest<{ emailDelivery?: { delivered: boolean; error?: string } }>(
                            '/api/account/change-email',
                            {
                              method: 'POST',
                              token: accessToken,
                              body: { newEmail: normalized, gmailAccessToken: gmailAccessToken || undefined },
                            }
                          );
                          if (res.emailDelivery?.delivered) {
                            flash('ok', 'Verification email sent to your new address.');
                          } else {
                            flash('err', res.emailDelivery?.error || 'Connect Gmail Workspace in the Email tab to send email change confirmations.');
                          }
                        } catch (err) {
                          flash('err', err instanceof Error ? err.message : 'Unable to request email change.');
                        }
                      }}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-semibold cursor-pointer"
                    >
                      Request
                    </button>
                  </div>
                  <div className="flex gap-2">
                    <input
                      value={emailChangeToken}
                      onChange={(e) => setEmailChangeToken(e.target.value)}
                      placeholder="Confirmation token"
                      className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        if (!emailChangeToken.trim()) {
                          flash('err', 'Please enter the confirmation token.');
                          return;
                        }
                        try {
                          await apiRequest('/api/account/confirm-email-change', {
                            method: 'POST',
                            token: accessToken,
                            body: { token: emailChangeToken.trim() },
                          });
                          setEmailChangeToken('');
                          setNewEmail('');
                          await onAccountUpdated();
                          flash('ok', 'Email address updated.');
                        } catch (err) {
                          flash('err', err instanceof Error ? err.message : 'Unable to confirm email change.');
                        }
                      }}
                      className="rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white cursor-pointer"
                    >
                      Confirm
                    </button>
                  </div>
                </div>
              </div>

              {/* Devices & Sessions */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
                <h2 className="font-display text-base font-bold">Active Devices & Sessions</h2>
                <div className="divide-y divide-slate-200 dark:divide-slate-800">
                  {sessions.map((s) => (
                    <div key={s.id} className="py-3 flex items-center justify-between gap-4 text-xs">
                      <div>
                        <div className="font-semibold">
                          {s.isCurrent ? 'Current Session' : 'Session'} · {s.ip_address}
                        </div>
                        <div className="text-slate-500 truncate max-w-md">{s.user_agent}</div>
                      </div>
                      {s.revoked_at ? (
                        <span className="text-slate-400">Revoked</span>
                      ) : (
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await apiRequest(`/api/account/sessions/${s.id}`, {
                                method: 'DELETE',
                                token: accessToken,
                              });
                              const r = await apiRequest<{ sessions: any[] }>('/api/account/sessions', { token: accessToken });
                              setSessions(r.sessions);
                              flash('ok', 'Session revoked.');
                            } catch (err) {
                              flash('err', err instanceof Error ? err.message : 'Unable to revoke session.');
                            }
                          }}
                          className="text-red-600 dark:text-red-400 font-semibold hover:underline cursor-pointer"
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Danger Zone */}
              <div className="rounded-xl border border-red-500/30 bg-red-500/5 p-6 flex items-center justify-between gap-4">
                <div>
                  <h2 className="font-display text-base font-bold text-red-700 dark:text-red-400">Delete Account</h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                    Permanently deactivate your account and revoke all active sessions.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setConfirmState({
                      open: true,
                      title: 'Delete your Sandeep Auth account?',
                      description: 'All active sessions will be revoked immediately. This action cannot be undone.',
                      confirmLabel: 'Delete Account',
                      destructive: true,
                      requireTypedText: 'DELETE MY ACCOUNT',
                      action: async () => {
                        try {
                          await apiRequest('/api/account/me', {
                            method: 'DELETE',
                            token: accessToken,
                            body: { confirmation: 'DELETE MY ACCOUNT' },
                          });
                          setConfirmState(null);
                          await onLogout();
                        } catch (err) {
                          setConfirmState(null);
                          flash('err', err instanceof Error ? err.message : 'Unable to delete account.');
                        }
                      },
                    })
                  }
                  className="rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 cursor-pointer"
                >
                  Delete Account
                </button>
              </div>
            </div>
          )}
        </main>
      </div>

      {confirmState && (
        <ConfirmDialog
          open={confirmState.open}
          title={confirmState.title}
          description={confirmState.description}
          confirmLabel={confirmState.confirmLabel}
          destructive={confirmState.destructive}
          requireTypedText={confirmState.requireTypedText}
          onConfirm={confirmState.action}
          onCancel={() => setConfirmState(null)}
        />
      )}
    </div>
  );
};
