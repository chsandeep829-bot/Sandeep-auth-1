import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from './lib/api';
import { initGoogleWorkspaceAuth, signOutGoogleWorkspace } from './lib/firebaseGmail';
import { PublicLayout } from './components/PublicLayout';
import {
  AboutPage,
  ContactPage,
  FeaturesPage,
  HomePage,
  NotFoundPage,
  PricingPage,
  PrivacyPolicyPage,
  SecurityPage,
  StatusPage,
  TermsPage,
} from './pages/PublicPages';
import { ApiReferencePage, DocumentationPage } from './pages/DocsAndApiPages';
import { ForgotPasswordPage, LoginPage, RegisterPage, VerifyEmailPage } from './pages/AuthPages';
import { DeveloperDashboard } from './pages/DeveloperDashboard';
import { AdminDashboard } from './pages/AdminDashboard';
import type { AccountInfo, AppRoute } from './types';

const ROUTE_SEO: Record<string, { title: string; description: string; noindex?: boolean }> = {
  '/': {
    title: 'Sandeep Auth — Production Authentication Platform by Sandeep Developments',
    description:
      'Add user authentication, scoped API keys, session management, signed webhooks, and private file storage via one REST API and TypeScript SDK.',
  },
  '/features': {
    title: 'Features — Sandeep Auth',
    description: 'Scoped API keys, rotating refresh sessions, signed webhooks, and Backblaze B2 private file vault.',
  },
  '/pricing': {
    title: 'Pricing — Sandeep Auth',
    description: 'Transparent plans from Free to Business for teams scaling authentication and API requests.',
  },
  '/docs': {
    title: 'Documentation — Sandeep Auth',
    description: 'Integration guides, architecture details, and security best practices for Sandeep Auth.',
  },
  '/api-reference': {
    title: 'API Reference (/v1) — Sandeep Auth',
    description: 'Versioned /v1 REST endpoint specifications for user registration, login, refresh, and analytics.',
  },
  '/security': {
    title: 'Security Architecture — Sandeep Auth',
    description: 'scrypt password hashing, SHA-256 API keys, SSRF webhook filtering, and tenant isolation.',
  },
  '/about': {
    title: 'About Sandeep Auth — Sandeep Developments',
    description: 'Learn about Sandeep Auth, built and operated by Sandeep Developments at https://auth.s-d.us.ci.',
  },
  '/contact': {
    title: 'Contact — Sandeep Auth',
    description: 'Contact Sandeep Developments for enterprise onboarding, compliance, or support.',
  },
  '/privacy': {
    title: 'Privacy Policy — Sandeep Auth',
    description: 'Data collection, retention, security safeguards, and deletion rights on Sandeep Auth.',
  },
  '/terms': {
    title: 'Terms and Conditions — Sandeep Auth',
    description: 'Service terms, API key responsibilities, billing policies, and acceptable use for Sandeep Auth.',
  },
  '/status': {
    title: 'System Status — Sandeep Auth',
    description: 'Live infrastructure telemetry and operational health for Sandeep Auth.',
  },
  '/login': { title: 'Sign In — Sandeep Auth', description: 'Sign in to the Sandeep Auth Developer Console.', noindex: true },
  '/register': { title: 'Create Account — Sandeep Auth', description: 'Register a Sandeep Auth developer account.', noindex: true },
  '/forgot-password': { title: 'Reset Password — Sandeep Auth', description: 'Reset your Sandeep Auth password.', noindex: true },
  '/verify-email': { title: 'Verify Email — Sandeep Auth', description: 'Confirm your Sandeep Auth email address.', noindex: true },
  '/dashboard': { title: 'Developer Console — Sandeep Auth', description: 'Manage projects, API keys, and users.', noindex: true },
  '/billing': { title: 'Billing & Subscriptions — Sandeep Auth', description: 'Manage subscriptions and verified UPI payments.', noindex: true },
  '/admin': { title: 'Platform Admin — Sandeep Auth', description: 'Sandeep Auth platform administration.', noindex: true },
};

function normalizePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith('/')) return pathname.slice(0, -1);
  return pathname || '/';
}

const REFRESH_STORAGE_KEY = 'sa_saved_refresh';

