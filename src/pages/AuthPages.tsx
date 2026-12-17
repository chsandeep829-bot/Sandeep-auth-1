import React, { useState } from 'react';
import { apiRequest } from '../lib/api';
import { formatGoogleAuthError, signInWithGoogle } from '../lib/firebaseGmail';
import { GoogleSignInButton } from '../components/GoogleSignInButton';
import type { AccountInfo, AppRoute } from '../types';

interface AuthPageProps {
  navigate: (route: AppRoute) => void;
  onAuthenticated: (params: {
    account: AccountInfo;
    accessToken: string;
    refreshToken: string;
    gmailAccessToken?: string | null;
    rememberMe?: boolean;
  }) => void;
}

export const LoginPage: React.FC<AuthPageProps> = ({ navigate, onAuthenticated }) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<{
        account: AccountInfo;
        accessToken: string;
        refreshToken: string;
      }>('/api/account/login', {
        method: 'POST',
        body: { email, password, rememberMe },
      });
      onAuthenticated({
        account: res.account,
        accessToken: res.accessToken,
        refreshToken: res.refreshToken,
        rememberMe,
      });
      const curPath = window.location.pathname.replace(/\/+$/, '') || '/';
      if (curPath !== '/billing' && curPath !== '/dashboard') {
        navigate('/dashboard');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setBusy(true);
    setError(null);
    try {
      const {
        accessToken: googleAccessToken,
        idToken: googleIdToken,
        firebaseIdToken,
      } = await signInWithGoogle();
      const res = await apiRequest<{
        account: AccountInfo;
        accessToken: string;
        refreshToken: string;
      }>('/api/account/google-auth', {
        method: 'POST',
        body: {
          accessToken: googleAccessToken,
          idToken: googleIdToken,
          firebaseIdToken,
          rememberMe,
        },
      });
      onAuthenticated({
        account: res.account,
        accessToken: res.accessToken,
        refreshToken: res.refreshToken,
        rememberMe,
      });
      const curPath = window.location.pathname.replace(/\/+$/, '') || '/';
      if (curPath !== '/billing' && curPath !== '/dashboard') {
        navigate('/dashboard');
      }
    } catch (err) {
      setError(formatGoogleAuthError(err, 'login'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mx-auto max-w-md px-4 py-16">
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 space-y-6">
        <div className="space-y-1.5">
          <div className="text-xs font-medium text-blue-600 dark:text-blue-400">Sandeep Auth Console</div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Sign in to your account</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Access your projects, API keys, and Gmail transactional email tools.
          </p>
        </div>

        <GoogleSignInButton onClick={handleGoogleSignIn} disabled={busy} label="Sign in with Google" />

        <div className="relative flex items-center py-1">
          <div className="flex-grow border-t border-slate-200 dark:border-slate-800" />
          <span className="mx-3 text-xs text-slate-400">or sign in with email</span>
          <div className="flex-grow border-t border-slate-200 dark:border-slate-800" />
        </div>

        <form onSubmit={handlePasswordLogin} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Email address</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="developer@company.com"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-medium text-slate-600 dark:text-slate-300">Password</label>
              <button
                type="button"
                onClick={() => navigate('/forgot-password')}
                className="text-xs text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
              >
                Forgot password?
              </button>
            </div>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
            />
            <span>Keep me signed in on this device</span>
          </label>

          {error && <div className="rounded-lg bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-400">{error}</div>}

          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
          >
            {busy ? 'Signing in...' : 'Sign In'}
          </button>
        </form>

        <div className="text-center text-xs text-slate-500 dark:text-slate-400">
          Need a developer account?{' '}
          <button type="button" onClick={() => navigate('/register')} className="font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer">
            Create account
          </button>
        </div>
      </div>
    </section>
  );
};

export const RegisterPage: React.FC<AuthPageProps> = ({ navigate, onAuthenticated }) => {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [registeredDelivery, setRegisteredDelivery] = useState<{ delivered: boolean; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<{
        account: AccountInfo;
        accessToken: string;
        refreshToken: string;
        emailDelivery?: { delivered: boolean; error?: string };
      }>('/api/account/register', {
        method: 'POST',
        body: { name, email, password, rememberMe },
      });
      onAuthenticated({
        account: res.account,
        accessToken: res.accessToken,
        refreshToken: res.refreshToken,
        rememberMe,
      });
      if (res.emailDelivery && !res.emailDelivery.delivered) {
        setRegisteredDelivery(res.emailDelivery);
      } else {
        navigate('/dashboard');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleSignUp = async () => {
    setBusy(true);
    setError(null);
    try {
      const {
        accessToken: googleAccessToken,
        idToken: googleIdToken,
        firebaseIdToken,
      } = await signInWithGoogle();
      const res = await apiRequest<{
        account: AccountInfo;
        accessToken: string;
        refreshToken: string;
      }>('/api/account/google-auth', {
        method: 'POST',
        body: {
          accessToken: googleAccessToken,
          idToken: googleIdToken,
          firebaseIdToken,
          rememberMe,
        },
      });
      onAuthenticated({
        account: res.account,
        accessToken: res.accessToken,
        refreshToken: res.refreshToken,
        rememberMe,
      });
      navigate('/dashboard');
    } catch (err) {
      setError(formatGoogleAuthError(err, 'login'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mx-auto max-w-md px-4 py-16">
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 space-y-6">
        <div className="space-y-1.5">
          <div className="text-xs font-medium text-blue-600 dark:text-blue-400">Get Started Free</div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Create your developer account</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Start building with Sandeep Auth by Sandeep Developments.
          </p>
        </div>

        {registeredDelivery ? (
          <div className="space-y-4 rounded-lg border border-blue-500/30 bg-blue-500/10 p-4 text-sm">
            <div className="font-semibold text-slate-900 dark:text-white">Account created — email delivery setup required</div>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Your developer account is active. Open your console to connect Gmail Workspace, then resend verification.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => navigate('/dashboard')}
                className="rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700 cursor-pointer"
              >
                Open Console
              </button>
              <button
                type="button"
                onClick={() => navigate('/verify-email')}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-semibold cursor-pointer"
              >
                Enter Verification Token
              </button>
            </div>
          </div>
        ) : (
          <>
            <GoogleSignInButton onClick={handleGoogleSignUp} disabled={busy} label="Continue with Google" />

            <div className="relative flex items-center py-1">
              <div className="flex-grow border-t border-slate-200 dark:border-slate-800" />
              <span className="mx-3 text-xs text-slate-400">or register with email</span>
              <div className="flex-grow border-t border-slate-200 dark:border-slate-800" />
            </div>

            <form onSubmit={handleRegister} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Full name</label>
                <input
                  required
                  minLength={2}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Email address</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Password (min 8 chars)</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                />
                <span>Keep me signed in on this device</span>
              </label>
              {error && <div className="rounded-lg bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-400">{error}</div>}
              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
              >
                {busy ? 'Creating account...' : 'Create Account'}
              </button>
            </form>
          </>
        )}

        <div className="text-center text-xs text-slate-500 dark:text-slate-400">
          Already registered?{' '}
          <button type="button" onClick={() => navigate('/login')} className="font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer">
            Sign in
          </button>
        </div>
      </div>
    </section>
  );
};

export const ForgotPasswordPage: React.FC<{ navigate: (r: AppRoute) => void }> = ({ navigate }) => {
  const [email, setEmail] = useState('');
  const [token, setToken] = useState(() => new URLSearchParams(window.location.search).get('token') || '');
  const [newPassword, setNewPassword] = useState('');
  const [step, setStep] = useState<'request' | 'reset'>(token ? 'reset' : 'request');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const requestReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ message: string }>('/api/account/forgot-password', {
        method: 'POST',
        body: { email },
      });
      setMsg(res.message);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Request failed.');
    }
  };

  const completeReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ message: string }>('/api/account/reset-password', {
        method: 'POST',
        body: { token, newPassword },
      });
      setMsg(res.message);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Reset failed.');
    }
  };

  return (
    <section className="mx-auto max-w-md px-4 py-16">
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 space-y-5">
        <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Reset your password</h1>

        <div className="flex gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
          <button
            type="button"
            onClick={() => setStep('request')}
            className={`text-xs font-semibold px-3 py-1.5 rounded-lg cursor-pointer ${step === 'request' ? 'bg-blue-600 text-white' : 'text-slate-600 dark:text-slate-300'}`}
          >
            1. Request Reset
          </button>
          <button
            type="button"
            onClick={() => setStep('reset')}
            className={`text-xs font-semibold px-3 py-1.5 rounded-lg cursor-pointer ${step === 'reset' ? 'bg-blue-600 text-white' : 'text-slate-600 dark:text-slate-300'}`}
          >
            2. Enter Token
          </button>
        </div>

        {step === 'request' ? (
          <form onSubmit={requestReset} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Account email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <button type="submit" className="w-full rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 cursor-pointer">
              Send Reset Instructions
            </button>
          </form>
        ) : (
          <form onSubmit={completeReset} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Reset Token</label>
              <input
                required
                value={token}
                onChange={(e) => setToken(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">New Password</label>
              <input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <button type="submit" className="w-full rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 cursor-pointer">
              Update Password
            </button>
          </form>
        )}

        {msg && <div className="rounded-lg bg-emerald-500/10 p-3 text-xs text-emerald-700 dark:text-emerald-300">{msg}</div>}
        {err && <div className="rounded-lg bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-400">{err}</div>}

        <button type="button" onClick={() => navigate('/login')} className="text-xs text-blue-600 dark:text-blue-400 hover:underline cursor-pointer">
          Back to Login
        </button>
      </div>
    </section>
  );
};

export const VerifyEmailPage: React.FC<{ navigate: (r: AppRoute) => void; onVerified: () => void }> = ({
  navigate,
  onVerified,
}) => {
  const [token, setToken] = useState(() => new URLSearchParams(window.location.search).get('token') || '');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ message: string }>('/api/account/verify-email', {
        method: 'POST',
        body: { token },
      });
      setMsg(res.message);
      onVerified();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Verification failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mx-auto max-w-md px-4 py-16">
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 space-y-5">
        <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Verify your email</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Paste the single-use verification token sent to your email address.
        </p>

        <form onSubmit={handleVerify} className="space-y-4">
          <input
            required
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="Verification token"
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
          />
          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
          >
            {busy ? 'Verifying...' : 'Confirm Verification'}
          </button>
        </form>

        {msg && <div className="rounded-lg bg-emerald-500/10 p-3 text-xs text-emerald-700 dark:text-emerald-300">{msg}</div>}
        {err && <div className="rounded-lg bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-400">{err}</div>}

        <button type="button" onClick={() => navigate('/dashboard')} className="text-xs text-blue-600 dark:text-blue-400 hover:underline cursor-pointer">
          Go to Developer Console
        </button>
      </div>
    </section>
  );
};
