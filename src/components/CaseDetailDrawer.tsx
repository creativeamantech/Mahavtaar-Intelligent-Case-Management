import React, { useEffect, useState } from 'react';
import { X, Clock, MessageSquare, FileText, Send } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatIstDateTime, formatPaise } from '../lib/format';
import type { CaseRecord } from '../types';

interface CaseDetailDrawerProps {
  caseId: number | null;
  onClose: () => void;
  onUpdated: () => void;
}

interface CaseDetailPayload {
  caseRecord: CaseRecord;
  ownershipHistory: Array<{
    id: number;
    owner_name: string;
    owner_email: string;
    assigned_at: string;
    released_at: string | null;
    assignment_type: string;
    assigned_by_name: string | null;
    assignment_batch_id: number | null;
    release_reference: string | null;
  }>;
  attributesHistory: Array<{
    id: number;
    attribute_name: string;
    old_value: string | null;
    new_value: string | null;
    effective_from: string;
    changed_by_name: string | null;
    import_batch_id: number | null;
  }>;
  statusHistory: Array<{
    id: number;
    old_status: string | null;
    new_status: string;
    reason: string | null;
    changed_by_name: string | null;
    created_at: string;
  }>;
  feedback: Array<{
    id: number;
    user_name: string;
    user_role: string;
    feedback_type: string;
    contact_status: string | null;
    remarks: string;
    next_follow_up_at: string | null;
    created_at: string;
  }>;
  paymentHistory: Array<{
    id: number;
    source_reference: string;
    amount_paise: number;
    payment_type: string;
    actual_payment_at: string;
    decision: string;
    attribution_status: string;
    attributed_owner_name: string | null;
  }>;
}

