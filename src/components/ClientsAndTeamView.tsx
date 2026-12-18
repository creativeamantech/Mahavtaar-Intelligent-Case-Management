import React, { useEffect, useState } from 'react';
import { Plus, UserPlus, CheckCircle2, AlertCircle } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatNumber, formatPaise } from '../lib/format';
import type { ClientRecord, UserRecord } from '../types';

interface ClientsAndTeamViewProps {
  onRefreshClients: () => Promise<void>;
}

export const ClientsAndTeamView: React.FC<ClientsAndTeamViewProps> = ({ onRefreshClients }) => {
  const [clients, setClients] = useState<ClientRecord[]>([]);
  const [users, setUsers] = useState<UserRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add Client Form
  const [cName, setCName] = useState('');
  const [cCode, setCCode] = useState('');
  const [cEmail, setCEmail] = useState('');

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

  const toggleUserActive = async (u: UserRecord) => {
    setError(null);
    try {
      await apiFetch(`/api/v1/users/${u.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: !u.is_active }),
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update user status.');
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
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading && clients.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                      Loading clients...
                    </td>
                  </tr>
                ) : clients.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                      No clients added yet. Create your first financial client on the left.
                    </td>
                  </tr>
                ) : (
                  clients.map((c) => (
                    <tr key={c.id}>
                      <td className="px-4 py-2.5 font-medium text-slate-900">{c.name}</td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{c.code}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                        {formatNumber(c.total_cases)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                        {formatPaise(c.total_pos_paise)}
                      </td>
                      <td className="px-4 py-2.5 text-xs font-medium text-emerald-700">
                        {c.is_active ? 'Active' : 'Inactive'}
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
                    <label key={c.id} className="flex items-center gap-1.5 bg-slate-50 px-2 py-1 border border-slate-200 rounded cursor-pointer">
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
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {users.map((u) => (
                  <tr key={u.id}>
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
                        onClick={() => toggleUserActive(u)}
                        className={`font-medium underline cursor-pointer ${
                          u.is_active ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {u.is_active ? 'Active' : 'Inactive'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
