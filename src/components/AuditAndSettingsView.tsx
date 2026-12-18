import React, { useEffect, useState } from 'react';
import {
  Search,
  Plus,
  Trash2,
  CheckCircle2,
  Database,
  Building2,
  Sliders,
  Download,
  AlertCircle,
  KeyRound,
} from 'lucide-react';
import { apiFetch, downloadWithPostAuth } from '../lib/api';
import { formatIstDateTime } from '../lib/format';
import type { AuthUser, ClientRecord } from '../types';

export const AuditHistoryView: React.FC = () => {
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  const loadAudit = async () => {
    setLoading(true);
    try {
      const p = new URLSearchParams({ page: String(page), pageSize: '25' });
      if (search.trim()) p.set('search', search.trim());
      const res = await apiFetch<{ rows: Array<Record<string, unknown>>; total: number }>(
        `/api/v1/audit?${p.toString()}`
      );
      setRows(res.rows);
      setTotal(res.total);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAudit();
  }, [page]);

  return (
    <div className="space-y-4">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setPage(1);
          loadAudit();
        }}
        className="bg-white border border-slate-200 rounded-lg p-4 flex items-center gap-2"
      >
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by action, entity, or operator..."
            className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg"
          />
        </div>
        <button
          type="submit"
          className="px-4 py-2 bg-slate-900 text-white text-sm font-medium rounded-lg cursor-pointer"
        >
          Search
        </button>
      </form>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="text-left px-4 py-2.5 font-medium">Timestamp (IST)</th>
                <th className="text-left px-4 py-2.5 font-medium">Operator</th>
                <th className="text-left px-4 py-2.5 font-medium">Role</th>
                <th className="text-left px-4 py-2.5 font-medium">Action</th>
                <th className="text-left px-4 py-2.5 font-medium">Entity</th>
                <th className="text-left px-4 py-2.5 font-medium">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                    Loading audit trail...
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                    No audit records found.
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr key={String(r.id)}>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      {formatIstDateTime(String(r.created_at))}
                    </td>
                    <td className="px-4 py-2.5 text-slate-900 font-medium">
                      {String(r.user_name || 'System')}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-600">{String(r.user_role || '—')}</td>
                    <td className="px-4 py-2.5 font-mono font-semibold text-blue-800">
                      {String(r.action)}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-700">
                      {String(r.entity_type)} {r.entity_id ? `#${String(r.entity_id)}` : ''}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-500 max-w-md truncate">
                      {r.after_json ? String(r.after_json) : '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
          <span>Total entries: {total}</span>
          <div className="flex gap-2">
            <button
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
              className="px-2.5 py-1 bg-white border border-slate-300 rounded disabled:opacity-50 cursor-pointer"
            >
              Prev
            </button>
            <button
              disabled={page * 25 >= total}
              onClick={() => setPage((p) => p + 1)}
              className="px-2.5 py-1 bg-white border border-slate-300 rounded disabled:opacity-50 cursor-pointer"
            >
              Next
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

interface SettingsViewProps {
  user: AuthUser;
  clients: ClientRecord[];
  onRefreshOrgState?: () => Promise<void>;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  user,
  clients,
  onRefreshOrgState,
}) => {
  const isMgmt = user.role_code === 'MANAGEMENT';
  const [reasons, setReasons] = useState<string[]>([]);
  const [newReason, setNewReason] = useState('');
  const [saved, setSaved] = useState(false);

  // Organization Profile
  const [orgName, setOrgName] = useState(user.organization_name || '');
  const [orgCode, setOrgCode] = useState('');
  const [orgSaved, setOrgSaved] = useState(false);

  // Per-Client Settings
  const [selectedClientId, setSelectedClientId] = useState<number>(clients[0]?.id || 0);
  const [clientDefaultMethod, setClientDefaultMethod] = useState('EQUAL');
  const [clientSlaDays, setClientSlaDays] = useState('30');
  const [clientNotes, setClientNotes] = useState('');
  const [clientSaved, setClientSaved] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Change Password
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [pwSaved, setPwSaved] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwBusy, setPwBusy] = useState(false);

  // Sanitized Organization Backup Password
  const [backupPassword, setBackupPassword] = useState('');
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMessage, setBackupMessage] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ settings: { release_reasons?: string[] } }>('/api/v1/settings')
      .then((res) => {
        if (Array.isArray(res.settings.release_reasons)) {
          setReasons(res.settings.release_reasons);
        }
      })
      .catch(() => {});

    apiFetch<{ organization: { name: string; code: string } }>('/api/v1/organizations/current')
      .then((res) => {
        setOrgName(res.organization.name);
        setOrgCode(res.organization.code);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!selectedClientId && clients.length > 0) {
      setSelectedClientId(clients[0].id);
    }
  }, [clients, selectedClientId]);

  useEffect(() => {
    if (!isMgmt || !selectedClientId) return;
    setClientSaved(false);
    apiFetch<{ settings: Record<string, unknown> }>(`/api/v1/clients/${selectedClientId}/settings`)
      .then((res) => {
        setClientDefaultMethod(String(res.settings.default_allocation_method || 'EQUAL'));
        setClientSlaDays(String(res.settings.sla_target_days ?? '30'));
        setClientNotes(String(res.settings.operations_notes || ''));
      })
      .catch(() => {});
  }, [isMgmt, selectedClientId]);

  const saveReasons = async (next: string[]) => {
    setReasons(next);
    setSaved(false);
    setError(null);
    try {
      await apiFetch('/api/v1/settings', {
        method: 'PUT',
        body: JSON.stringify({ key: 'release_reasons', value: next }),
      });
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save release reasons.');
    }
  };

  const handleSaveOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!orgName.trim()) return;
    setBusy(true);
    setOrgSaved(false);
    setError(null);
    try {
      await apiFetch('/api/v1/organizations/current', {
        method: 'PATCH',
        body: JSON.stringify({ name: orgName.trim() }),
      });
      setOrgSaved(true);
      await onRefreshOrgState?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update organization profile.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveClientSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedClientId) return;
    setBusy(true);
    setClientSaved(false);
    setError(null);
    try {
      await Promise.all([
        apiFetch(`/api/v1/clients/${selectedClientId}/settings`, {
          method: 'PUT',
          body: JSON.stringify({ key: 'default_allocation_method', value: clientDefaultMethod }),
        }),
        apiFetch(`/api/v1/clients/${selectedClientId}/settings`, {
          method: 'PUT',
          body: JSON.stringify({ key: 'sla_target_days', value: Number(clientSlaDays || 30) }),
        }),
        apiFetch(`/api/v1/clients/${selectedClientId}/settings`, {
          method: 'PUT',
          body: JSON.stringify({ key: 'operations_notes', value: clientNotes.trim() }),
        }),
      ]);
      setClientSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update client settings.');
    } finally {
      setBusy(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwError(null);
    setPwSaved(false);
    if (newPw.length < 8) {
      setPwError('New password must be at least 8 characters.');
      return;
    }
    if (newPw !== confirmPw) {
      setPwError('New password and confirmation do not match.');
      return;
    }
    setPwBusy(true);
    try {
      await apiFetch('/api/v1/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: curPw, newPassword: newPw }),
      });
      setCurPw('');
      setNewPw('');
      setConfirmPw('');
      setPwSaved(true);
    } catch (err) {
      setPwError(err instanceof Error ? err.message : 'Failed to update password.');
    } finally {
      setPwBusy(false);
    }
  };

  const handleExportOrgBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!backupPassword) {
      setError('Enter your current Management password to authorize sanitized backup export.');
      return;
    }
    setBackupBusy(true);
    setBackupMessage(null);
    setError(null);
    try {
      await downloadWithPostAuth(
        '/api/v1/settings/export-org-backup',
        { currentPassword: backupPassword },
        `mahavtaar_org_backup_${new Date().toISOString().slice(0, 10)}.json`
      );
      setBackupPassword('');
      setBackupMessage('Sanitized organization backup JSON exported (password hashes & sessions excluded).');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export organization backup.');
    } finally {
      setBackupBusy(false);
    }
  };

  const changePasswordCard = (
    <form onSubmit={handleChangePassword} className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <KeyRound className="w-4 h-4 text-blue-700" />
          <h2 className="text-sm font-semibold text-slate-900">Change Account Password</h2>
        </div>
        {pwSaved && (
          <span className="text-xs text-emerald-700 flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5" /> Updated
          </span>
        )}
      </div>
      {pwError && (
        <div className="p-2.5 bg-red-50 border border-red-200 text-red-700 text-xs rounded-md">{pwError}</div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
        <div>
          <label className="block text-slate-600 mb-1">Current Password *</label>
          <input
            type="password"
            required
            value={curPw}
            onChange={(e) => setCurPw(e.target.value)}
            className="w-full px-3 py-2 border border-slate-300 rounded-md"
          />
        </div>
        <div>
          <label className="block text-slate-600 mb-1">New Password (min 8) *</label>
          <input
            type="password"
            required
            minLength={8}
            value={newPw}
            onChange={(e) => setNewPw(e.target.value)}
            className="w-full px-3 py-2 border border-slate-300 rounded-md"
          />
        </div>
        <div>
          <label className="block text-slate-600 mb-1">Confirm New Password *</label>
          <input
            type="password"
            required
            minLength={8}
            value={confirmPw}
            onChange={(e) => setConfirmPw(e.target.value)}
            className="w-full px-3 py-2 border border-slate-300 rounded-md"
          />
        </div>
      </div>
      <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
        <span>Other active sessions are revoked automatically upon password change.</span>
        <button
          type="submit"
          disabled={pwBusy}
          className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-md cursor-pointer whitespace-nowrap"
        >
          {pwBusy ? 'Updating...' : 'Update Password'}
        </button>
      </div>
    </form>
  );

  if (!isMgmt) {
    return (
      <div className="space-y-6 max-w-2xl">
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <h2 className="text-base font-semibold text-slate-900">Executive Account Profile</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
            <div>
              <div className="text-xs text-slate-500">Name</div>
              <div className="font-medium text-slate-900">{user.name}</div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Email</div>
              <div className="font-mono text-slate-800">{user.email}</div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Role</div>
              <div className="font-mono text-slate-800">{user.role_code}</div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Base City</div>
              <div className="text-slate-800">{user.city || '—'}</div>
            </div>
          </div>
          <div className="pt-4 border-t border-slate-200">
            <div className="text-xs text-slate-500 mb-2">Authorized Financial Clients</div>
            <div className="text-sm text-slate-800">
              {clients.length > 0 ? clients.map((c) => c.name).join(' · ') : 'None assigned yet'}
            </div>
          </div>
        </div>

        {changePasswordCard}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {error && (
        <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Organization Profile */}
        <form onSubmit={handleSaveOrg} className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Building2 className="w-4 h-4 text-blue-700" />
              <h2 className="text-sm font-semibold text-slate-900">Organization Profile</h2>
            </div>
            {orgSaved && (
              <span className="text-xs text-emerald-700 flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" /> Saved
              </span>
            )}
          </div>
          <div className="space-y-3 text-xs">
            <div>
              <label className="block text-slate-600 mb-1">Organization Name *</label>
              <input
                type="text"
                required
                value={orgName}
                onChange={(e) => setOrgName(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </div>
            {orgCode && (
              <div>
                <div className="text-slate-500">Organization Code</div>
                <div className="font-mono text-slate-800 mt-0.5">{orgCode}</div>
              </div>
            )}
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-md cursor-pointer"
            >
              Save Organization Name
            </button>
          </div>
        </form>

        {/* Per-Client Settings */}
        <form
          onSubmit={handleSaveClientSettings}
          className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Sliders className="w-4 h-4 text-blue-700" />
              <h2 className="text-sm font-semibold text-slate-900">Client Operational Settings</h2>
            </div>
            {clientSaved && (
              <span className="text-xs text-emerald-700 flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" /> Saved
              </span>
            )}
          </div>

          {clients.length === 0 ? (
            <div className="text-xs text-slate-500">
              Create a financial client first to configure client-level policies.
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="sm:col-span-2">
                  <label className="block text-slate-600 mb-1">Financial Client</label>
                  <select
                    value={selectedClientId}
                    onChange={(e) => setSelectedClientId(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    {clients.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.code})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Default Allocation Method</label>
                  <select
                    value={clientDefaultMethod}
                    onChange={(e) => setClientDefaultMethod(e.target.value)}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-md bg-white"
                  >
                    <option value="EQUAL">Equal</option>
                    <option value="ROUND_ROBIN">Round Robin</option>
                    <option value="ABC_RATIO">ABC Ratio</option>
                    <option value="LOWER_MIDDLE_UPPER">Lower / Middle / Upper</option>
                    <option value="POS_BALANCED">POS Balanced</option>
                    <option value="WEIGHTED">Weighted</option>
                    <option value="RANDOM_SHUFFLE">Random Shuffle</option>
                    <option value="BUCKET_WISE">Bucket-Wise</option>
                    <option value="CITY_WISE">City-Wise</option>
                    <option value="CAPACITY_BASED">Capacity-Based</option>
                    <option value="CUSTOM">Custom Counts / %</option>
                    <option value="HYBRID">Hybrid Multi-Stage</option>
                  </select>
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">SLA Target Days</label>
                  <input
                    type="number"
                    min={1}
                    value={clientSlaDays}
                    onChange={(e) => setClientSlaDays(e.target.value)}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-md font-mono"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-slate-600 mb-1">Operations Policy Notes</label>
                  <input
                    type="text"
                    value={clientNotes}
                    onChange={(e) => setClientNotes(e.target.value)}
                    placeholder="e.g., Strict field verification before settlement closure"
                    className="w-full px-3 py-2 border border-slate-300 rounded-md"
                  />
                </div>
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium rounded-md cursor-pointer"
                >
                  Save Client Settings
                </button>
              </div>
            </>
          )}
        </form>

        {/* Configurable Release Reasons */}
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Configurable Case Release Reasons</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Standardized reasons selectable by executives during Case Release &amp; Clarification workflows.
              </p>
            </div>
            {saved && (
              <span className="text-xs text-emerald-700 flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" /> Saved
              </span>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!newReason.trim()) return;
              saveReasons([...reasons, newReason.trim()]);
              setNewReason('');
            }}
            className="flex gap-2"
          >
            <input
              type="text"
              value={newReason}
              onChange={(e) => setNewReason(e.target.value)}
              placeholder="Add new release reason..."
              className="flex-1 px-3 py-1.5 text-sm border border-slate-300 rounded-md"
            />
            <button
              type="submit"
              className="px-3 py-1.5 bg-blue-700 text-white text-xs font-medium rounded-md flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add</span>
            </button>
          </form>

          <ul className="divide-y divide-slate-100 text-sm">
            {reasons.map((r, idx) => (
              <li key={idx} className="py-2 flex items-center justify-between">
                <span>{r}</span>
                <button
                  onClick={() => saveReasons(reasons.filter((_, i) => i !== idx))}
                  aria-label={`Remove ${r}`}
                  className="text-slate-400 hover:text-red-700 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </li>
            ))}
          </ul>
        </div>

        {/* Sanitized Backup Export & Production MySQL/PHP/Android Artifacts */}
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Database className="w-4 h-4 text-blue-700" />
            <span>Sanitized Organization Backup &amp; Deployment Artifacts</span>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Export an organization-scoped JSON snapshot with password hashes and session tokens stripped. Current password confirmation is required for every export.
          </p>
          {backupMessage && (
            <div className="p-2.5 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs rounded-md">
              {backupMessage}
            </div>
          )}
          <form onSubmit={handleExportOrgBackup} className="flex flex-col sm:flex-row gap-2">
            <input
              type="password"
              required
              value={backupPassword}
              onChange={(e) => setBackupPassword(e.target.value)}
              placeholder="Confirm Management password..."
              aria-label="Confirm Management password for backup export"
              className="flex-1 px-3 py-1.5 text-xs border border-slate-300 rounded-md"
            />
            <button
              type="submit"
              disabled={backupBusy || !backupPassword}
              className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-medium rounded-md flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{backupBusy ? 'Exporting...' : 'Export Org Backup (.json)'}</span>
            </button>
          </form>
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs font-mono text-slate-700 space-y-1">
            <div>database/mysql/001_schema.sql · 003_schema_hardening.sql</div>
            <div>php-api/ (PHP 8.2+ PDO/MySQL REST Backend for Hostinger)</div>
            <div>android/ (Native Kotlin + Jetpack Compose + Material 3)</div>
          </div>
        </div>
      </div>

      {changePasswordCard}
    </div>
  );
};
