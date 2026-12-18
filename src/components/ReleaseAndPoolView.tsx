import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  XCircle,
  MessageSquareWarning,
  GitBranch,
  Plus,
  Send,
  RefreshCw,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatIstDateTime, formatNumber, formatPaise } from '../lib/format';
import type { AuthUser, CaseRecord, ClientRecord } from '../types';

interface ReleaseAndPoolViewProps {
  user: AuthUser;
  clients: ClientRecord[];
  selectedClientId: number | null;
  preselectedCaseIds?: number[];
  onClearPreselection?: () => void;
  onSendToAllocation: (caseIds: number[], clientId: number) => void;
}

interface ReleaseRequestRow {
  id: number;
  client_id: number;
  client_name: string;
  case_id: number;
  agreement_id: string;
  customer_name: string;
  mobile_number: string | null;
  city: string | null;
  bucket: string | null;
  principal_outstanding_paise: number;
  emi_amount_paise: number;
  last_contact_at: string | null;
  employee_id: number;
  employee_name: string;
  release_reason: string;
  remarks: string;
  last_feedback: string;
  status: string;
  submitted_at: string;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  review_remarks: string | null;
  active_assigned_at: string | null;
  payment_count: number;
  paid_amount_paise: number;
}

interface ReadyPoolRow {
  id: number;
  client_id: number;
  client_name: string;
  agreement_id: string;
  customer_name: string;
  city: string | null;
  bucket: string | null;
  principal_outstanding_paise: number;
  emi_amount_paise: number;
  previous_owner_id: number | null;
  previous_executive_name: string | null;
  release_reason: string | null;
  release_approved_at: string | null;
  previous_assignment_date: string | null;
  days_in_ready_to_assign: number;
}

