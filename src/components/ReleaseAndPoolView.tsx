import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  XCircle,
  MessageSquareWarning,
  GitBranch,
  Plus,
  Send,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatIstDateTime, formatNumber, formatPaise } from '../lib/format';
import { ConfirmActionModal, type ConfirmActionDetail } from './ConfirmActionModal';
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

interface PendingConfirm {
  title: string;
  summary: string;
  details: ConfirmActionDetail[];
  confirmLabel: string;
  confirmTone: 'primary' | 'danger' | 'amber' | 'emerald';
  showRemarks: boolean;
  requireRemarks?: boolean;
  remarksLabel?: string;
  initialRemarks?: string;
  onExecute: (remarks: string) => Promise<void>;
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
    previousExecutives: Array<{ id: number; name: string }>;
  }>({ buckets: [], cities: [], reasons: [], previousExecutives: [] });

  const [poolCity, setPoolCity] = useState('');
  const [poolBucket, setPoolBucket] = useState('');
  const [poolReason, setPoolReason] = useState('');
  const [poolPrevExecId, setPoolPrevExecId] = useState('');
  const [poolMinPos, setPoolMinPos] = useState('');
  const [poolMaxPos, setPoolMaxPos] = useState('');
  const [poolDateFrom, setPoolDateFrom] = useState('');
  const [poolDateTo, setPoolDateTo] = useState('');
  const [selectedPoolIds, setSelectedPoolIds] = useState<number[]>([]);

  const [reasons, setReasons] = useState<string[]>([]);
  const [newReason, setNewReason] = useState('');

  // Employee submission form
  const [myActiveCases, setMyActiveCases] = useState<CaseRecord[]>([]);
  const [chosenCaseIds, setChosenCaseIds] = useState<number[]>(preselectedCaseIds);
  const [releaseReason, setReleaseReason] = useState('');
  const [lastFeedback, setLastFeedback] = useState('');
  const [remarks, setRemarks] = useState('');

  // Employee clarification resubmit form
  const [resubmitId, setResubmitId] = useState<number | null>(null);
  const [resubmitReason, setResubmitReason] = useState('');
  const [resubmitFeedback, setResubmitFeedback] = useState('');
  const [resubmitRemarks, setResubmitRemarks] = useState('');

  // Management review remarks per request
  const [reviewRemarksMap, setReviewRemarksMap] = useState<Record<number, string>>({});

  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);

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
        if (poolPrevExecId) poolQs.set('previousOwnerId', poolPrevExecId);
        if (poolMinPos) poolQs.set('minPos', poolMinPos);
        if (poolMaxPos) poolQs.set('maxPos', poolMaxPos);
        if (poolDateFrom) poolQs.set('dateFrom', poolDateFrom);
        if (poolDateTo) poolQs.set('dateTo', poolDateTo);
        const poolRes = await apiFetch<{
          rows: ReadyPoolRow[];
          totalPosPaise: number;
          facets: {
            buckets: string[];
            cities: string[];
            reasons: string[];
            previousExecutives?: Array<{ id: number; name: string }>;
          };
        }>(`/api/v1/releases/ready-pool?${poolQs.toString()}`);
        setPoolRows(poolRes.rows);
        setPoolPosPaise(poolRes.totalPosPaise);
        setPoolFacets({
          buckets: poolRes.facets.buckets || [],
          cities: poolRes.facets.cities || [],
          reasons: poolRes.facets.reasons || [],
          previousExecutives: poolRes.facets.previousExecutives || [],
        });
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
  }, [
    selectedClientId,
    statusFilter,
    poolCity,
    poolBucket,
    poolReason,
    poolPrevExecId,
    poolMinPos,
    poolMaxPos,
    poolDateFrom,
    poolDateTo,
    isMgmt,
  ]);

  const handleSubmitRelease = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    if (chosenCaseIds.length === 0) {
      setError('Select at least one active case.');
      return;
    }
    if (!releaseReason || !lastFeedback.trim() || !remarks.trim()) {
      setError('Release reason, last feedback, and remarks are required.');
      return;
    }
    const chosenPos = myActiveCases
      .filter((c) => chosenCaseIds.includes(c.id))
      .reduce((acc, c) => acc + c.principal_outstanding_paise, 0);

    setConfirmError(null);
    setPendingConfirm({
      title: 'Confirm Case Release Submission',
      summary:
        'Case ownership stays with you while the request is in Review. Management approval moves the cases to the Ready-to-Assign pool.',
      details: [
        { label: 'Cases Selected', value: `${chosenCaseIds.length}` },
        { label: 'Combined POS', value: formatPaise(chosenPos) },
        { label: 'Release Reason', value: releaseReason },
      ],
      confirmLabel: 'Submit Release Request',
      confirmTone: 'amber',
      showRemarks: true,
      requireRemarks: true,
      remarksLabel: 'Justification Remarks',
      initialRemarks: remarks.trim(),
      onExecute: async (finalRemarks) => {
        await apiFetch('/api/v1/releases', {
          method: 'POST',
          body: JSON.stringify({
            caseIds: chosenCaseIds,
            releaseReason,
            lastFeedback: lastFeedback.trim(),
            remarks: finalRemarks,
          }),
        });
        setMessage(`Submitted ${chosenCaseIds.length} case(s) for Management release approval.`);
        setChosenCaseIds([]);
        setLastFeedback('');
        setRemarks('');
        onClearPreselection?.();
        await loadAll();
      },
    });
  };

  const openResubmitEditor = (rr: ReleaseRequestRow) => {
    setResubmitId(rr.id);
    setResubmitReason(rr.release_reason);
    setResubmitFeedback(rr.last_feedback);
    setResubmitRemarks(rr.remarks);
    setError(null);
    setMessage(null);
  };

  const handleConfirmResubmit = (rr: ReleaseRequestRow) => {
    if (!resubmitReason || !resubmitFeedback.trim() || !resubmitRemarks.trim()) {
      setError('Release reason, updated feedback, and remarks are required to resubmit.');
      return;
    }
    setConfirmError(null);
    setPendingConfirm({
      title: 'Resubmit Release Clarification',
      summary: `Re-open release request for ${rr.agreement_id} (${rr.customer_name}) back into Management review queue?`,
      details: [
        { label: 'Agreement ID', value: rr.agreement_id },
        { label: 'Updated Reason', value: resubmitReason },
        { label: 'Updated Feedback', value: resubmitFeedback.trim() },
      ],
      confirmLabel: 'Resubmit Request',
      confirmTone: 'primary',
      showRemarks: true,
      requireRemarks: true,
      remarksLabel: 'Clarification Remarks',
      initialRemarks: resubmitRemarks.trim(),
      onExecute: async (finalRemarks) => {
        await apiFetch(`/api/v1/releases/${rr.id}/resubmit`, {
          method: 'POST',
          body: JSON.stringify({
            releaseReason: resubmitReason,
            lastFeedback: resubmitFeedback.trim(),
            remarks: finalRemarks,
          }),
        });
        setResubmitId(null);
        setMessage(`Clarification resubmitted for ${rr.agreement_id}. Status returned to PENDING.`);
        await loadAll();
      },
    });
  };

  const openReviewConfirm = (
    rr: ReleaseRequestRow,
    decision: 'APPROVE' | 'REJECT' | 'CLARIFICATION_REQUESTED'
  ) => {
    const labelMap = {
      APPROVE: 'Approve Release to Pool',
      REJECT: 'Reject Release Request',
      CLARIFICATION_REQUESTED: 'Return for Clarification',
    };
    const toneMap: Record<typeof decision, 'emerald' | 'danger' | 'amber'> = {
      APPROVE: 'emerald',
      REJECT: 'danger',
      CLARIFICATION_REQUESTED: 'amber',
    };
    const summaryMap = {
      APPROVE: `Approving releases ${rr.agreement_id} from ${rr.employee_name} and places it into the Ready-to-Assign Pool.`,
      REJECT: `Rejecting returns ${rr.agreement_id} back to Active status under ${rr.employee_name}.`,
      CLARIFICATION_REQUESTED: `Returning ${rr.agreement_id} to ${rr.employee_name} in Active status with a clarification request.`,
    };

    setConfirmError(null);
    setPendingConfirm({
      title: labelMap[decision],
      summary: summaryMap[decision],
      details: [
        { label: 'Agreement ID', value: rr.agreement_id },
        { label: 'Customer', value: rr.customer_name },
        { label: 'Executive', value: rr.employee_name },
        { label: 'POS', value: formatPaise(rr.principal_outstanding_paise) },
      ],
      confirmLabel: labelMap[decision],
      confirmTone: toneMap[decision],
      showRemarks: true,
      requireRemarks: decision !== 'APPROVE',
      remarksLabel: decision === 'CLARIFICATION_REQUESTED' ? 'Clarification Required' : 'Review Remarks',
      initialRemarks: reviewRemarksMap[rr.id] || '',
      onExecute: async (finalRemarks) => {
        await apiFetch(`/api/v1/releases/${rr.id}/review`, {
          method: 'POST',
          body: JSON.stringify({
            decision,
            reviewRemarks: finalRemarks,
          }),
        });
        setMessage(`Release request #${rr.id} marked ${decision}.`);
        await loadAll();
      },
    });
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
    const totalChosenPos = chosen.reduce((acc, c) => acc + c.principal_outstanding_paise, 0);

    setConfirmError(null);
    setPendingConfirm({
      title: 'Send Pool Cases to Smart Allocation Engine',
      summary:
        'Selected Ready-to-Assign cases will be pre-loaded into the Smart Allocation Engine for algorithm selection, preview, and atomic commit.',
      details: [
        { label: 'Client', value: chosen[0].client_name },
        { label: 'Selected Cases', value: `${chosen.length}` },
        { label: 'Selected POS', value: formatPaise(totalChosenPos) },
      ],
      confirmLabel: 'Open Smart Allocation Engine',
      confirmTone: 'primary',
      showRemarks: false,
      onExecute: async () => {
        onSendToAllocation(selectedPoolIds, targetClientId);
      },
    });
  };

  const resetPoolFilters = () => {
    setPoolCity('');
    setPoolBucket('');
    setPoolReason('');
    setPoolPrevExecId('');
    setPoolMinPos('');
    setPoolMaxPos('');
    setPoolDateFrom('');
    setPoolDateTo('');
  };

  const executeConfirm = async (finalRemarks: string) => {
    if (!pendingConfirm) return;
    setBusy(true);
    setConfirmError(null);
    try {
      await pendingConfirm.onExecute(finalRemarks);
      setPendingConfirm(null);
    } catch (err) {
      setConfirmError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusy(false);
    }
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
          <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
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
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Previous Executive</label>
                <select
                  value={poolPrevExecId}
                  onChange={(e) => setPoolPrevExecId(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
                >
                  <option value="">All Previous Owners</option>
                  {poolFacets.previousExecutives.map((ex) => (
                    <option key={ex.id} value={ex.id}>
                      {ex.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Min POS (INR)</label>
                <input
                  type="number"
                  value={poolMinPos}
                  onChange={(e) => setPoolMinPos(e.target.value)}
                  placeholder="0"
                  className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Max POS (INR)</label>
                <input
                  type="number"
                  value={poolMaxPos}
                  onChange={(e) => setPoolMaxPos(e.target.value)}
                  placeholder="Any"
                  className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Released From</label>
                <input
                  type="date"
                  value={poolDateFrom}
                  onChange={(e) => setPoolDateFrom(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Released To</label>
                <input
                  type="date"
                  value={poolDateTo}
                  onChange={(e) => setPoolDateTo(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md"
                />
              </div>
            </div>

            <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
              <div>
                Pool Totals: <strong className="font-mono tabular-nums text-slate-900">{formatNumber(poolRows.length)}</strong>{' '}
                cases · <strong className="font-mono tabular-nums text-slate-900">{formatPaise(poolPosPaise)}</strong>
              </div>
              <button
                type="button"
                onClick={resetPoolFilters}
                className="px-2.5 py-1 text-xs text-slate-700 border border-slate-300 hover:bg-slate-50 rounded cursor-pointer whitespace-nowrap"
              >
                Reset Pool Filters
              </button>
            </div>
          </div>

          {selectedPoolIds.length > 0 && (
            <div className="bg-blue-50 border border-blue-200 rounded-lg px-4 py-3 flex items-center justify-between gap-3">
              <div className="text-xs font-medium text-blue-900">
                {selectedPoolIds.length} Ready-to-Assign case(s) selected for shuffle redistribution
              </div>
              <button
                onClick={handleShuffleSelected}
                className="px-3.5 py-1.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium rounded-md flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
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
                          <div className="text-slate-500 font-mono tabular-nums">
                            {r.previous_assignment_date ? formatIstDateTime(r.previous_assignment_date) : '—'}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-xs">
                          <div className="text-slate-800">{r.release_reason || 'Approved Release'}</div>
                          <div className="text-slate-500 font-mono tabular-nums">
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
                          <span className="font-mono tabular-nums text-slate-600 shrink-0">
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
                  className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold rounded-lg flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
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
              requests.map((rr) => {
                const isEditingClarification = resubmitId === rr.id;
                return (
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
                                : rr.status === 'CLARIFICATION_REQUESTED'
                                  ? 'text-amber-800'
                                  : 'text-red-700'
                          }
                        >
                          {rr.status}
                        </span>
                        <span className="text-slate-400 ml-2 font-mono font-normal tabular-nums">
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
                        <div className="font-mono tabular-nums font-semibold text-slate-900 mt-0.5">
                          {formatPaise(rr.principal_outstanding_paise)}
                        </div>
                        <div className="text-slate-500 font-mono tabular-nums">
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
                      <div className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-md p-2.5">
                        <span className="font-semibold">Management Review ({rr.reviewed_by_name}):</span>{' '}
                        {rr.review_remarks}
                      </div>
                    )}

                    {/* Employee Resubmit Clarification Action & Inline Form */}
                    {!isMgmt && rr.status === 'CLARIFICATION_REQUESTED' && (
                      <div className="pt-2 border-t border-slate-100 space-y-3">
                        {!isEditingClarification ? (
                          <div className="flex justify-end">
                            <button
                              type="button"
                              onClick={() => openResubmitEditor(rr)}
                              className="px-3 py-1.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium rounded-md flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              <span>Resubmit Clarification</span>
                            </button>
                          </div>
                        ) : (
                          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-3">
                            <div className="text-xs font-semibold text-slate-800">
                              Update Release Details &amp; Resubmit to Management
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                              <div>
                                <label className="block text-slate-600 mb-1">Release Reason *</label>
                                <select
                                  value={resubmitReason}
                                  onChange={(e) => setResubmitReason(e.target.value)}
                                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                                >
                                  {reasons.map((r) => (
                                    <option key={r} value={r}>
                                      {r}
                                    </option>
                                  ))}
                                </select>
                              </div>
                              <div>
                                <label className="block text-slate-600 mb-1">Updated Feedback *</label>
                                <input
                                  type="text"
                                  value={resubmitFeedback}
                                  onChange={(e) => setResubmitFeedback(e.target.value)}
                                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                                />
                              </div>
                              <div className="sm:col-span-2">
                                <label className="block text-slate-600 mb-1">Clarification Remarks *</label>
                                <textarea
                                  rows={2}
                                  value={resubmitRemarks}
                                  onChange={(e) => setResubmitRemarks(e.target.value)}
                                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                                />
                              </div>
                            </div>
                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setResubmitId(null)}
                                className="px-3 py-1.5 text-xs text-slate-600 border border-slate-300 bg-white rounded-md cursor-pointer"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleConfirmResubmit(rr)}
                                className="px-3.5 py-1.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium rounded-md flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                              >
                                <Send className="w-3.5 h-3.5" />
                                <span>Resubmit Clarification</span>
                              </button>
                            </div>
                          </div>
                        )}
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
                            onClick={() => openReviewConfirm(rr, 'APPROVE')}
                            disabled={busy}
                            className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium rounded-md flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Approve</span>
                          </button>
                          <button
                            onClick={() => openReviewConfirm(rr, 'CLARIFICATION_REQUESTED')}
                            disabled={busy}
                            className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-medium rounded-md flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                          >
                            <MessageSquareWarning className="w-3.5 h-3.5" />
                            <span>Clarify</span>
                          </button>
                          <button
                            onClick={() => openReviewConfirm(rr, 'REJECT')}
                            disabled={busy}
                            className="px-3 py-1.5 bg-red-700 hover:bg-red-800 text-white text-xs font-medium rounded-md flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            <span>Reject</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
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
              className="px-3.5 py-1.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium rounded-md flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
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

      <ConfirmActionModal
        open={Boolean(pendingConfirm)}
        title={pendingConfirm?.title || ''}
        summary={pendingConfirm?.summary || ''}
        details={pendingConfirm?.details || []}
        confirmLabel={pendingConfirm?.confirmLabel}
        confirmTone={pendingConfirm?.confirmTone || 'primary'}
        showRemarks={pendingConfirm?.showRemarks ?? false}
        requireRemarks={pendingConfirm?.requireRemarks ?? false}
        remarksLabel={pendingConfirm?.remarksLabel}
        initialRemarks={pendingConfirm?.initialRemarks || ''}
        busy={busy}
        error={confirmError}
        onConfirm={executeConfirm}
        onCancel={() => {
          if (!busy) {
            setPendingConfirm(null);
            setConfirmError(null);
          }
        }}
      />
    </div>
  );
};
