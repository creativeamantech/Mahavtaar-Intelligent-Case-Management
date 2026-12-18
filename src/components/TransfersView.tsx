import React, { useEffect, useState } from 'react';
import { ArrowLeftRight, CheckCircle2, XCircle, Send, RefreshCw } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatIstDateTime, formatPaise } from '../lib/format';
import { ConfirmActionModal, type ConfirmActionDetail } from './ConfirmActionModal';
import type { AuthUser, CaseRecord } from '../types';

interface TransfersViewProps {
  user: AuthUser;
  selectedClientId: number | null;
  preselectedCaseIds?: number[];
  onClearPreselection?: () => void;
}

interface TransferItem {
  id: number;
  agreement_id: string;
  customer_name: string;
  city: string | null;
  bucket: string | null;
  principal_outstanding_paise: number;
}

interface TransferRow {
  id: number;
  batch_ref: string;
  client_id: number;
  client_name: string;
  requesting_employee_id: number;
  requesting_employee_name: string;
  receiving_employee_id: number;
  receiving_employee_name: string;
  status: string;
  reason: string;
  requested_at: string;
  accepted_at: string | null;
  approved_at: string | null;
  final_ownership_at: string | null;
  cases: TransferItem[];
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

export const TransfersView: React.FC<TransfersViewProps> = ({
  user,
  selectedClientId,
  preselectedCaseIds = [],
  onClearPreselection,
}) => {
  const isMgmt = user.role_code === 'MANAGEMENT';

  const [transfers, setTransfers] = useState<TransferRow[]>([]);
  const [executives, setExecutives] = useState<Array<{ id: number; name: string; city?: string }>>([]);
  const [availableCases, setAvailableCases] = useState<CaseRecord[]>([]);
  const [chosenCaseIds, setChosenCaseIds] = useState<number[]>(preselectedCaseIds);
  const [receivingEmployeeId, setReceivingEmployeeId] = useState('');
  const [reason, setReason] = useState('');
  const [overrideCapacity, setOverrideCapacity] = useState(false);

  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (preselectedCaseIds.length > 0) {
      setChosenCaseIds(preselectedCaseIds);
    }
  }, [preselectedCaseIds]);

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = selectedClientId ? `?clientId=${selectedClientId}` : '';
      const caseQs = new URLSearchParams({ caseStatus: 'Active', pageSize: '100' });
      if (selectedClientId) caseQs.set('clientId', String(selectedClientId));

      const [trRes, exRes, cRes] = await Promise.all([
        apiFetch<{ transfers: TransferRow[] }>(`/api/v1/transfers${qs}`),
        apiFetch<{ executives: Array<{ id: number; name: string; city?: string }> }>(
          `/api/v1/users/executives${qs}`
        ),
        apiFetch<{ rows: CaseRecord[] }>(`/api/v1/cases?${caseQs.toString()}`),
      ]);
      setTransfers(trRes.transfers);
      setExecutives(exRes.executives.filter((e) => e.id !== user.id));
      setAvailableCases(cRes.rows);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load transfers.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [selectedClientId]);

  const handleSubmitTransferOrReassign = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    if (chosenCaseIds.length === 0 || !receivingEmployeeId) {
      setError('Select cases and a receiving executive.');
      return;
    }

    const receiver = executives.find((ex) => String(ex.id) === String(receivingEmployeeId));
    const chosenPos = availableCases
      .filter((c) => chosenCaseIds.includes(c.id))
      .reduce((acc, c) => acc + c.principal_outstanding_paise, 0);

    setConfirmError(null);
    setPendingConfirm({
      title: isMgmt ? 'Confirm Direct Management Reassignment' : 'Confirm Case Transfer Request',
      summary: isMgmt
        ? 'Ownership will switch immediately to the receiving executive while preserving all prior ownership history.'
        : 'Ownership remains unchanged until the receiving executive accepts AND Management approves.',
      details: [
        { label: 'Cases Selected', value: `${chosenCaseIds.length}` },
        { label: 'Combined POS', value: formatPaise(chosenPos) },
        { label: 'Receiving Executive', value: receiver?.name || `#${receivingEmployeeId}` },
      ],
      confirmLabel: isMgmt ? 'Reassign Ownership' : 'Submit Transfer Request',
      confirmTone: 'primary',
      showRemarks: true,
      requireRemarks: true,
      remarksLabel: 'Reason / Audit Note',
      initialRemarks: reason.trim() || (isMgmt ? 'Management Direct Reassignment' : ''),
      onExecute: async (finalReason) => {
        if (isMgmt) {
          await apiFetch('/api/v1/transfers/direct-reassign', {
            method: 'POST',
            body: JSON.stringify({
              caseIds: chosenCaseIds,
              receivingEmployeeId: Number(receivingEmployeeId),
              reason: finalReason,
              overrideCapacity,
            }),
          });
          setMessage(
            `Directly reassigned ${chosenCaseIds.length} case(s) with historical ownership preserved.`
          );
        } else {
          await apiFetch('/api/v1/transfers', {
            method: 'POST',
            body: JSON.stringify({
              caseIds: chosenCaseIds,
              receivingEmployeeId: Number(receivingEmployeeId),
              reason: finalReason,
            }),
          });
          setMessage(
            `Transfer request submitted for ${chosenCaseIds.length} case(s). Awaiting recipient acceptance and Management approval.`
          );
        }
        setChosenCaseIds([]);
        setReason('');
        setOverrideCapacity(false);
        onClearPreselection?.();
        await loadData();
      },
    });
  };

  const openRecipientRespondConfirm = (tr: TransferRow, decision: 'ACCEPT' | 'REJECT') => {
    const totalPos = tr.cases.reduce((acc, c) => acc + Number(c.principal_outstanding_paise || 0), 0);
    setConfirmError(null);
    setPendingConfirm({
      title: decision === 'ACCEPT' ? 'Accept Incoming Transfer Batch' : 'Decline Transfer Batch',
      summary:
        decision === 'ACCEPT'
          ? 'Accepting queues this batch for final Management approval before ownership transfers to you.'
          : 'Declining cancels the transfer request and leaves all cases with the requesting executive.',
      details: [
        { label: 'Batch Ref', value: tr.batch_ref },
        { label: 'From Executive', value: tr.requesting_employee_name },
        { label: 'Scope', value: `${tr.cases.length} case(s) · ${formatPaise(totalPos)}` },
      ],
      confirmLabel: decision === 'ACCEPT' ? 'Accept Transfer' : 'Decline Transfer',
      confirmTone: decision === 'ACCEPT' ? 'primary' : 'danger',
      showRemarks: false,
      onExecute: async () => {
        await apiFetch(`/api/v1/transfers/${tr.id}/respond`, {
          method: 'POST',
          body: JSON.stringify({ decision }),
        });
        setMessage(
          decision === 'ACCEPT'
            ? 'Transfer accepted. Queued for final Management approval.'
            : 'Transfer declined.'
        );
        await loadData();
      },
    });
  };

  const openMgmtApproveConfirm = (tr: TransferRow, decision: 'APPROVE' | 'REJECT', forceOverride = false) => {
    const totalPos = tr.cases.reduce((acc, c) => acc + Number(c.principal_outstanding_paise || 0), 0);
    setConfirmError(null);
    setPendingConfirm({
      title:
        decision === 'APPROVE'
          ? 'Approve Transfer & Switch Ownership'
          : 'Reject Accepted Transfer Request',
      summary:
        decision === 'APPROVE'
          ? forceOverride
            ? 'Closes existing ownership intervals and atomically switches all cases to the receiving executive with Management Capacity Override.'
            : 'Closes existing ownership intervals and atomically switches all cases in this batch to the receiving executive.'
          : 'Rejects this transfer batch and keeps current case ownership unchanged.',
      details: [
        { label: 'Batch Ref', value: tr.batch_ref },
        { label: 'Route', value: `${tr.requesting_employee_name} -> ${tr.receiving_employee_name}` },
        { label: 'Scope', value: `${tr.cases.length} case(s) · ${formatPaise(totalPos)}` },
      ],
      confirmLabel: decision === 'APPROVE' ? 'Approve & Switch Ownership' : 'Reject Transfer',
      confirmTone: decision === 'APPROVE' ? 'emerald' : 'danger',
      showRemarks: false,
      onExecute: async () => {
        await apiFetch(`/api/v1/transfers/${tr.id}/approve`, {
          method: 'POST',
          body: JSON.stringify({ decision, overrideCapacity: forceOverride }),
        });
        setMessage(
          decision === 'APPROVE'
            ? 'Transfer approved. Case ownership atomically switched.'
            : 'Transfer rejected by Management.'
        );
        await loadData();
      },
    });
  };

  const openCancelConfirm = (tr: TransferRow) => {
    setConfirmError(null);
    setPendingConfirm({
      title: 'Cancel Transfer Request',
      summary: 'Cancels this pending transfer request and leaves all cases with the current owner.',
      details: [
        { label: 'Batch Ref', value: tr.batch_ref },
        { label: 'Cases', value: String(tr.cases.length) },
      ],
      confirmLabel: 'Cancel Request',
      confirmTone: 'amber',
      showRemarks: false,
      onExecute: async () => {
        await apiFetch(`/api/v1/transfers/${tr.id}/cancel`, { method: 'POST' });
        setMessage(`Transfer request ${tr.batch_ref} cancelled.`);
        await loadData();
      },
    });
  };

  const executeConfirm = async (finalRemarks: string) => {
    if (!pendingConfirm) return;
    setBusy(true);
    setConfirmError(null);
    try {
      await pendingConfirm.onExecute(finalRemarks);
      setPendingConfirm(null);
    } catch (err) {
      setConfirmError(err instanceof Error ? err.message : 'Transfer action failed.');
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

      {/* Request Transfer (Employee) OR Direct Reassignment (Management) */}
      <form
        onSubmit={handleSubmitTransferOrReassign}
        className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              {isMgmt ? 'Direct Management Reassignment' : 'Request Case Transfer to Colleague'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {isMgmt
                ? 'Management can directly reassign active cases without recipient acceptance. Closed ownership intervals remain preserved.'
                : 'Batch transfers are atomic and require recipient acceptance plus Management approval before ownership switches.'}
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

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1.5">
              Select Active Cases ({chosenCaseIds.length} selected)
            </label>
            <div className="border border-slate-300 rounded-lg max-h-48 overflow-y-auto divide-y divide-slate-100">
              {availableCases.length === 0 ? (
                <div className="p-3 text-xs text-slate-500">No Active cases available.</div>
              ) : (
                availableCases.map((c) => (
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
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Receiving Executive *
              </label>
              <select
                required
                value={receivingEmployeeId}
                onChange={(e) => setReceivingEmployeeId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">Select Executive</option>
                {executives.map((ex) => (
                  <option key={ex.id} value={ex.id}>
                    {ex.name} {ex.city ? `(${ex.city})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Reason / Audit Note *
              </label>
              <textarea
                rows={3}
                required
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Explain why these cases should transfer..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </div>

            {isMgmt && (
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={overrideCapacity}
                  onChange={(e) => setOverrideCapacity(e.target.checked)}
                />
                <span>Override executive capacity limit (Management authorization)</span>
              </label>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Send className="w-3.5 h-3.5" />
                <span>
                  {busy
                    ? 'Processing...'
                    : isMgmt
                      ? 'Confirm Direct Reassignment'
                      : 'Submit Transfer Request'}
                </span>
              </button>
            </div>
          </div>
        </div>
      </form>

      {/* Transfer Requests Ledger */}
      <div className="space-y-3">
        <h3 className="text-sm font-semibold text-slate-900">
          Transfer Requests &amp; Acceptance Workflow
        </h3>
        {loading ? (
          <div className="bg-white border border-slate-200 rounded-lg p-6 text-center text-xs text-slate-500">
            Loading transfer batches...
          </div>
        ) : transfers.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-xs text-slate-500">
            No transfer requests recorded under this client scope.
          </div>
        ) : (
          transfers.map((tr) => {
            const isRecipient = tr.receiving_employee_id === user.id;
            const totalPos = tr.cases.reduce(
              (acc, c) => acc + Number(c.principal_outstanding_paise || 0),
              0
            );
            return (
              <div key={tr.id} className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                  <div className="flex items-center gap-2 flex-wrap text-sm">
                    <ArrowLeftRight className="w-4 h-4 text-slate-400" />
                    <span className="font-mono font-bold text-slate-900">{tr.batch_ref}</span>
                    <span className="text-slate-600 text-xs">{tr.client_name}</span>
                  </div>
                  <div className="text-xs font-semibold">
                    <span
                      className={
                        tr.status === 'COMPLETED'
                          ? 'text-emerald-700'
                          : tr.status === 'REJECTED'
                            ? 'text-red-700'
                            : tr.status === 'ACCEPTED'
                              ? 'text-blue-700'
                              : 'text-amber-700'
                      }
                    >
                      {tr.status}
                    </span>
                    <span className="text-slate-400 font-mono font-normal tabular-nums ml-2">
                      {formatIstDateTime(tr.requested_at)}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div>
                    <div className="text-slate-500">From → To</div>
                    <div className="font-semibold text-slate-900 mt-0.5">
                      {tr.requesting_employee_name} → {tr.receiving_employee_name}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Batch Scope</div>
                    <div className="font-mono tabular-nums font-semibold text-slate-900 mt-0.5">
                      {tr.cases.length} case(s) · {formatPaise(totalPos)}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Timestamps</div>
                    <div className="font-mono tabular-nums text-slate-700 mt-0.5">
                      {tr.accepted_at ? `Accepted ${formatIstDateTime(tr.accepted_at)}` : 'Awaiting Acceptance'}
                      {tr.final_ownership_at ? ` · Switched ${formatIstDateTime(tr.final_ownership_at)}` : ''}
                    </div>
                  </div>
                </div>

                <div className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-md p-2.5">
                  <span className="font-semibold">Reason:</span> {tr.reason}
                </div>

                <div className="flex flex-wrap gap-2 text-xs font-mono text-slate-700">
                  {tr.cases.map((c) => (
                    <span key={c.id} className="px-2 py-1 bg-slate-100 border border-slate-200 rounded">
                      {c.agreement_id} ({c.customer_name})
                    </span>
                  ))}
                </div>

                {/* Recipient Accept/Reject */}
                {tr.status === 'PENDING_ACCEPTANCE' && (isRecipient || isMgmt) && (
                  <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2">
                    <button
                      onClick={() => openRecipientRespondConfirm(tr, 'ACCEPT')}
                      disabled={busy}
                      className="px-3 py-1.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium rounded-md flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Accept Transfer</span>
                    </button>
                    <button
                      onClick={() => openRecipientRespondConfirm(tr, 'REJECT')}
                      disabled={busy}
                      className="px-3 py-1.5 bg-red-700 hover:bg-red-800 text-white text-xs font-medium rounded-md flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      <span>Decline</span>
                    </button>
                  </div>
                )}

                {/* Management Final Approval */}
                {isMgmt && tr.status === 'ACCEPTED' && (
                  <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-end gap-2">
                    <button
                      onClick={() => openMgmtApproveConfirm(tr, 'APPROVE', false)}
                      disabled={busy}
                      className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium rounded-md flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Approve &amp; Switch Ownership</span>
                    </button>
                    <button
                      onClick={() => openMgmtApproveConfirm(tr, 'APPROVE', true)}
                      disabled={busy}
                      className="px-3 py-1.5 bg-amber-700 hover:bg-amber-800 text-white text-xs font-medium rounded-md cursor-pointer whitespace-nowrap shrink-0"
                    >
                      Approve w/ Capacity Override
                    </button>
                    <button
                      onClick={() => openMgmtApproveConfirm(tr, 'REJECT')}
                      disabled={busy}
                      className="px-3 py-1.5 bg-red-700 hover:bg-red-800 text-white text-xs font-medium rounded-md flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      <span>Reject Transfer</span>
                    </button>
                  </div>
                )}

                {/* Cancel Request (Requester or Management on Pending/Accepted) */}
                {(tr.requesting_employee_id === user.id || isMgmt) &&
                  (tr.status === 'PENDING_ACCEPTANCE' || tr.status === 'ACCEPTED') && (
                    <div className="pt-2 border-t border-slate-100 flex justify-end">
                      <button
                        onClick={() => openCancelConfirm(tr)}
                        disabled={busy}
                        className="px-3 py-1 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
                      >
                        Cancel Request
                      </button>
                    </div>
                  )}
              </div>
            );
          })
        )}
      </div>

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
