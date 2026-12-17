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
import { apiRequest } from '../lib/api';
import {
  fetchRecentGmailMessages,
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
}) => {
  const [tab, setTab] = useState<DashboardTab>('overview');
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
  const [gmailError, setGmailError] = useState<string | null>(null);
  const [billing, setBilling] = useState<{
    plans: SubscriptionPlan[];
    current: any;
    history: any[];
    stripeConfigured: boolean;
  } | null>(null);
  const [sessions, setSessions] = useState<any[]>([]);
  const [aiAuditSummary, setAiAuditSummary] = useState<{ text: string; latencyMs: number; model: string } | null>(null);
  const [aiSummaryBusy, setAiSummaryBusy] = useState(false);

  // Forms
  const [newProjName, setNewProjName] = useState('');
  const [newProjEnv, setNewProjEnv] = useState<'development' | 'staging' | 'production'>('production');
  const [editDomains, setEditDomains] = useState('');
  const [editRedirects, setEditRedirects] = useState('');
  const [editProjName, setEditProjName] = useState('');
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
        setEditDomains(JSON.parse(first.allowed_domains_json || '[]').join(', '));
        setEditRedirects(JSON.parse(first.redirect_urls_json || '[]').join(', '));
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
    setEditDomains(JSON.parse(selectedProject.allowed_domains_json || '[]').join(', '));
    setEditRedirects(JSON.parse(selectedProject.redirect_urls_json || '[]').join(', '));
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
    if (tab === 'analytics') {
      const qs = selectedProjectId ? `?projectId=${encodeURIComponent(selectedProjectId)}` : '';
      apiRequest<{ daily: any[]; byEndpoint: any[] }>(`/api/dashboard/analytics${qs}`, { token: accessToken })
        .then(setAnalytics)
        .catch(() => {});
    } else if (tab === 'audit') {
      apiRequest<{ logs: any[] }>('/api/dashboard/audit-logs', { token: accessToken })
        .then((r) => setAuditLogs(r.logs))
        .catch(() => {});
    } else if (tab === 'email') {
      apiRequest<{ logs: any[] }>('/api/dashboard/email-logs', { token: accessToken })
        .then((r) => setEmailLogs(r.logs))
        .catch(() => {});
    } else if (tab === 'billing') {
      apiRequest<any>('/api/dashboard/billing', { token: accessToken })
        .then(setBilling)
        .catch(() => {});
    } else if (tab === 'account') {
      apiRequest<{ sessions: any[] }>('/api/account/sessions', { token: accessToken })
        .then((r) => setSessions(r.sessions))
        .catch(() => {});
    }
  }, [tab, selectedProjectId, accessToken]);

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
        body: { name: newProjName, environment: newProjEnv },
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
        },
      });
      await loadOverviewAndProjects();
      flash('ok', 'Project settings saved.');
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Failed to update project.');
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

  const runPlaygroundStep = async (step: 'register' | 'verify' | 'login' | 'me' | 'logout') => {
    if (!pgApiKey.trim()) {
      return setPgLog('Provide a project secret key (sa_live_...) first.');
    }
    try {
      let data: any;
      if (step === 'register') {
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
                <button
                  type="submit"
                  className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 cursor-pointer"
                >
                  Create Project
                </button>
              </form>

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
                            await apiRequest(`/api/dashboard/projects/${selectedProject.id}`, {
                              method: 'DELETE',
                              token: accessToken,
                              body: { confirmation: selectedProject.name },
                            });
                            setConfirmState(null);
                            setSelectedProjectId('');
                            await loadOverviewAndProjects();
                            flash('ok', 'Project deleted.');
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
                                      const res = await apiRequest<{ secretKey: string }>(
                                        `/api/dashboard/projects/${selectedProject.id}/keys/${k.id}/rotate`,
                                        { method: 'POST', token: accessToken }
                                      );
                                      setRevealedSecret(res.secretKey);
                                      await loadProjectScopedData();
                                      flash('ok', 'Key rotated and previous key revoked.');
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
                                          await apiRequest(
                                            `/api/dashboard/projects/${selectedProject.id}/keys/${k.id}`,
                                            { method: 'DELETE', token: accessToken }
                                          );
                                          setConfirmState(null);
                                          await loadProjectScopedData();
                                          flash('ok', 'API key revoked.');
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
                      <th className="p-4">Verified</th>
                      <th className="p-4">Status</th>
                      <th className="p-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {projectUsers.length === 0 && (
                      <tr>
                        <td colSpan={5} className="p-6 text-center text-slate-500">
                          No end-users registered in this project yet. Use SDK Playground to register one.
                        </td>
                      </tr>
                    )}
                    {projectUsers.map((u) => (
                      <tr key={u.id}>
                        <td className="p-4 font-mono text-xs">{u.email}</td>
                        <td className="p-4">{u.name}</td>
                        <td className="p-4 text-xs">{u.email_verified ? 'Verified' : 'Pending'}</td>
                        <td className="p-4 text-xs capitalize">{u.status}</td>
                        <td className="p-4 text-right space-x-3">
                          <button
                            type="button"
                            onClick={async () => {
                              await apiRequest(`/api/dashboard/projects/${selectedProjectId}/users/${u.id}`, {
                                method: 'PATCH',
                                token: accessToken,
                                body: { status: u.status === 'active' ? 'disabled' : 'active' },
                              });
                              await loadProjectScopedData();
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
                                  await apiRequest(`/api/dashboard/projects/${selectedProjectId}/users/${u.id}`, {
                                    method: 'DELETE',
                                    token: accessToken,
                                  });
                                  setConfirmState(null);
                                  await loadProjectScopedData();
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
                      const res = await apiRequest('/api/dashboard/storage/test-b2', {
                        method: 'POST',
                        token: accessToken,
                      });
                      setB2TestResult(res);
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
                                  await apiRequest(`/api/dashboard/projects/${selectedProjectId}/files/${f.id}`, {
                                    method: 'DELETE',
                                    token: accessToken,
                                  });
                                  setConfirmState(null);
                                  await loadProjectScopedData();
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
                          await apiRequest(`/api/dashboard/projects/${selectedProjectId}/webhooks/${w.id}/test`, {
                            method: 'POST',
                            token: accessToken,
                          });
                          await loadProjectScopedData();
                          flash('ok', 'Test webhook delivery recorded.');
                        }}
                        className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                      >
                        Send Test
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await apiRequest(`/api/dashboard/projects/${selectedProjectId}/webhooks/${w.id}`, {
                            method: 'DELETE',
                            token: accessToken,
                          });
                          await loadProjectScopedData();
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
              <div>
                <h2 className="font-display text-base font-bold">Live /v1 Authentication API Playground</h2>
                <p className="text-xs text-slate-500 mt-1">
                  Execute real /v1/auth/* calls against your project API key. Every request updates project users, sessions, and analytics.
                </p>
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
                    <h2 className="font-display text-base font-bold">Gmail Workspace Transactional Delivery</h2>
                    <p className="text-xs text-slate-500 mt-1">
                      Connect your Google account with permission to send branded Sandeep Auth emails and view live Gmail messages.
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
                        label="Connect Gmail via Google"
                        onClick={async () => {
                          try {
                            const res = await signInWithGoogleWorkspace();
                            onSetGmailToken(res.accessToken);
                            flash('ok', 'Gmail connected for this session.');
                          } catch (err) {
                            flash('err', err instanceof Error ? err.message : 'Google connection cancelled.');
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

          {/* BILLING TAB */}
          {tab === 'billing' && billing && (
            <div className="space-y-6">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <div className="text-xs text-slate-500">Current Subscription</div>
                  <div className="font-display text-xl font-bold mt-0.5">
                    {billing.current?.plan_name || 'Free'} Plan · {billing.current?.status}
                  </div>
                </div>
                <div className="text-xs text-slate-500">
                  Payment provider: {billing.stripeConfigured ? 'Stripe Live Checkout' : 'Stripe Secret Not Configured (Free Tier Active)'}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                {billing.plans.map((p) => {
                  const isCurrent = billing.current?.plan_code === p.code;
                  return (
                    <div key={p.code} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col justify-between space-y-4">
                      <div>
                        <div className="font-display text-lg font-bold">{p.name}</div>
                        <div className="text-2xl font-bold tabular-nums mt-1">${(p.price_monthly_cents / 100).toFixed(0)}/mo</div>
                        <div className="text-xs text-slate-500 mt-2 space-y-1 tabular-nums">
                          <div>{p.project_limit} Projects</div>
                          <div>{p.api_request_limit.toLocaleString()} Requests/mo</div>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={isCurrent}
                        onClick={async () => {
                          try {
                            const res = await apiRequest<{ checkoutUrl?: string; updated?: boolean }>(
                              '/api/dashboard/billing/change-plan',
                              {
                                method: 'POST',
                                token: accessToken,
                                body: { planCode: p.code },
                              }
                            );
                            if (res.checkoutUrl) {
                              window.location.assign(res.checkoutUrl);
                            } else {
                              const b = await apiRequest<any>('/api/dashboard/billing', { token: accessToken });
                              setBilling(b);
                              flash('ok', `Switched to ${p.name} plan.`);
                            }
                          } catch (err) {
                            flash('err', err instanceof Error ? err.message : 'Unable to switch plan.');
                          }
                        }}
                        className={`w-full rounded-lg px-3 py-2 text-xs font-semibold cursor-pointer ${
                          isCurrent
                            ? 'bg-slate-100 dark:bg-slate-800 text-slate-500 cursor-default'
                            : 'bg-blue-600 text-white hover:bg-blue-700'
                        }`}
                      >
                        {isCurrent ? 'Current Plan' : p.price_monthly_cents === 0 ? 'Switch to Free' : 'Upgrade Plan'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ACCOUNT & SECURITY TAB */}
          {tab === 'account' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    await apiRequest('/api/account/me', {
                      method: 'PATCH',
                      token: accessToken,
                      body: { name: profileName },
                    });
                    await onAccountUpdated();
                    flash('ok', 'Profile updated.');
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
                        const res = await apiRequest<{ emailDelivery?: { delivered: boolean; error?: string } }>(
                          '/api/account/change-email',
                          {
                            method: 'POST',
                            token: accessToken,
                            body: { newEmail, gmailAccessToken: gmailAccessToken || undefined },
                          }
                        );
                        if (res.emailDelivery?.delivered) {
                          flash('ok', 'Verification email sent to your new address.');
                        } else {
                          flash('err', res.emailDelivery?.error || 'Connect Gmail Workspace or set RESEND_API_KEY to send email change confirmations.');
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
                        await apiRequest('/api/account/confirm-email-change', {
                          method: 'POST',
                          token: accessToken,
                          body: { token: emailChangeToken },
                        });
                        await onAccountUpdated();
                        flash('ok', 'Email address updated.');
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
                            await apiRequest(`/api/account/sessions/${s.id}`, {
                              method: 'DELETE',
                              token: accessToken,
                            });
                            const r = await apiRequest<{ sessions: any[] }>('/api/account/sessions', { token: accessToken });
                            setSessions(r.sessions);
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
                        await apiRequest('/api/account/me', {
                          method: 'DELETE',
                          token: accessToken,
                          body: { confirmation: 'DELETE MY ACCOUNT' },
                        });
                        setConfirmState(null);
                        await onLogout();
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
