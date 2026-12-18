import React, { useEffect, useState } from 'react';
import { Search, Plus, Trash2, CheckCircle2, Database } from 'lucide-react';
import { apiFetch } from '../lib/api';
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
                    <td className="px-4 py-2.5 font-mono text-slate-600 whitespace-nowrap">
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
}

export const SettingsView: React.FC<SettingsViewProps> = ({ user, clients }) => {
  const isMgmt = user.role_code === 'MANAGEMENT';
  const [reasons, setReasons] = useState<string[]>([]);
  const [newReason, setNewReason] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    apiFetch<{ settings: { release_reasons?: string[] } }>('/api/v1/settings')
      .then((res) => {
        if (Array.isArray(res.settings.release_reasons)) {
          setReasons(res.settings.release_reasons);
        }
      })
      .catch(() => {});
  }, []);

  const saveReasons = async (next: string[]) => {
    setReasons(next);
    setSaved(false);
    await apiFetch('/api/v1/settings', {
      method: 'PUT',
      body: JSON.stringify({ key: 'release_reasons', value: next }),
    });
    setSaved(true);
  };

  if (!isMgmt) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-6 max-w-2xl space-y-4">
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
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Configurable Case Release Reasons</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Used by executives when submitting Case Release requests in Phase 4.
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
            className="px-3 py-1.5 bg-blue-700 text-white text-xs font-medium rounded-md flex items-center gap-1 cursor-pointer"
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

      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <Database className="w-4 h-4 text-blue-700" />
          <span>MySQL 8 / MariaDB Production Artifacts</span>
        </div>
        <p className="text-xs text-slate-600 leading-relaxed">
          Alongside the live SQLite ledger running in this workspace, production MySQL 8 / MariaDB migration scripts, seed defaults, and the Entity-Relationship Diagram are packaged in the project repository for Hostinger Business deployment:
        </p>
        <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs font-mono text-slate-700 space-y-1">
          <div>database/mysql/001_schema.sql (DECIMAL(15,2), InnoDB, UTC)</div>
          <div>database/mysql/002_seed_defaults.sql (Roles &amp; Permissions)</div>
          <div>database/mysql/ER_DIAGRAM.md (Normalized Table Map)</div>
        </div>
        <div className="text-xs text-slate-500 leading-relaxed">
          Active Phase Scope: <strong>Phases 1–3 Complete</strong> (Foundation, Master Case Register &amp; Import, 12-Algorithm Smart Distribution Engine). Ready for Phase 4–8 rollout.
        </div>
      </div>
    </div>
  );
};