export const CaseDetailDrawer: React.FC<CaseDetailDrawerProps> = ({
  caseId,
  onClose,
  onUpdated,
}) => {
  const [detail, setDetail] = useState<CaseDetailPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'ownership' | 'payments' | 'feedback' | 'attributes'>('ownership');

  const [feedbackType, setFeedbackType] = useState('Call Follow-Up');
  const [contactStatus, setContactStatus] = useState('Contacted');
  const [remarks, setRemarks] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const fetchDetail = async (id: number) => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<CaseDetailPayload>(`/api/v1/cases/${id}`);
      setDetail(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load case record.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (caseId !== null) {
      fetchDetail(caseId);
    } else {
      setDetail(null);
    }
  }, [caseId]);

  if (caseId === null) return null;

  const handleSubmitFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!remarks.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await apiFetch(`/api/v1/cases/${caseId}/feedback`, {
        method: 'POST',
        body: JSON.stringify({
          feedback_type: feedbackType,
          contact_status: contactStatus,
          remarks: remarks.trim(),
        }),
      });
      setRemarks('');
      await fetchDetail(caseId);
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record feedback.');
    } finally {
      setSubmitting(false);
    }
  };

  const c = detail?.caseRecord;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="fixed inset-0 bg-slate-900/40" onClick={onClose} />
      <div className="relative z-10 w-full max-w-xl bg-white h-full border-l border-slate-200 flex flex-col">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs text-slate-500">
              {c ? `${c.client_name} · Agreement Ledger` : 'Loading Case...'}
            </div>
            <h2 className="text-base font-bold text-slate-900 font-mono truncate">
              {c ? c.agreement_id : `#${caseId}`}
            </h2>
          </div>
          <button
            aria-label="Close case details"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {error && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm">
              {error}
            </div>
          )}

          {loading && !detail ? (
            <div className="space-y-3">
              <div className="h-28 bg-slate-100 rounded-lg animate-pulse" />
              <div className="h-44 bg-slate-100 rounded-lg animate-pulse" />
            </div>
          ) : c ? (
            <>
              {/* Master Case Summary Grid */}
              <div className="border border-slate-200 rounded-lg p-4 bg-slate-50/60">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-slate-900">{c.customer_name}</div>
                    <div className="text-xs text-slate-600 mt-0.5 font-mono">
                      {c.mobile_number || 'No mobile'} · {c.city || 'No city'} · Bucket {c.bucket || '—'}
                    </div>
                  </div>
                  <div className="text-right text-xs font-medium text-slate-800">
                    <div>{c.case_status}</div>
                    <div className="text-slate-500 mt-0.5">{c.settlement_status}</div>
                  </div>
                </div>

                <div className="mt-4 pt-3 border-t border-slate-200 grid grid-cols-3 gap-3 text-xs">
                  <div>
                    <div className="text-slate-500">POS</div>
                    <div className="mt-0.5 font-semibold text-slate-900 font-mono tabular-nums">
                      {formatPaise(c.principal_outstanding_paise)}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">EMI</div>
                    <div className="mt-0.5 font-semibold text-slate-900 font-mono tabular-nums">
                      {formatPaise(c.emi_amount_paise)}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Foreclosure</div>
                    <div className="mt-0.5 font-semibold text-slate-900 font-mono tabular-nums">
                      {formatPaise(c.approximate_foreclosure_amount_paise)}
                    </div>
                  </div>
                </div>

                <div className="mt-3 pt-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
                  <span>
                    Current Owner:{' '}
                    <strong className="text-slate-900">{c.owner_name || 'Unassigned'}</strong>
                  </span>
                  <span className="font-mono">Age: {c.case_age_days}d · v{c.version}</span>
                </div>
              </div>

              {/* Drawer Navigation Tabs */}
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs font-medium overflow-x-auto">
                <button
                  onClick={() => setTab('ownership')}
                  className={`flex-1 py-1.5 px-2 rounded-md flex items-center justify-center gap-1 transition-colors whitespace-nowrap cursor-pointer ${
                    tab === 'ownership' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Clock className="w-3.5 h-3.5" />
                  <span>Ownership ({detail.ownershipHistory.length})</span>
                </button>
                <button
                  onClick={() => setTab('payments')}
                  className={`flex-1 py-1.5 px-2 rounded-md flex items-center justify-center gap-1 transition-colors whitespace-nowrap cursor-pointer ${
                    tab === 'payments' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <span>Payments ({detail.paymentHistory?.length || 0})</span>
                </button>
                <button
                  onClick={() => setTab('feedback')}
                  className={`flex-1 py-1.5 px-2 rounded-md flex items-center justify-center gap-1 transition-colors whitespace-nowrap cursor-pointer ${
                    tab === 'feedback' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  <span>Feedback ({detail.feedback.length})</span>
                </button>
                <button
                  onClick={() => setTab('attributes')}
                  className={`flex-1 py-1.5 px-2 rounded-md flex items-center justify-center gap-1 transition-colors whitespace-nowrap cursor-pointer ${
                    tab === 'attributes' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Attributes ({detail.attributesHistory.length})</span>
                </button>
              </div>

              {tab === 'payments' && (
                <div className="space-y-2.5">
                  {(!detail.paymentHistory || detail.paymentHistory.length === 0) ? (
                    <div className="text-sm text-slate-500 py-6 text-center border border-dashed border-slate-200 rounded-lg">
                      No payment transactions recorded for this Agreement ID yet.
                    </div>
                  ) : (
                    detail.paymentHistory.map((pt) => (
                      <div key={pt.id} className="border border-slate-200 rounded-lg p-3 text-xs space-y-1">
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-semibold text-slate-900">{pt.source_reference}</span>
                          <span
                            className={`font-semibold ${
                              pt.decision === 'PAID'
                                ? 'text-emerald-700'
                                : pt.decision === 'REVERSED'
                                  ? 'text-red-700'
                                  : 'text-amber-700'
                            }`}
                          >
                            {pt.payment_type} · {pt.decision}
                          </span>
                        </div>
                        <div className="flex items-center justify-between font-mono text-slate-800">
                          <span className="font-semibold text-sm">{formatPaise(pt.amount_paise)}</span>
                          <span className="text-slate-500">{formatIstDateTime(pt.actual_payment_at)}</span>
                        </div>
                        <div className="text-slate-500">
                          Attributed Owner:{' '}
                          <strong className="text-slate-800">{pt.attributed_owner_name || 'Exception / Unattributed'}</strong>
                          {' · '}
                          {pt.attribution_status}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}

              {tab === 'ownership' && (
                <div className="space-y-2.5">
                  {detail.ownershipHistory.length === 0 ? (
                    <div className="text-sm text-slate-500 py-6 text-center border border-dashed border-slate-200 rounded-lg">
                      No ownership intervals recorded yet. Case is unassigned.
                    </div>
                  ) : (
                    detail.ownershipHistory.map((oh) => (
                      <div key={oh.id} className="border border-slate-200 rounded-lg p-3 text-xs space-y-1">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-slate-900 text-sm">{oh.owner_name}</span>
                          <span className={`font-medium ${oh.released_at ? 'text-slate-500' : 'text-emerald-700'}`}>
                            {oh.released_at ? 'Closed Interval' : 'Active Owner'}
                          </span>
                        </div>
                        <div className="font-mono text-slate-600">
                          [{formatIstDateTime(oh.assigned_at)} , {oh.released_at ? formatIstDateTime(oh.released_at) : 'OPEN'})
                        </div>
                        <div className="text-slate-500">
                          Method: {oh.assignment_type}
                          {oh.assignment_batch_id ? ` · Batch #${oh.assignment_batch_id}` : ''}
                          {oh.assigned_by_name ? ` · By ${oh.assigned_by_name}` : ''}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}

              {tab === 'feedback' && (
                <div className="space-y-4">
                  <form onSubmit={handleSubmitFeedback} className="border border-slate-200 rounded-lg p-3.5 space-y-3">
                    <div className="text-xs font-semibold text-slate-800">Record New Follow-Up Feedback</div>
                    <div className="grid grid-cols-2 gap-2.5">
                      <select
                        value={feedbackType}
                        onChange={(e) => setFeedbackType(e.target.value)}
                        className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        <option>Call Follow-Up</option>
                        <option>Field Visit</option>
                        <option>Promise to Pay</option>
                        <option>Dispute / Escalation</option>
                      </select>
                      <select
                        value={contactStatus}
                        onChange={(e) => setContactStatus(e.target.value)}
                        className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        <option>Contacted</option>
                        <option>Ringing / No Response</option>
                        <option>Switched Off</option>
                        <option>Wrong Number</option>
                        <option>Customer Shifted</option>
                      </select>
                    </div>
                    <textarea
                      rows={2}
                      required
                      value={remarks}
                      onChange={(e) => setRemarks(e.target.value)}
                      placeholder="Enter accurate customer response and next step..."
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                    <button
                      type="submit"
                      disabled={submitting}
                      className="px-3 py-1.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium rounded-md flex items-center gap-1.5 cursor-pointer"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>{submitting ? 'Saving...' : 'Log Feedback'}</span>
                    </button>
                  </form>

                  <div className="space-y-2.5">
                    {detail.feedback.length === 0 ? (
                      <div className="text-sm text-slate-500 py-5 text-center border border-dashed border-slate-200 rounded-lg">
                        No feedback logged yet.
                      </div>
                    ) : (
                      detail.feedback.map((fb) => (
                        <div key={fb.id} className="border border-slate-200 rounded-lg p-3 text-xs space-y-1">
                          <div className="flex items-center justify-between text-slate-500">
                            <span className="font-medium text-slate-800">
                              {fb.user_name} · {fb.feedback_type}
                              {fb.contact_status ? ` · ${fb.contact_status}` : ''}
                            </span>
                            <span className="font-mono">{formatIstDateTime(fb.created_at)}</span>
                          </div>
                          <p className="text-slate-700 text-sm">{fb.remarks}</p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}

              {tab === 'attributes' && (
                <div className="space-y-2.5">
                  {detail.attributesHistory.length === 0 ? (
                    <div className="text-sm text-slate-500 py-6 text-center border border-dashed border-slate-200 rounded-lg">
                      No attribute modifications since initial creation.
                    </div>
                  ) : (
                    detail.attributesHistory.map((ah) => (
                      <div key={ah.id} className="border border-slate-200 rounded-lg p-3 text-xs space-y-1">
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-semibold text-slate-800">{ah.attribute_name}</span>
                          <span className="font-mono text-slate-500">{formatIstDateTime(ah.effective_from)}</span>
                        </div>
                        <div className="text-slate-700 font-mono">
                          {ah.old_value ?? 'NULL'} → {ah.new_value ?? 'NULL'}
                        </div>
                        <div className="text-slate-500">
                          {ah.import_batch_id ? `Master Import #${ah.import_batch_id}` : 'System Update'}
                          {ah.changed_by_name ? ` · ${ah.changed_by_name}` : ''}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
};