function readSavedRefreshToken(): string | null {
  try {
    return window.localStorage.getItem(REFRESH_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeSavedRefreshToken(token: string) {
  try {
    window.localStorage.setItem(REFRESH_STORAGE_KEY, token);
  } catch {
    // Ignore storage quota / restricted iframe errors; HttpOnly cookie remains active
  }
}

function clearSavedRefreshToken() {
  try {
    window.localStorage.removeItem(REFRESH_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export default function App() {
  const [route, setRoute] = useState<string>(() => normalizePath(window.location.pathname));
  const [theme, setTheme] = useState<'light' | 'dark'>('dark');

  // Access JWT and Gmail OAuth token stay strictly in React memory; rotating refresh token restores sessions across reloads
  const [account, setAccount] = useState<AccountInfo | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [gmailAccessToken, setGmailAccessToken] = useState<string | null>(null);
  const [restoringSession, setRestoringSession] = useState<boolean>(true);
  const authCompletedManuallyRef = useRef<boolean>(false);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  useEffect(() => {
    const seo = ROUTE_SEO[route] || {
      title: 'Page Not Found — Sandeep Auth',
      description: 'The requested page does not exist on Sandeep Auth.',
      noindex: true,
    };
    document.title = seo.title;

    let descTag = document.querySelector('meta[name="description"]');
    if (!descTag) {
      descTag = document.createElement('meta');
      descTag.setAttribute('name', 'description');
      document.head.appendChild(descTag);
    }
    descTag.setAttribute('content', seo.description);

    let robotsTag = document.querySelector('meta[name="robots"]');
    if (!robotsTag) {
      robotsTag = document.createElement('meta');
      robotsTag.setAttribute('name', 'robots');
      document.head.appendChild(robotsTag);
    }
    robotsTag.setAttribute('content', seo.noindex ? 'noindex, nofollow' : 'index, follow');

    let canonicalTag = document.querySelector('link[rel="canonical"]');
    if (!canonicalTag) {
      canonicalTag = document.createElement('link');
      canonicalTag.setAttribute('rel', 'canonical');
      document.head.appendChild(canonicalTag);
    }
    canonicalTag.setAttribute('href', `https://auth.s-d.us.ci${route === '/' ? '/' : route}`);
  }, [route]);

  useEffect(() => {
    const onPopState = () => setRoute(normalizePath(window.location.pathname));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    return initGoogleWorkspaceAuth((_user, token) => {
      setGmailAccessToken(token);
    });
  }, []);

  const navigate = useCallback((nextRoute: AppRoute) => {
    window.history.pushState({}, '', nextRoute);
    setRoute(nextRoute);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  // Restore saved session silently on initial app boot (HttpOnly cookie or saved rotating refresh token)
  useEffect(() => {
    let cancelled = false;
    const savedRefresh = readSavedRefreshToken();
    apiRequest<{
      account: AccountInfo;
      accessToken: string;
      refreshToken: string;
    }>('/api/account/refresh', {
      method: 'POST',
      body: savedRefresh ? { refreshToken: savedRefresh } : {},
    })
      .then((res) => {
        if (cancelled || authCompletedManuallyRef.current) return;
        setAccount(res.account);
        setAccessToken(res.accessToken);
        if (res.refreshToken) {
          writeSavedRefreshToken(res.refreshToken);
        }
        const currentPath = normalizePath(window.location.pathname);
        if (currentPath === '/login' || currentPath === '/register') {
          window.history.replaceState({}, '', '/dashboard');
          setRoute('/dashboard');
        }
      })
      .catch(() => {
        if (cancelled || authCompletedManuallyRef.current) return;
        clearSavedRefreshToken();
      })
      .finally(() => {
        if (!cancelled) setRestoringSession(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Silently rotate tokens every 45 minutes while active so session doesn't prompt again
  useEffect(() => {
    if (!accessToken) return;
    const intervalId = window.setInterval(() => {
      const savedRefresh = readSavedRefreshToken();
      apiRequest<{
        account: AccountInfo;
        accessToken: string;
        refreshToken: string;
      }>('/api/account/refresh', {
        method: 'POST',
        body: savedRefresh ? { refreshToken: savedRefresh } : {},
      })
        .then((res) => {
          setAccount(res.account);
          setAccessToken(res.accessToken);
          if (res.refreshToken) writeSavedRefreshToken(res.refreshToken);
        })
        .catch(() => {});
    }, 45 * 60 * 1000);
    return () => window.clearInterval(intervalId);
  }, [accessToken]);

  // Never ask already-signed-in users to log in again if they hit /login or /register
  useEffect(() => {
    if (account && accessToken && (route === '/login' || route === '/register')) {
      navigate('/dashboard');
    }
  }, [account, accessToken, route, navigate]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const refreshProfile = useCallback(async () => {
    if (!accessToken) return;
    try {
      const res = await apiRequest<{ account: AccountInfo }>('/api/account/me', { token: accessToken });
      setAccount(res.account);
    } catch {
      const savedRefresh = readSavedRefreshToken();
      try {
        const refreshed = await apiRequest<{ account: AccountInfo; accessToken: string; refreshToken: string }>(
          '/api/account/refresh',
          { method: 'POST', body: savedRefresh ? { refreshToken: savedRefresh } : {} }
        );
        setAccount(refreshed.account);
        setAccessToken(refreshed.accessToken);
        if (refreshed.refreshToken) writeSavedRefreshToken(refreshed.refreshToken);
      } catch {
        clearSavedRefreshToken();
        setAccount(null);
        setAccessToken(null);
      }
    }
  }, [accessToken]);

  const handleLogout = useCallback(async () => {
    clearSavedRefreshToken();
    if (accessToken) {
      await apiRequest('/api/account/logout', { method: 'POST', token: accessToken }).catch(() => {});
    }
    await signOutGoogleWorkspace().catch(() => {});
    setAccount(null);
    setAccessToken(null);
    setGmailAccessToken(null);
    navigate('/');
  }, [accessToken, navigate]);

  const handleAuthenticated = useCallback(
    (params: {
      account: AccountInfo;
      accessToken: string;
      refreshToken: string;
      gmailAccessToken?: string | null;
      rememberMe?: boolean;
    }) => {
      authCompletedManuallyRef.current = true;
      setRestoringSession(false);
      setAccount(params.account);
      setAccessToken(params.accessToken);
      if (params.rememberMe === false) {
        clearSavedRefreshToken();
      } else if (params.refreshToken) {
        writeSavedRefreshToken(params.refreshToken);
      }
      if (params.gmailAccessToken) {
        setGmailAccessToken(params.gmailAccessToken);
      }
      const curPath = normalizePath(window.location.pathname);
      if (curPath === '/login' || curPath === '/register' || curPath === '/forgot-password') {
        const nextUrl = window.location.search.includes('tab=billing')
          ? '/dashboard?tab=billing'
          : '/dashboard';
        window.history.pushState({}, '', nextUrl);
        setRoute('/dashboard');
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    },
    []
  );

  // Authenticated Developer Console (supports both /dashboard and /billing direct return URL)
  if (route === '/dashboard' || route === '/billing') {
    if (restoringSession) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 text-sm">
          Restoring your Sandeep Auth session...
        </div>
      );
    }
    if (!account || !accessToken) {
      return (
        <PublicLayout currentRoute="/login" navigate={navigate} account={null} theme={theme} toggleTheme={toggleTheme}>
          <LoginPage navigate={navigate} onAuthenticated={handleAuthenticated} />
        </PublicLayout>
      );
    }
    return (
      <DeveloperDashboard
        account={account}
        accessToken={accessToken}
        gmailAccessToken={gmailAccessToken}
        onSetGmailToken={setGmailAccessToken}
        onAccountUpdated={refreshProfile}
        onLogout={handleLogout}
        navigate={navigate}
        theme={theme}
        toggleTheme={toggleTheme}
        initialTab={route === '/billing' ? 'billing' : undefined}
      />
    );
  }

  // Authenticated Admin Console (server enforces ChSandeep829@gmail.com allowlist)
  if (route === '/admin') {
    if (restoringSession) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 text-sm">
          Restoring your Sandeep Auth session...
        </div>
      );
    }
    if (!account || !accessToken) {
      return (
        <PublicLayout currentRoute="/login" navigate={navigate} account={null} theme={theme} toggleTheme={toggleTheme}>
          <LoginPage navigate={navigate} onAuthenticated={handleAuthenticated} />
        </PublicLayout>
      );
    }
    return <AdminDashboard account={account} accessToken={accessToken} navigate={navigate} />;
  }

  // Public Pages
  let pageNode;
  switch (route) {
    case '/':
      pageNode = <HomePage navigate={navigate} account={account} />;
      break;
    case '/features':
      pageNode = <FeaturesPage navigate={navigate} account={account} />;
      break;
    case '/pricing':
      pageNode = <PricingPage navigate={navigate} account={account} />;
      break;
    case '/docs':
      pageNode = <DocumentationPage />;
      break;
    case '/api-reference':
      pageNode = <ApiReferencePage />;
      break;
    case '/security':
      pageNode = <SecurityPage navigate={navigate} account={account} />;
      break;
    case '/about':
      pageNode = <AboutPage navigate={navigate} account={account} />;
      break;
    case '/contact':
      pageNode = <ContactPage />;
      break;
    case '/privacy':
      pageNode = <PrivacyPolicyPage />;
      break;
    case '/terms':
      pageNode = <TermsPage />;
      break;
    case '/status':
      pageNode = <StatusPage />;
      break;
    case '/login':
      pageNode = <LoginPage navigate={navigate} onAuthenticated={handleAuthenticated} />;
      break;
    case '/register':
      pageNode = <RegisterPage navigate={navigate} onAuthenticated={handleAuthenticated} />;
      break;
    case '/forgot-password':
      pageNode = <ForgotPasswordPage navigate={navigate} />;
      break;
    case '/verify-email':
      pageNode = <VerifyEmailPage navigate={navigate} onVerified={refreshProfile} />;
      break;
    default:
      pageNode = <NotFoundPage navigate={navigate} account={account} />;
      break;
  }

  return (
    <PublicLayout
      currentRoute={route}
      navigate={navigate}
      account={account}
      theme={theme}
      toggleTheme={toggleTheme}
    >
      {pageNode}
    </PublicLayout>
  );
}
