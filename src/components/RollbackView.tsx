import React, { useEffect, useState } from 'react';
import { RotateCcw, CheckCircle2, RefreshCw } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatIstDateTime, formatPaise } from '../lib/format';
import type { AuthUser } from '../types';

interface RollbackViewProps {
  user: AuthUser;
  selectedClientId: number | null;
}

interface RollbackRow {
  id: number;
  agreement_id: string;
  customer_name: string;
  city: string | null;
  bucket: string | null;
  client_name: string;
  principal_outstanding_paise: number;
  original_owner_name: string | null;
  rollback_owner_name: string | null;
  rollback_status: string;
  remarks: string | null;
  assigned_at: string | null;
  closed_at: string | null;
  original_paid_amount_paise: number;
  original_payment_types: string | null;
}

interface EligibleCase {
  id: number;
  agreement_id: string;
  customer_name: string;
  client_name: string;
  city: string | null;
  bucket: string | null;
  principal_outstanding_paise: number;
  original_owner_name: string | null;
}

export const RollbackView: React.FC<RollbackViewProps> = ({ user, selectedClientId }) => {
  const isMgmt = user.role_code === 'MANAGEMENT';
  const [rollbacks, setRollbacks] = useState<RollbackRow[]>([]);
  const [eligibleCases, setEligibleCases] = useState<EligibleCase[]>([]);
  const [executives, setExecutives] = useState<Array<{ id: number; name: string }>>([]);

  const [caseId, setCaseId] = useState('');
  const [execId, setExecId] = useState('');
  const [remarks, setRemarks] = useState('');

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = selectedClientId ? `?clientId=${selectedClientId}` : '';
      const rbRes = await apiFetch<{ rollbacks: RollbackRow[] }>(`/api/v1/rollback${qs}`);
      setRollbacks(rbRes.rollbacks);

      if (isMgmt) {
        const [elRes, exRes] = await Promise.all([
          apiFetch<{ cases: EligibleCase[] }>(`/api/v1/rollback/eligible-cases${qs}`),
          apiFetch<{ executives: Array<{ id: number; name: string }> }>(`/api/v1/users/executives${qs}`),
        ]);
        setEligibleCases(elRes.cases);
        setExecutives(exRes.executives);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load rollback records.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [selectedClientId, isMgmt]);

  const handleAssignRollback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!caseId || !execId || !remarks.trim()) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await apiFetch('/api/v1/rollback/assign', {
        method: 'POST',
        body: JSON.stringify({
          caseId: Number(caseId),
          rollbackExecutiveId: Number(execId),
          remarks: remarks.trim(),
        }),
      });
      setCaseId('');
      setExecId('');
      setRemarks('');
      setMessage('Rollback case assigned cleanly. Original DAC collection credit remains untouched.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Rollback assignment failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleCloseRollback = async (rbId: number) => {
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/v1/rollback/${rbId}/close`, {
        method: 'POST',
        body: JSON.stringify({ remarks: 'Rollback workflow closed by Management' }),
      });
      setMessage(`Rollback #${rbId} marked CLOSED.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to close rollback.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {error && (
        <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg">{error}</div>
      )}
      {message && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm rounded-lg">
          {message}
        </div>
      )}

      {isMgmt && (
        <form onSubmit={handleAssignRollback} className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Assign Settled Case for Rollback</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Only explicitly settled ("Already Paid") cases can enter Rollback. Original DAC credit and historical ownership remain intact.
              </p>
            </div>
            <button
              type="button"
              onClick={loadData}
              className="text-xs text-slate-600 hover:text-slate-900 flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Settled Case ("Already Paid") *
              </label>
              <select
                required
                value={caseId}
                onChange={(e) => setCaseId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">Select Settled Case</option>
                {eligibleCases.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.agreement_id} — {c.customer_name} ({formatPaise(c.principal_outstanding_paise)})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Rollback Executive *</label>
              <select
                required
                value={execId}
                onChange={(e) => setExecId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">Select Executive</option>
                {executives.map((ex) => (
                  <option key={ex.id} value={ex.id}>
                    {ex.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Rollback Remarks *</label>
              <input
                type="text"
                required
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                placeholder="Reason for rollback follow-up..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{busy ? 'Assigning...' : 'Assign Rollback Workflow'}</span>
            </button>
          </div>
        </form>
      )}

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">
            Rollback Register (Separated from Ordinary Active Workload)
          </h3>
          <span className="text-xs text-slate-500">{rollbacks.length} record(s)</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
              <tr>
                <th className="text-left font-medium px-3 py-2.5">Agreement / Customer</th>
                <th className="text-left font-medium px-3 py-2.5">Original Owner</th>
                <th className="text-right font-medium px-3 py-2.5">Original Paid</th>
                <th className="text-left font-medium px-3 py-2.5">Rollback Exec</th>
                <th className="text-left font-medium px-3 py-2.5">Status</th>
                <th className="text-left font-medium px-3 py-2.5">Assigned / Closed (IST)</th>
                {isMgmt && <th className="text-right font-medium px-3 py-2.5">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={isMgmt ? 7 : 6} className="px-4 py-8 text-center text-xs text-slate-500">
                    Loading rollback ledger...
                  </td>
                </tr>
              ) : rollbacks.length === 0 ? (
                <tr>
                  <td colSpan={isMgmt ? 7 : 6} className="px-4 py-10 text-center text-xs text-slate-500">
                    No rollback cases under this client scope.
                  </td>
                </tr>
              ) : (
                rollbacks.map((rb) => (
                  <tr key={rb.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2.5 text-xs">
                      <div className="font-mono font-semibold text-blue-800">{rb.agreement_id}</div>
                      <div className="text-slate-700">{rb.customer_name}</div>
                      <div className="text-slate-500">
                        {rb.client_name} · {rb.city || '—'} · {rb.bucket || '—'}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-xs font-medium text-slate-900">
                      {rb.original_owner_name || '—'}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono text-xs">
                      <div className="font-semibold text-emerald-700">
                        {formatPaise(rb.original_paid_amount_paise)}
                      </div>
                      <div className="text-slate-500">{rb.original_payment_types || '—'}</div>
                    </td>
                    <td className="px-3 py-2.5 text-xs">
                      <div className="font-semibold text-slate-900">{rb.rollback_owner_name || '—'}</div>
                      <div className="text-slate-500 truncate max-w-[200px]">{rb.remarks}</div>
                    </td>
                    <td className="px-3 py-2.5 text-xs font-semibold">
                      <span
                        className={rb.rollback_status === 'CLOSED' ? 'text-slate-500' : 'text-amber-700'}
                      >
                        {rb.rollback_status}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-slate-600">
                      <div>{rb.assigned_at ? formatIstDateTime(rb.assigned_at) : '—'}</div>
                      {rb.closed_at && <div className="text-slate-400">Closed {formatIstDateTime(rb.closed_at)}</div>}
                    </td>
                    {isMgmt && (
                      <td className="px-3 py-2.5 text-right">
                        {rb.rollback_status !== 'CLOSED' && (
                          <button
                            onClick={() => handleCloseRollback(rb.id)}
                            disabled={busy}
                            className="px-2.5 py-1 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium rounded flex items-center gap-1 ml-auto cursor-pointer whitespace-nowrap"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Close Rollback</span>
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
