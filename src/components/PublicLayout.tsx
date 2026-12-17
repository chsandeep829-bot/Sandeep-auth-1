import React, { useState } from 'react';
import { Menu, Moon, Sun, X } from 'lucide-react';
import type { AccountInfo, AppRoute } from '../types';

interface PublicLayoutProps {
  currentRoute: string;
  navigate: (route: AppRoute) => void;
  account: AccountInfo | null;
  theme: 'light' | 'dark';
  toggleTheme: () => void;
  children: React.ReactNode;
}

export const PublicLayout: React.FC<PublicLayoutProps> = ({
  currentRoute,
  navigate,
  account,
  theme,
  toggleTheme,
  children,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const go = (route: AppRoute) => {
    setMobileMenuOpen(false);
    navigate(route);
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-40 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-950/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-8 px-4 sm:px-6 h-16">
          {/* Zone 1: Single-element Brand Wordmark */}
          <button
            type="button"
            onClick={() => go('/')}
            className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            Sandeep Auth
          </button>

          {/* Zone 2: 5 concise single-line navigation links */}
          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600 dark:text-slate-300">
            {(
              [
                ['/features', 'Features'],
                ['/pricing', 'Pricing'],
                ['/docs', 'Docs'],
                ['/api-reference', 'API'],
                ['/status', 'Status'],
              ] as Array<[AppRoute, string]>
            ).map(([route, label]) => (
              <button
                key={route}
                type="button"
                onClick={() => go(route)}
                className={`whitespace-nowrap shrink-0 py-1 transition-colors hover:text-slate-950 dark:hover:text-white cursor-pointer ${
                  currentRoute === route
                    ? 'text-blue-600 dark:text-blue-400 underline underline-offset-8 decoration-2'
                    : ''
                }`}
              >
                {label}
              </button>
            ))}
          </nav>

          {/* Zone 3: 1 primary action */}
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => go(account ? '/dashboard' : '/register')}
              className="hidden sm:inline-flex items-center justify-center rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {account ? 'Console' : 'Get Started'}
            </button>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="md:hidden inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-800 p-2 text-slate-700 dark:text-slate-300"
              aria-label="Toggle navigation menu"
            >
              {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </div>

        {mobileMenuOpen && (
          <div className="md:hidden border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 px-4 py-4 space-y-2">
            {(
              [
                ['/', 'Home'],
                ['/features', 'Features'],
                ['/pricing', 'Pricing'],
                ['/docs', 'Documentation'],
                ['/api-reference', 'API Reference'],
                ['/security', 'Security'],
                ['/about', 'About'],
                ['/contact', 'Contact'],
                ['/status', 'Status'],
                [account ? '/dashboard' : '/login', account ? 'Developer Console' : 'Login'],
                [account ? '/dashboard' : '/register', account ? 'Open Console' : 'Get Started'],
              ] as Array<[AppRoute, string]>
            ).map(([route, label]) => (
              <button
                key={label}
                type="button"
                onClick={() => go(route)}
                className="block w-full text-left rounded-lg px-3 py-2.5 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-900"
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </header>

      <main className="flex-1">{children}</main>

      {/* Quiet Structured Footer */}
      <footer className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 py-12">
          <div className="grid grid-cols-2 md:grid-cols-5 gap-8">
            <div className="col-span-2 md:col-span-2 space-y-3">
              <div className="font-display text-lg font-bold text-slate-900 dark:text-white">
                Sandeep Auth
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-400 max-w-sm leading-relaxed">
                Authentication-as-a-Service and developer identity infrastructure engineered by Sandeep Developments.
              </p>
              <div className="text-xs text-slate-500 dark:text-slate-400 space-y-1">
                <div>Official domain: https://auth.s-d.us.ci</div>
                <div>Owner: Sandeep Developments</div>
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-200">Platform</div>
              <div className="flex flex-col items-start gap-2 text-sm text-slate-600 dark:text-slate-400">
                <button type="button" onClick={() => go('/features')} className="hover:text-slate-900 dark:hover:text-white">Features</button>
                <button type="button" onClick={() => go('/pricing')} className="hover:text-slate-900 dark:hover:text-white">Pricing</button>
                <button type="button" onClick={() => go('/security')} className="hover:text-slate-900 dark:hover:text-white">Security</button>
                <button type="button" onClick={() => go('/status')} className="hover:text-slate-900 dark:hover:text-white">Status Page</button>
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-200">Developers</div>
              <div className="flex flex-col items-start gap-2 text-sm text-slate-600 dark:text-slate-400">
                <button type="button" onClick={() => go('/docs')} className="hover:text-slate-900 dark:hover:text-white">Documentation</button>
                <button type="button" onClick={() => go('/api-reference')} className="hover:text-slate-900 dark:hover:text-white">API Reference</button>
                <button type="button" onClick={() => go('/login')} className="hover:text-slate-900 dark:hover:text-white">Login</button>
                <button type="button" onClick={() => go('/register')} className="hover:text-slate-900 dark:hover:text-white">Create Account</button>
                <button type="button" onClick={() => go('/forgot-password')} className="hover:text-slate-900 dark:hover:text-white">Forgot Password</button>
                <button type="button" onClick={() => go('/verify-email')} className="hover:text-slate-900 dark:hover:text-white">Verify Email</button>
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-200">Company & Legal</div>
              <div className="flex flex-col items-start gap-2 text-sm text-slate-600 dark:text-slate-400">
                <button type="button" onClick={() => go('/about')} className="hover:text-slate-900 dark:hover:text-white">About Sandeep Auth</button>
                <button type="button" onClick={() => go('/contact')} className="hover:text-slate-900 dark:hover:text-white">Contact</button>
                <button type="button" onClick={() => go('/privacy')} className="hover:text-slate-900 dark:hover:text-white">Privacy Policy</button>
                <button type="button" onClick={() => go('/terms')} className="hover:text-slate-900 dark:hover:text-white">Terms & Conditions</button>
              </div>
            </div>
          </div>

          <div className="mt-10 pt-6 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-slate-500 dark:text-slate-400">
            <div>© 2026 Sandeep Developments. All rights reserved for Sandeep Auth.</div>
            <button
              type="button"
              onClick={toggleTheme}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              <span>{theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}</span>
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
};