export const ReleaseAndPoolView: React.FC<ReleaseAndPoolViewProps> = ({
  user,
  clients,
  selectedClientId,
  preselectedCaseIds = [],
  onClearPreselection,
  onSendToAllocation,
}) => {
  const isMgmt = user.role_code === 'MANAGEMENT';
  const [tab, setTab] = useState<'requests' | 'pool' | 'reasons'>(
    isMgmt ? 'pool' : 'requests'
  );
  const [requests, setRequests] = useState<ReleaseRequestRow[]>([]);
  const [statusFilter, setStatusFilter] = useState(isMgmt ? 'PENDING' : '');
  const [poolRows, setPoolRows] = useState<ReadyPoolRow[]>([]);
  const [poolPosPaise, setPoolPosPaise] = useState(0);
  const [poolFacets, setPoolFacets] = useState<{
    buckets: string[];
    cities: string[];
    reasons: string[];
  }>({ buckets: [], cities: [], reasons: [] });
  const [poolCity, setPoolCity] = useState('');
  const [poolBucket, setPoolBucket] = useState('');
  const [poolReason, setPoolReason] = useState('');
  const [selectedPoolIds, setSelectedPoolIds] = useState<number[]>([]);

  const [reasons, setReasons] = useState<string[]>([]);
  const [newReason, setNewReason] = useState('');

  // Employee submission form
  const [myActiveCases, setMyActiveCases] = useState<CaseRecord[]>([]);
  const [chosenCaseIds, setChosenCaseIds] = useState<number[]>(preselectedCaseIds);
  const [releaseReason, setReleaseReason] = useState('');
  const [lastFeedback, setLastFeedback] = useState('');
  const [remarks, setRemarks] = useState('');

  // Management review remarks per request
  const [reviewRemarksMap, setReviewRemarksMap] = useState<Record<number, string>>({});

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (preselectedCaseIds.length > 0) {
      setChosenCaseIds(preselectedCaseIds);
      setTab('requests');
    }
  }, [preselectedCaseIds]);

  const loadAll = async () => {
    setLoading(true);
    setError(null);
    try {
      const reqQs = new URLSearchParams();
      if (selectedClientId) reqQs.set('clientId', String(selectedClientId));
      if (statusFilter) reqQs.set('status', statusFilter);

      const [reqRes, reasonRes] = await Promise.all([
        apiFetch<{ requests: ReleaseRequestRow[] }>(`/api/v1/releases?${reqQs.toString()}`),
        apiFetch<{ reasons: string[] }>('/api/v1/releases/reasons'),
      ]);
      setRequests(reqRes.requests);
      setReasons(reasonRes.reasons);
      if (!releaseReason && reasonRes.reasons.length > 0) {
        setReleaseReason(reasonRes.reasons[0]);
      }

      if (isMgmt) {
        const poolQs = new URLSearchParams();
        if (selectedClientId) poolQs.set('clientId', String(selectedClientId));
        if (poolCity) poolQs.set('city', poolCity);
        if (poolBucket) poolQs.set('bucket', poolBucket);
        if (poolReason) poolQs.set('releaseReason', poolReason);
        const poolRes = await apiFetch<{
          rows: ReadyPoolRow[];
          totalPosPaise: number;
          facets: { buckets: string[]; cities: string[]; reasons: string[] };
        }>(`/api/v1/releases/ready-pool?${poolQs.toString()}`);
        setPoolRows(poolRes.rows);
        setPoolPosPaise(poolRes.totalPosPaise);
        setPoolFacets(poolRes.facets);
      } else {
        const caseQs = new URLSearchParams({ caseStatus: 'Active', pageSize: '100' });
        if (selectedClientId) caseQs.set('clientId', String(selectedClientId));
        const casesRes = await apiFetch<{ rows: CaseRecord[] }>(`/api/v1/cases?${caseQs.toString()}`);
        setMyActiveCases(casesRes.rows);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load release & pool records.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, [selectedClientId, statusFilter, poolCity, poolBucket, poolReason, isMgmt]);

  const handleSubmitRelease = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    if (chosenCaseIds.length === 0) {
      setError('Select at least one active case.');
      return;
    }
    setBusy(true);
    try {
      await apiFetch('/api/v1/releases', {
        method: 'POST',
        body: JSON.stringify({
          caseIds: chosenCaseIds,
          releaseReason,
          lastFeedback,
          remarks,
        }),
      });
      setMessage(`Submitted ${chosenCaseIds.length} case(s) for Management release approval.`);
      setChosenCaseIds([]);
      setLastFeedback('');
      setRemarks('');
      onClearPreselection?.();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit release request.');
    } finally {
      setBusy(false);
    }
  };

  const handleReview = async (
    reqId: number,
    decision: 'APPROVE' | 'REJECT' | 'CLARIFICATION_REQUESTED'
  ) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/v1/releases/${reqId}/review`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          reviewRemarks: reviewRemarksMap[reqId] || '',
        }),
      });
      setMessage(`Release request #${reqId} marked ${decision}.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Review action failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddReason = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newReason.trim();
    if (!cleaned) return;
    setBusy(true);
    setError(null);
    try {
      const next = Array.from(new Set([...reasons, cleaned]));
      const res = await apiFetch<{ reasons: string[] }>('/api/v1/releases/reasons', {
        method: 'PUT',
        body: JSON.stringify({ reasons: next }),
      });
      setReasons(res.reasons);
      setNewReason('');
      setMessage('Release reasons list updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update release reasons.');
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveReason = async (target: string) => {
    if (reasons.length <= 1) return;
    setBusy(true);
    try {
      const next = reasons.filter((r) => r !== target);
      const res = await apiFetch<{ reasons: string[] }>('/api/v1/releases/reasons', {
        method: 'PUT',
        body: JSON.stringify({ reasons: next }),
      });
      setReasons(res.reasons);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove reason.');
    } finally {
      setBusy(false);
    }
  };

  const handleShuffleSelected = () => {
    const chosen = poolRows.filter((r) => selectedPoolIds.includes(r.id));
    if (chosen.length === 0) return;
    const clientSet = new Set(chosen.map((c) => c.client_id));
    if (clientSet.size > 1) {
      setError('Select Ready-to-Assign cases from one client at a time to shuffle via Smart Allocation.');
      return;
    }
    const targetClientId = selectedClientId || chosen[0].client_id || clients[0]?.id;
    onSendToAllocation(selectedPoolIds, targetClientId);
  };

  const computeOwnershipDays = (assignedAt: string | null) => {
    if (!assignedAt) return '—';
    const d = Math.max(0, Math.floor((Date.now() - new Date(assignedAt).getTime()) / 86_400_000));
    return `${d}d`;
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg w-fit">
          {isMgmt && (
            <button
              onClick={() => setTab('pool')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer whitespace-nowrap ${
                tab === 'pool' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Ready-to-Assign Pool ({poolRows.length})
            </button>
          )}
          <button
            onClick={() => setTab('requests')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer whitespace-nowrap ${
              tab === 'requests' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {isMgmt ? `Release Approval Queue (${requests.length})` : `Release Requests (${requests.length})`}
          </button>
          {isMgmt && (
            <button
              onClick={() => setTab('reasons')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer whitespace-nowrap ${
                tab === 'reasons' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Configure Reasons
            </button>
          )}
        </div>

        <button
          onClick={loadAll}
          className="text-xs text-slate-600 hover:text-slate-900 flex items-center gap-1 cursor-pointer self-start sm:self-auto"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Refresh</span>
        </button>
      </div>

      {error && (
        <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg">{error}</div>
      )}
      {message && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm rounded-lg">
          {message}
        </div>
      )}

      {/* ==================== MANAGEMENT READY-TO-ASSIGN POOL ==================== */}
      {isMgmt && tab === 'pool' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-4 gap-3 items-end">
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">City</label>
              <select
                value={poolCity}
                onChange={(e) => setPoolCity(e.target.value)}
                className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">All Cities</option>
                {poolFacets.cities.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Bucket</label>
              <select
                value={poolBucket}
                onChange={(e) => setPoolBucket(e.target.value)}
                className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">All Buckets</option>
                {poolFacets.buckets.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Release Reason</label>
              <select
                value={poolReason}
                onChange={(e) => setPoolReason(e.target.value)}
                className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">All Reasons</option>
                {poolFacets.reasons.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>
            <div className="text-xs text-slate-600">
              Pool Totals: <strong className="font-mono text-slate-900">{formatNumber(poolRows.length)}</strong>{' '}
              cases · <strong className="font-mono text-slate-900">{formatPaise(poolPosPaise)}</strong>
            </div>
          </div>

          {selectedPoolIds.length > 0 && (
            <div className="bg-blue-50 border border-blue-200 rounded-lg px-4 py-3 flex items-center justify-between gap-3">
              <div className="text-xs font-medium text-blue-900">
                {selectedPoolIds.length} Ready-to-Assign case(s) selected for shuffle redistribution
              </div>
              <button
                onClick={handleShuffleSelected}
                className="px-3.5 py-1.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium rounded-md flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <GitBranch className="w-3.5 h-3.5" />
                <span>Shuffle via Smart Allocation Engine</span>
              </button>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="w-10 px-3 py-2.5 text-center">
                      <input
                        type="checkbox"
                        checked={poolRows.length > 0 && poolRows.every((r) => selectedPoolIds.includes(r.id))}
                        onChange={() => {
                          if (poolRows.every((r) => selectedPoolIds.includes(r.id))) {
                            setSelectedPoolIds([]);
                          } else {
                            setSelectedPoolIds(poolRows.map((r) => r.id));
                          }
                        }}
                        aria-label="Select all Ready to Assign cases"
                      />
                    </th>
                    <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">Agreement ID</th>
                    <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">Client</th>
                    <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">City / Bucket</th>
                    <th className="text-right font-medium px-3 py-2.5 whitespace-nowrap">POS / EMI</th>
                    <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">Previous Exec</th>
                    <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">Release Reason</th>
                    <th className="text-right font-medium px-3 py-2.5 whitespace-nowrap">Age in Pool</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loading ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-xs text-slate-500">
                        Loading Ready-to-Assign pool...
                      </td>
                    </tr>
                  ) : poolRows.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-10 text-center text-xs text-slate-500">
                        No eligible cases in Ready-to-Assign Pool. Settled, locked, restricted, and pending-release cases are automatically excluded.
                      </td>
                    </tr>
                  ) : (
                    poolRows.map((r) => (
                      <tr key={r.id} className="hover:bg-slate-50">
                        <td className="px-3 py-2.5 text-center">
                          <input
                            type="checkbox"
                            checked={selectedPoolIds.includes(r.id)}
                            onChange={() =>
                              setSelectedPoolIds((prev) =>
                                prev.includes(r.id) ? prev.filter((x) => x !== r.id) : [...prev, r.id]
                              )
                            }
                            aria-label={`Select ${r.agreement_id}`}
                          />
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-mono text-xs font-semibold text-blue-800">{r.agreement_id}</div>
                          <div className="text-xs text-slate-600">{r.customer_name}</div>
                        </td>
                        <td className="px-3 py-2.5 text-xs text-slate-700">{r.client_name}</td>
                        <td className="px-3 py-2.5 text-xs text-slate-700 font-mono">
                          {r.city || '—'} · {r.bucket || '—'}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-xs">
                          <div className="font-semibold text-slate-900">
                            {formatPaise(r.principal_outstanding_paise)}
                          </div>
                          <div className="text-slate-500">EMI {formatPaise(r.emi_amount_paise)}</div>
                        </td>
                        <td className="px-3 py-2.5 text-xs">
                          <div className="font-medium text-slate-900">{r.previous_executive_name || '—'}</div>
                          <div className="text-slate-500 font-mono">
                            {r.previous_assignment_date ? formatIstDateTime(r.previous_assignment_date) : '—'}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-xs">
                          <div className="text-slate-800">{r.release_reason || 'Approved Release'}</div>
                          <div className="text-slate-500 font-mono">
                            {r.release_approved_at ? formatIstDateTime(r.release_approved_at) : ''}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold text-amber-700 text-xs">
                          {r.days_in_ready_to_assign}d
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ==================== RELEASE REQUESTS QUEUE (MGMT & EMPLOYEE) ==================== */}
      {tab === 'requests' && (
        <div className="space-y-5">
          {!isMgmt && (
            <form onSubmit={handleSubmitRelease} className="bg-white border border-slate-200 rounded-lg p-4 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900">
                  Submit Case Release Request
                </h2>
                <span className="text-xs text-slate-500">
                  Ownership remains unchanged until Management approves
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1.5">
                    Select Active Cases ({chosenCaseIds.length} selected)
                  </label>
                  <div className="border border-slate-300 rounded-lg max-h-44 overflow-y-auto divide-y divide-slate-100">
                    {myActiveCases.length === 0 ? (
                      <div className="p-3 text-xs text-slate-500">No Active cases available for release.</div>
                    ) : (
                      myActiveCases.map((c) => (
                        <label
                          key={c.id}
                          className="flex items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-slate-50 cursor-pointer"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={chosenCaseIds.includes(c.id)}
                              onChange={() =>
                                setChosenCaseIds((prev) =>
                                  prev.includes(c.id) ? prev.filter((x) => x !== c.id) : [...prev, c.id]
                                )
                              }
                            />
                            <span className="font-mono font-semibold text-blue-800">{c.agreement_id}</span>
                            <span className="text-slate-700 truncate">{c.customer_name}</span>
                          </div>
                          <span className="font-mono text-slate-600 shrink-0">
                            {formatPaise(c.principal_outstanding_paise)}
                          </span>
                        </label>
                      ))
                    )}
                  </div>
                </div>

                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Release Reason *</label>
                    <select
                      required
                      value={releaseReason}
                      onChange={(e) => setReleaseReason(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                    >
                      {reasons.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      Last Action / Feedback *
                    </label>
                    <input
                      type="text"
                      required
                      value={lastFeedback}
                      onChange={(e) => setLastFeedback(e.target.value)}
                      placeholder="e.g., Called 4 times, phone switched off"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      Mandatory Remarks *
                    </label>
                    <textarea
                      rows={2}
                      required
                      value={remarks}
                      onChange={(e) => setRemarks(e.target.value)}
                      placeholder="Detailed justification for releasing this case..."
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                    />
                  </div>
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold rounded-lg flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{busy ? 'Submitting...' : 'Submit Release Request'}</span>
                </button>
              </div>
            </form>
          )}

          <div className="bg-white border border-slate-200 rounded-lg p-3 flex items-center justify-between gap-3">
            <div className="text-xs font-medium text-slate-600">Filter Status</div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
            >
              <option value="">All Requests</option>
              <option value="PENDING">Pending Review</option>
              <option value="APPROVED">Approved (Moved to Ready Pool)</option>
              <option value="REJECTED">Rejected</option>
              <option value="CLARIFICATION_REQUESTED">Returned for Clarification</option>
            </select>
          </div>

          <div className="space-y-3">
            {requests.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-xs text-slate-500">
                No release requests found matching the selected filter.
              </div>
            ) : (
              requests.map((rr) => (
                <div key={rr.id} className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <span className="font-mono text-sm font-bold text-blue-800">{rr.agreement_id}</span>
                      <span className="text-sm font-semibold text-slate-900">{rr.customer_name}</span>
                      <span className="text-xs text-slate-500">
                        {rr.client_name} · {rr.city || '—'} · {rr.bucket || '—'}
                      </span>
                    </div>
                    <div className="text-xs font-semibold">
                      <span
                        className={
                          rr.status === 'PENDING'
                            ? 'text-amber-700'
                            : rr.status === 'APPROVED'
                              ? 'text-emerald-700'
                              : 'text-red-700'
                        }
                      >
                        {rr.status}
                      </span>
                      <span className="text-slate-400 ml-2 font-mono font-normal">
                        {formatIstDateTime(rr.submitted_at)}
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div>
                      <div className="text-slate-500">Requesting Executive</div>
                      <div className="font-semibold text-slate-900 mt-0.5">{rr.employee_name}</div>
                      <div className="text-slate-500">
                        Tenure: {computeOwnershipDays(rr.active_assigned_at)}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">POS &amp; Payments</div>
                      <div className="font-mono font-semibold text-slate-900 mt-0.5">
                        {formatPaise(rr.principal_outstanding_paise)}
                      </div>
                      <div className="text-slate-500 font-mono">
                        {rr.payment_count} tx · Paid {formatPaise(rr.paid_amount_paise)}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Release Reason</div>
                      <div className="font-semibold text-slate-900 mt-0.5">{rr.release_reason}</div>
                      <div className="text-slate-500">
                        Last Contact: {rr.last_contact_at ? formatIstDateTime(rr.last_contact_at) : 'None'}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Last Feedback</div>
                      <div className="text-slate-800 mt-0.5">{rr.last_feedback}</div>
                    </div>
                  </div>

                  <div className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-md p-2.5">
                    <span className="font-semibold text-slate-800">Executive Remarks:</span> {rr.remarks}
                  </div>

                  {rr.review_remarks && (
                    <div className="text-xs text-slate-700">
                      <span className="font-semibold">Management Review ({rr.reviewed_by_name}):</span>{' '}
                      {rr.review_remarks}
                    </div>
                  )}

                  {isMgmt && rr.status === 'PENDING' && (
                    <div className="pt-2 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center gap-2">
                      <input
                        type="text"
                        value={reviewRemarksMap[rr.id] || ''}
                        onChange={(e) =>
                          setReviewRemarksMap((prev) => ({ ...prev, [rr.id]: e.target.value }))
                        }
                        placeholder="Optional review remarks or clarification note..."
                        className="flex-1 px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                      />
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          onClick={() => handleReview(rr.id, 'APPROVE')}
                          disabled={busy}
                          className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium rounded-md flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Approve</span>
                        </button>
                        <button
                          onClick={() => handleReview(rr.id, 'CLARIFICATION_REQUESTED')}
                          disabled={busy}
                          className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-medium rounded-md flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <MessageSquareWarning className="w-3.5 h-3.5" />
                          <span>Clarify</span>
                        </button>
                        <button
                          onClick={() => handleReview(rr.id, 'REJECT')}
                          disabled={busy}
                          className="px-3 py-1.5 bg-red-700 hover:bg-red-800 text-white text-xs font-medium rounded-md flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>Reject</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* ==================== CONFIGURABLE RELEASE REASONS (MANAGEMENT) ==================== */}
      {isMgmt && tab === 'reasons' && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 max-w-xl space-y-4">
          <h2 className="text-sm font-semibold text-slate-900">Configurable Case Release Reasons</h2>
          <form onSubmit={handleAddReason} className="flex items-center gap-2">
            <input
              type="text"
              value={newReason}
              onChange={(e) => setNewReason(e.target.value)}
              placeholder="Add new release reason..."
              className="flex-1 px-3 py-1.5 text-sm border border-slate-300 rounded-md"
            />
            <button
              type="submit"
              disabled={busy}
              className="px-3.5 py-1.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium rounded-md flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Reason</span>
            </button>
          </form>

          <ul className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
            {reasons.map((r) => (
              <li key={r} className="px-3.5 py-2.5 flex items-center justify-between text-sm">
                <span className="text-slate-800">{r}</span>
                {reasons.length > 1 && (
                  <button
                    onClick={() => handleRemoveReason(r)}
                    className="text-xs text-red-600 hover:text-red-800 cursor-pointer"
                  >
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};
