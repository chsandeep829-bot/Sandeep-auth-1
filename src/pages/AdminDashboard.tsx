import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, ShieldAlert } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { AccountInfo, AppRoute } from '../types';

interface AdminDashboardProps {
  account: AccountInfo;
  accessToken: string;
  navigate: (route: AppRoute) => void;
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({ account, accessToken, navigate }) => {
  const [stats, setStats] = useState<any>(null);
  const [users, setUsers] = useState<any[]>([]);
  const [projects, setProjects] = useState<any[]>([]);
  const [events, setEvents] = useState<any[]>([]);
  const [settings, setSettings] = useState<any[]>([]);
  const [upiOrders, setUpiOrders] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [regEnabled, setRegEnabled] = useState(true);
  const [rpm, setRpm] = useState(120);

  const loadAdmin = useCallback(async () => {
    setError(null);
    try {
      const [ov, us, pr, ev, st, bil] = await Promise.all([
        apiRequest<{ stats: any }>('/api/admin/overview', { token: accessToken }),
        apiRequest<{ users: any[] }>('/api/admin/users', { token: accessToken }),
        apiRequest<{ projects: any[] }>('/api/admin/projects', { token: accessToken }),
        apiRequest<{ events: any[] }>('/api/admin/audit-events', { token: accessToken }),
        apiRequest<{ settings: any[] }>('/api/admin/settings', { token: accessToken }),
        apiRequest<{ orders: any[] }>('/api/admin/billing/orders', { token: accessToken }),
      ]);
      setStats(ov.stats);
      setUsers(us.users);
      setProjects(pr.projects);
      setEvents(ev.events);
      setSettings(st.settings);
      setUpiOrders(bil.orders);

      const regRow = st.settings.find((s) => s.key === 'registration_enabled');
      if (regRow) setRegEnabled(Boolean(JSON.parse(regRow.value_json).enabled));
      const rpmRow = st.settings.find((s) => s.key === 'default_rate_limit_rpm');
      if (rpmRow) setRpm(Number(JSON.parse(rpmRow.value_json).requestsPerMinute || 120));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Admin verification failed.');
    }
  }, [accessToken]);

  useEffect(() => {
    loadAdmin();
  }, [loadAdmin]);

  if (error) {
    return (
      <section className="mx-auto max-w-2xl px-4 py-20 text-center space-y-4">
        <ShieldAlert className="h-10 w-10 text-red-500 mx-auto" />
        <h1 className="font-display text-2xl font-bold">Platform Admin Access Denied</h1>
        <p className="text-sm text-slate-500">{error}</p>
        <button
          type="button"
          onClick={() => navigate('/dashboard')}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white cursor-pointer"
        >
          Return to Console
        </button>
      </section>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <header className="h-16 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-6 flex items-center justify-between">
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => navigate('/dashboard')}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Back to Console</span>
          </button>
          <span className="font-display font-bold">Sandeep Auth — Platform Administration</span>
        </div>
        <div className="text-xs font-mono text-slate-500">{account.email}</div>
      </header>

      <main className="mx-auto max-w-7xl p-6 space-y-8">
        {actionNotice && (
          <div
            className={`rounded-lg border px-4 py-3 text-sm ${
              actionNotice.type === 'ok'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
            }`}
          >
            {actionNotice.text}
          </div>
        )}
        {stats && (
          <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
            {[
              { label: 'Accounts', val: stats.totalAccounts },
              { label: 'Active Projects', val: stats.activeProjects },
              { label: 'End Users', val: stats.totalEndUsers },
              { label: 'Auth Requests', val: stats.totalAuthRequests },
              { label: 'Emails Dispatched', val: stats.sentEmails },
            ].map((s) => (
              <div key={s.label} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                <div className="text-xs text-slate-500">{s.label}</div>
                <div className="mt-1 font-display text-2xl font-bold tabular-nums">{s.val}</div>
              </div>
            ))}
          </div>
        )}

        {/* Platform Settings */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <h2 className="font-display text-base font-bold">Platform Controls ({settings.length} settings)</h2>
          <div className="flex flex-wrap items-center gap-6">
            <label className="inline-flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={regEnabled}
                onChange={(e) => setRegEnabled(e.target.checked)}
              />
              <span>Allow Public Registration</span>
            </label>
            <div className="flex items-center gap-2 text-sm">
              <span>Rate Limit (RPM):</span>
              <input
                type="number"
                value={rpm}
                onChange={(e) => setRpm(Number(e.target.value))}
                className="w-24 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1 text-sm font-mono"
              />
            </div>
            <button
              type="button"
              onClick={async () => {
                setActionNotice(null);
                try {
                  await apiRequest('/api/admin/settings', {
                    method: 'PATCH',
                    token: accessToken,
                    body: { registrationEnabled: regEnabled, requestsPerMinute: rpm },
                  });
                  await loadAdmin();
                  setActionNotice({ type: 'ok', text: 'Platform settings updated.' });
                } catch (err) {
                  setActionNotice({ type: 'err', text: err instanceof Error ? err.message : 'Failed to save settings.' });
                }
              }}
              className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
            >
              Save Platform Settings
            </button>
          </div>
        </div>

        {/* Platform Users */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 font-display font-bold text-base">
            Platform Developer Accounts
          </div>
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
              <tr>
                <th className="p-4">Email</th>
                <th className="p-4">Role</th>
                <th className="p-4">Plan</th>
                <th className="p-4">Projects</th>
                <th className="p-4">Status</th>
                <th className="p-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
              {users.map((u) => (
                <tr key={u.id}>
                  <td className="p-4 font-mono">{u.email}</td>
                  <td className="p-4">{u.role}</td>
                  <td className="p-4 capitalize">{u.plan_code || 'free'}</td>
                  <td className="p-4 tabular-nums">{u.project_count}</td>
                  <td className="p-4 capitalize">{u.status}</td>
                  <td className="p-4 text-right">
                    <button
                      type="button"
                      onClick={async () => {
                        setActionNotice(null);
                        try {
                          await apiRequest(`/api/admin/users/${u.id}`, {
                            method: 'PATCH',
                            token: accessToken,
                            body: { status: u.status === 'active' ? 'suspended' : 'active' },
                          });
                          await loadAdmin();
                        } catch (err) {
                          setActionNotice({ type: 'err', text: err instanceof Error ? err.message : 'Failed to update account.' });
                        }
                      }}
                      className="font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      {u.status === 'active' ? 'Suspend' : 'Activate'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* All Platform Projects */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 font-display font-bold text-base">
            All Platform Projects
          </div>
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
              <tr>
                <th className="p-4">Project</th>
                <th className="p-4">Owner</th>
                <th className="p-4">Users</th>
                <th className="p-4">Requests</th>
                <th className="p-4">Status</th>
                <th className="p-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
              {projects.map((p) => (
                <tr key={p.id}>
                  <td className="p-4 font-semibold">{p.name}</td>
                  <td className="p-4 font-mono">{p.owner_email}</td>
                  <td className="p-4 tabular-nums">{p.user_count}</td>
                  <td className="p-4 tabular-nums">{p.request_count}</td>
                  <td className="p-4 capitalize">{p.status}</td>
                  <td className="p-4 text-right">
                    <button
                      type="button"
                      onClick={async () => {
                        setActionNotice(null);
                        try {
                          await apiRequest(`/api/admin/projects/${p.id}`, {
                            method: 'PATCH',
                            token: accessToken,
                            body: { status: p.status === 'active' ? 'paused' : 'active' },
                          });
                          await loadAdmin();
                        } catch (err) {
                          setActionNotice({ type: 'err', text: err instanceof Error ? err.message : 'Failed to update project.' });
                        }
                      }}
                      className="font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      {p.status === 'active' ? 'Pause' : 'Activate'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* UPI Gateway Settlement Review Queue */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <span className="font-display font-bold text-base">
              UPI Gateway Orders &amp; Settlement Verification
            </span>
            <span className="text-xs font-mono text-slate-500">
              Webhook URL: {typeof window !== 'undefined' ? `${window.location.origin}/api/webhooks/payments` : '/api/webhooks/payments'}
            </span>
          </div>
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
              <tr>
                <th className="p-4">Order Ref</th>
                <th className="p-4">Account</th>
                <th className="p-4">Plan</th>
                <th className="p-4">Amount</th>
                <th className="p-4">UTR / Txn ID</th>
                <th className="p-4">Status</th>
                <th className="p-4 text-right">Settlement Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
              {upiOrders.length === 0 && (
                <tr>
                  <td colSpan={7} className="p-6 text-center text-slate-500">
                    No UPI payment orders recorded yet.
                  </td>
                </tr>
              )}
              {upiOrders.map((ord) => (
                <tr key={ord.id}>
                  <td className="p-4 font-mono font-semibold">
                    <div>{ord.order_ref}</div>
                    {ord.gateway_order_ref && (
                      <div className="text-[10px] font-normal text-slate-500">{ord.gateway_order_ref}</div>
                    )}
                  </td>
                  <td className="p-4 font-mono">{ord.account_email}</td>
                  <td className="p-4 capitalize">
                    {ord.payment_type === 'custom_payment' ? (ord.description || 'Custom UPI Payment') : ord.plan_code}
                  </td>
                  <td className="p-4 font-mono tabular-nums">
                    ₹{(ord.amount_minor / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </td>
                  <td className="p-4 font-mono text-slate-600 dark:text-slate-300">{ord.transaction_id || '—'}</td>
                  <td className="p-4 font-mono">{ord.status}</td>
                  <td className="p-4 text-right space-x-3">
                    {ord.status !== 'paid' && ord.status !== 'failed' && (
                      <>
                        <button
                          type="button"
                          onClick={async () => {
                            setActionNotice(null);
                            try {
                              await apiRequest(`/api/admin/billing/orders/${ord.id}/resolve`, {
                                method: 'POST',
                                token: accessToken,
                                body: { action: 'approve' },
                              });
                              await loadAdmin();
                              setActionNotice({
                                type: 'ok',
                                text:
                                  ord.payment_type === 'custom_payment'
                                    ? `Payment ${ord.order_ref} approved and settled.`
                                    : `Order ${ord.order_ref} approved and subscription activated.`,
                              });
                            } catch (err) {
                              setActionNotice({ type: 'err', text: err instanceof Error ? err.message : 'Failed to approve order.' });
                            }
                          }}
                          className="font-semibold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                        >
                          Approve Settlement
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            setActionNotice(null);
                            try {
                              await apiRequest(`/api/admin/billing/orders/${ord.id}/resolve`, {
                                method: 'POST',
                                token: accessToken,
                                body: { action: 'reject' },
                              });
                              await loadAdmin();
                              setActionNotice({ type: 'ok', text: `Order ${ord.order_ref} marked failed.` });
                            } catch (err) {
                              setActionNotice({ type: 'err', text: err instanceof Error ? err.message : 'Failed to reject order.' });
                            }
                          }}
                          className="font-semibold text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                        >
                          Reject
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Platform Audit Stream */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 font-display font-bold text-base">
            Recent Global Audit Events
          </div>
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
              <tr>
                <th className="p-4">Timestamp</th>
                <th className="p-4">Action</th>
                <th className="p-4">Actor</th>
                <th className="p-4">IP</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800 font-mono text-xs tabular-nums">
              {events.slice(0, 20).map((ev) => (
                <tr key={ev.id}>
                  <td className="p-4 whitespace-nowrap">{new Date(ev.created_at).toLocaleString()}</td>
                  <td className="p-4">{ev.action}</td>
                  <td className="p-4">{ev.actor_email}</td>
                  <td className="p-4">{ev.ip_address || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </main>
    </div>
  );
};
