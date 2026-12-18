import React, { useEffect, useState } from 'react';
import { Plus, UserPlus, CheckCircle2, AlertCircle, Pencil, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatNumber, formatPaise } from '../lib/format';
import { ConfirmActionModal } from './ConfirmActionModal';
import type { ClientRecord, UserRecord } from '../types';

interface ClientsAndTeamViewProps {
  onRefreshClients: () => Promise<void>;
}

export const ClientsAndTeamView: React.FC<ClientsAndTeamViewProps> = ({ onRefreshClients }) => {
  const [clients, setClients] = useState<ClientRecord[]>([]);
  const [users, setUsers] = useState<UserRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add Client Form
  const [cName, setCName] = useState('');
  const [cCode, setCCode] = useState('');
  const [cEmail, setCEmail] = useState('');

  // Edit Client Modal
  const [editingClient, setEditingClient] = useState<ClientRecord | null>(null);
  const [editClientName, setEditClientName] = useState('');
  const [editClientEmail, setEditClientEmail] = useState('');
  const [editClientActive, setEditClientActive] = useState(true);

  // Add Employee Form
  const [uName, setUName] = useState('');
  const [uEmail, setUEmail] = useState('');
  const [uPassword, setUPassword] = useState('');
  const [uRole, setURole] = useState<'EMPLOYEE' | 'MANAGEMENT'>('EMPLOYEE');
  const [uCity, setUCity] = useState('');
  const [uMobile, setUMobile] = useState('');
  const [uMaxCases, setUMaxCases] = useState('250');
  const [uWeight, setUWeight] = useState('1.0');
  const [uCities, setUCities] = useState('');
  const [uBuckets, setUBuckets] = useState('');
  const [uClientIds, setUClientIds] = useState<number[]>([]);

  // Edit User Modal
  const [editingUser, setEditingUser] = useState<UserRecord | null>(null);
  const [euName, setEuName] = useState('');
  const [euRole, setEuRole] = useState<'EMPLOYEE' | 'MANAGEMENT'>('EMPLOYEE');
  const [euCity, setEuCity] = useState('');
  const [euMobile, setEuMobile] = useState('');
  const [euMaxCases, setEuMaxCases] = useState('250');
  const [euMaxPosInr, setEuMaxPosInr] = useState('25000000');
  const [euWeight, setEuWeight] = useState('1.0');
  const [euCities, setEuCities] = useState('');
  const [euBuckets, setEuBuckets] = useState('');
  const [euClientIds, setEuClientIds] = useState<number[]>([]);
  const [euPassword, setEuPassword] = useState('');

  // Confirm Activate/Deactivate Modal
  const [toggleTarget, setToggleTarget] = useState<UserRecord | null>(null);
  const [toggleError, setToggleError] = useState<string | null>(null);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [cRes, uRes] = await Promise.all([
        apiFetch<{ clients: ClientRecord[] }>('/api/v1/clients'),
        apiFetch<{ users: UserRecord[] }>('/api/v1/users'),
      ]);
      setClients(cRes.clients);
      setUsers(uRes.users);
      if (uClientIds.length === 0 && cRes.clients.length > 0) {
        setUClientIds(cRes.clients.map((c) => c.id));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load clients & team.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleCreateClient = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/v1/clients', {
        method: 'POST',
        body: JSON.stringify({ name: cName, code: cCode, contact_email: cEmail }),
      });
      setCName('');
      setCCode('');
      setCEmail('');
      setNotice('Financial client added.');
      await loadAll();
      await onRefreshClients();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add client.');
    }
  };

  const openEditClient = (c: ClientRecord) => {
    setEditingClient(c);
    setEditClientName(c.name);
    setEditClientEmail(c.contact_email || '');
    setEditClientActive(Boolean(c.is_active));
    setError(null);
    setNotice(null);
  };

  const handleSaveClient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingClient) return;
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/v1/clients/${editingClient.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editClientName.trim(),
          contact_email: editClientEmail.trim() || null,
          is_active: editClientActive,
        }),
      });
      setEditingClient(null);
      setNotice(`Client "${editClientName.trim()}" updated.`);
      await loadAll();
      await onRefreshClients();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update client.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/v1/users', {
        method: 'POST',
        body: JSON.stringify({
          name: uName,
          email: uEmail,
          password: uPassword,
          role_code: uRole,
          city: uCity,
          mobile_number: uMobile,
          max_active_cases: Number(uMaxCases || 250),
          default_weight: Number(uWeight || 1.0),
          eligible_cities: uCities
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          eligible_buckets: uBuckets
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          client_ids: uClientIds,
        }),
      });
      setUName('');
      setUEmail('');
      setUPassword('');
      setUCity('');
      setUMobile('');
      setUCities('');
      setUBuckets('');
      setNotice('Team account created.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create user.');
    }
  };

  const openEditUser = (u: UserRecord) => {
    setEditingUser(u);
    setEuName(u.name);
    setEuRole(u.role_code);
    setEuCity(u.city || '');
    setEuMobile(u.mobile_number || '');
    setEuMaxCases(String(u.max_active_cases ?? 250));
    setEuMaxPosInr(String(Math.round((u.max_active_pos_paise ?? 2500000000) / 100)));
    setEuWeight(String(u.default_weight ?? 1.0));
    setEuCities((u.eligible_cities || []).join(', '));
    setEuBuckets((u.eligible_buckets || []).join(', '));
    setEuClientIds(u.client_ids || []);
    setEuPassword('');
    setError(null);
    setNotice(null);
  };

  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;
    setBusy(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = {
        name: euName.trim(),
        role_code: euRole,
        city: euCity.trim() || null,
        mobile_number: euMobile.trim() || null,
        max_active_cases: Number(euMaxCases || 250),
        max_active_pos: euMaxPosInr || '25000000',
        default_weight: Number(euWeight || 1.0),
        eligible_cities: euCities
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        eligible_buckets: euBuckets
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        client_ids: euClientIds,
      };
      if (euPassword.trim()) {
        payload.password = euPassword.trim();
      }

      await apiFetch(`/api/v1/users/${editingUser.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setEditingUser(null);
      setNotice(`Account settings updated for ${euName.trim()}.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update user account.');
    } finally {
      setBusy(false);
    }
  };

  const executeToggleUserActive = async () => {
    if (!toggleTarget) return;
    setBusy(true);
    setToggleError(null);
    try {
      await apiFetch(`/api/v1/users/${toggleTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: !toggleTarget.is_active }),
      });
      setNotice(
        `${toggleTarget.name} marked ${toggleTarget.is_active ? 'Inactive' : 'Active'}.`
      );
      setToggleTarget(null);
      await loadAll();
    } catch (err) {
      setToggleError(err instanceof Error ? err.message : 'Failed to update user status.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {error && (
        <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm rounded-lg flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Multi-Client Management */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg p-4 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900">Add Financial Client</h2>
          <form onSubmit={handleCreateClient} className="space-y-3 text-xs">
            <div>
              <label className="block text-slate-600 mb-1">Client / Institution Name</label>
              <input
                type="text"
                required
                placeholder="e.g. IDFC FIRST Bank"
                value={cName}
                onChange={(e) => setCName(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Client Code</label>
              <input
                type="text"
                required
                placeholder="e.g. IDFC_FIRST"
                value={cCode}
                onChange={(e) => setCCode(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono uppercase"
              />
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Operations Contact Email</label>
              <input
                type="email"
                placeholder="Optional"
                value={cEmail}
                onChange={(e) => setCEmail(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </div>
            <button
              type="submit"
              className="w-full py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium rounded-md flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Create Client</span>
            </button>
          </form>
        </div>

        <div className="lg:col-span-8 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-900">Authorized Financial Clients</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                <tr>
                  <th className="text-left px-4 py-2.5 font-medium">Client</th>
                  <th className="text-left px-4 py-2.5 font-medium">Code</th>
                  <th className="text-right px-4 py-2.5 font-medium">Cases</th>
                  <th className="text-right px-4 py-2.5 font-medium">Portfolio POS</th>
                  <th className="text-left px-4 py-2.5 font-medium">Status</th>
                  <th className="text-right px-4 py-2.5 font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading && clients.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                      Loading clients...
                    </td>
                  </tr>
                ) : clients.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                      No clients added yet. Create your first financial client on the left.
                    </td>
                  </tr>
                ) : (
                  clients.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-900">{c.name}</div>
                        {c.contact_email && (
                          <div className="text-xs text-slate-500">{c.contact_email}</div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{c.code}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                        {formatNumber(c.total_cases)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                        {formatPaise(c.total_pos_paise)}
                      </td>
                      <td
                        className={`px-4 py-2.5 text-xs font-medium ${
                          c.is_active ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {c.is_active ? 'Active' : 'Inactive'}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => openEditClient(c)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-blue-700 border border-blue-200 hover:bg-blue-50 rounded cursor-pointer whitespace-nowrap"
                        >
                          <Pencil className="w-3 h-3" />
                          <span>Edit</span>
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Employee & Capacity Management */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg p-4 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900">Add Executive / Admin Account</h2>
          <form onSubmit={handleCreateUser} className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <div className="col-span-2">
                <label className="block text-slate-600 mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  value={uName}
                  onChange={(e) => setUName(e.target.value)}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-md"
                />
              </div>
              <div className="col-span-2">
                <label className="block text-slate-600 mb-1">Email</label>
                <input
                  type="email"
                  required
                  value={uEmail}
                  onChange={(e) => setUEmail(e.target.value)}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Password (min 8)</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={uPassword}
                  onChange={(e) => setUPassword(e.target.value)}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Role (2 Roles Only)</label>
                <select
                  value={uRole}
                  onChange={(e) => setURole(e.target.value as 'EMPLOYEE' | 'MANAGEMENT')}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                >
                  <option value="EMPLOYEE">Employee</option>
                  <option value="MANAGEMENT">Management</option>
                </select>
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Base City</label>
                <input
                  type="text"
                  value={uCity}
                  onChange={(e) => setUCity(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Mobile</label>
                <input
                  type="text"
                  value={uMobile}
                  onChange={(e) => setUMobile(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Max Active Cases</label>
                <input
                  type="number"
                  value={uMaxCases}
                  onChange={(e) => setUMaxCases(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Default Weight</label>
                <input
                  type="number"
                  step="0.1"
                  value={uWeight}
                  onChange={(e) => setUWeight(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono"
                />
              </div>
              <div className="col-span-2">
                <label className="block text-slate-600 mb-1">Eligible Cities (comma-separated)</label>
                <input
                  type="text"
                  placeholder="Indore, Bhopal (blank = all)"
                  value={uCities}
                  onChange={(e) => setUCities(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
                />
              </div>
              <div className="col-span-2">
                <label className="block text-slate-600 mb-1">Eligible Buckets (comma-separated)</label>
                <input
                  type="text"
                  placeholder="B1, B2, B3 (blank = all)"
                  value={uBuckets}
                  onChange={(e) => setUBuckets(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
                />
              </div>
            </div>

            {clients.length > 0 && (
              <div>
                <div className="text-slate-600 mb-1">Authorized Clients</div>
                <div className="flex flex-wrap gap-2">
                  {clients.map((c) => (
                    <label
                      key={c.id}
                      className="flex items-center gap-1.5 bg-slate-50 px-2 py-1 border border-slate-200 rounded cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={uClientIds.includes(c.id)}
                        onChange={() =>
                          setUClientIds((prev) =>
                            prev.includes(c.id) ? prev.filter((id) => id !== c.id) : [...prev, c.id]
                          )
                        }
                      />
                      <span>{c.name}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            <button
              type="submit"
              className="w-full py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-md flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Create Team Account</span>
            </button>
          </form>
        </div>

        <div className="lg:col-span-8 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-900">Team Directory &amp; Workload Capacities</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                <tr>
                  <th className="text-left px-3 py-2.5 font-medium">Name</th>
                  <th className="text-left px-3 py-2.5 font-medium">Role</th>
                  <th className="text-left px-3 py-2.5 font-medium">Eligibility</th>
                  <th className="text-right px-3 py-2.5 font-medium">Active / Max</th>
                  <th className="text-right px-3 py-2.5 font-medium">Active POS</th>
                  <th className="text-left px-3 py-2.5 font-medium">Status</th>
                  <th className="text-right px-3 py-2.5 font-medium">Edit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {users.map((u) => (
                  <tr key={u.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2.5">
                      <div className="font-medium text-slate-900">{u.name}</div>
                      <div className="text-xs text-slate-500">{u.email}</div>
                    </td>
                    <td className="px-3 py-2.5 text-xs font-mono">{u.role_code}</td>
                    <td className="px-3 py-2.5 text-xs text-slate-600">
                      <div>
                        Cities: {u.eligible_cities.length > 0 ? u.eligible_cities.join(', ') : 'All'}
                      </div>
                      <div>
                        Buckets: {u.eligible_buckets.length > 0 ? u.eligible_buckets.join(', ') : 'All'}
                      </div>
                      <div>
                        Weight: {u.default_weight} · {u.client_ids.length} client(s)
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono text-xs tabular-nums">
                      {u.active_cases} / {u.max_active_cases}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono text-xs tabular-nums">
                      {formatPaise(u.active_pos_paise, true)}
                    </td>
                    <td className="px-3 py-2.5 text-xs">
                      <button
                        onClick={() => {
                          setToggleError(null);
                          setToggleTarget(u);
                        }}
                        className={`font-medium underline cursor-pointer ${
                          u.is_active ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {u.is_active ? 'Active' : 'Inactive'}
                      </button>
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => openEditUser(u)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-blue-700 border border-blue-200 hover:bg-blue-50 rounded cursor-pointer whitespace-nowrap"
                      >
                        <Pencil className="w-3 h-3" />
                        <span>Edit</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Edit Client Modal */}
      {editingClient && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-slate-900/50"
            onClick={() => {
              if (!busy) setEditingClient(null);
            }}
          />
          <form
            onSubmit={handleSaveClient}
            className="relative z-10 w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Edit Financial Client</h3>
                <div className="text-xs font-mono text-slate-500 mt-0.5">{editingClient.code}</div>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => setEditingClient(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs">
              <div>
                <label className="block text-slate-700 font-medium mb-1">Client / Institution Name *</label>
                <input
                  type="text"
                  required
                  value={editClientName}
                  onChange={(e) => setEditClientName(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm"
                />
              </div>
              <div>
                <label className="block text-slate-700 font-medium mb-1">Operations Contact Email</label>
                <input
                  type="email"
                  value={editClientEmail}
                  onChange={(e) => setEditClientEmail(e.target.value)}
                  placeholder="Optional"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm"
                />
              </div>
              <label className="flex items-center gap-2 pt-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editClientActive}
                  onChange={(e) => setEditClientActive(e.target.checked)}
                />
                <span className="text-slate-800 font-medium">Client Active</span>
              </label>
            </div>
            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setEditingClient(null)}
                className="px-3.5 py-2 text-xs font-medium bg-white border border-slate-300 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 text-xs font-semibold bg-blue-700 hover:bg-blue-800 text-white rounded-lg cursor-pointer"
              >
                {busy ? 'Saving...' : 'Save Client Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit User / Capacity / Permissions / Password Reset Modal */}
      {editingUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-slate-900/50"
            onClick={() => {
              if (!busy) setEditingUser(null);
            }}
          />
          <form
            onSubmit={handleSaveUser}
            className="relative z-10 w-full max-w-xl bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden max-h-[90vh] flex flex-col"
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Edit Account, Capacity &amp; Client Access
                </h3>
                <div className="text-xs text-slate-500 mt-0.5">{editingUser.email}</div>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => setEditingUser(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3 text-xs overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-medium mb-1">Full Name *</label>
                  <input
                    type="text"
                    required
                    value={euName}
                    onChange={(e) => setEuName(e.target.value)}
                    className="w-full px-3 py-1.5 border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">Role (2 Roles Only)</label>
                  <select
                    value={euRole}
                    onChange={(e) => setEuRole(e.target.value as 'EMPLOYEE' | 'MANAGEMENT')}
                    className="w-full px-3 py-1.5 border border-slate-300 rounded-md bg-white"
                  >
                    <option value="EMPLOYEE">Employee</option>
                    <option value="MANAGEMENT">Management</option>
                  </select>
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">Base City</label>
                  <input
                    type="text"
                    value={euCity}
                    onChange={(e) => setEuCity(e.target.value)}
                    className="w-full px-3 py-1.5 border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">Mobile Number</label>
                  <input
                    type="text"
                    value={euMobile}
                    onChange={(e) => setEuMobile(e.target.value)}
                    className="w-full px-3 py-1.5 border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">Max Active Cases</label>
                  <input
                    type="number"
                    min={1}
                    value={euMaxCases}
                    onChange={(e) => setEuMaxCases(e.target.value)}
                    className="w-full px-3 py-1.5 border border-slate-300 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">Max Active POS (INR)</label>
                  <input
                    type="number"
                    min={1}
                    value={euMaxPosInr}
                    onChange={(e) => setEuMaxPosInr(e.target.value)}
                    className="w-full px-3 py-1.5 border border-slate-300 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">Default Weight</label>
                  <input
                    type="number"
                    step="0.1"
                    min={0.1}
                    value={euWeight}
                    onChange={(e) => setEuWeight(e.target.value)}
                    className="w-full px-3 py-1.5 border border-slate-300 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">
                    Reset Password (optional, min 8)
                  </label>
                  <input
                    type="password"
                    minLength={8}
                    value={euPassword}
                    onChange={(e) => setEuPassword(e.target.value)}
                    placeholder="Leave blank to keep unchanged"
                    className="w-full px-3 py-1.5 border border-slate-300 rounded-md"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-slate-700 font-medium mb-1">
                    Eligible Cities (comma-separated, blank = all)
                  </label>
                  <input
                    type="text"
                    value={euCities}
                    onChange={(e) => setEuCities(e.target.value)}
                    className="w-full px-3 py-1.5 border border-slate-300 rounded-md"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-slate-700 font-medium mb-1">
                    Eligible Buckets (comma-separated, blank = all)
                  </label>
                  <input
                    type="text"
                    value={euBuckets}
                    onChange={(e) => setEuBuckets(e.target.value)}
                    className="w-full px-3 py-1.5 border border-slate-300 rounded-md"
                  />
                </div>
              </div>

              {clients.length > 0 && (
                <div>
                  <div className="text-slate-700 font-medium mb-1">Authorized Financial Clients</div>
                  <div className="flex flex-wrap gap-2">
                    {clients.map((c) => (
                      <label
                        key={c.id}
                        className="flex items-center gap-1.5 bg-slate-50 px-2.5 py-1 border border-slate-200 rounded cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={euClientIds.includes(c.id)}
                          onChange={() =>
                            setEuClientIds((prev) =>
                              prev.includes(c.id) ? prev.filter((id) => id !== c.id) : [...prev, c.id]
                            )
                          }
                        />
                        <span>{c.name}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setEditingUser(null)}
                className="px-3.5 py-2 text-xs font-medium bg-white border border-slate-300 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 text-xs font-semibold bg-blue-700 hover:bg-blue-800 text-white rounded-lg cursor-pointer"
              >
                {busy ? 'Saving...' : 'Save Account Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Confirm Account Status Toggle */}
      <ConfirmActionModal
        open={Boolean(toggleTarget)}
        title={toggleTarget?.is_active ? 'Deactivate Team Account' : 'Reactivate Team Account'}
        summary={
          toggleTarget?.is_active
            ? `Deactivating prevents ${toggleTarget.name} from logging in or receiving new allocations while preserving all historical ownership and payment records.`
            : `Reactivating restores workspace login and allocation eligibility for ${toggleTarget?.name}.`
        }
        details={
          toggleTarget
            ? [
                { label: 'User', value: toggleTarget.name },
                { label: 'Email', value: toggleTarget.email },
                { label: 'Role', value: toggleTarget.role_code },
                { label: 'Active Cases', value: `${toggleTarget.active_cases}` },
              ]
            : []
        }
        confirmLabel={toggleTarget?.is_active ? 'Deactivate Account' : 'Activate Account'}
        confirmTone={toggleTarget?.is_active ? 'danger' : 'emerald'}
        showRemarks={false}
        busy={busy}
        error={toggleError}
        onConfirm={executeToggleUserActive}
        onCancel={() => {
          if (!busy) {
            setToggleTarget(null);
            setToggleError(null);
          }
        }}
      />
    </div>
  );
};
