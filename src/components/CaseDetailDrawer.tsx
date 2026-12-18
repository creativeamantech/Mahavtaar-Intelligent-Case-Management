import React, { useEffect, useState } from 'react';
import {
  X,
  Clock,
  MessageSquare,
  FileText,
  Send,
  StickyNote,
  Paperclip,
  Download,
  Trash2,
  ShieldAlert,
  Edit3,
  History,
} from 'lucide-react';
import { apiFetch, downloadWithAuth } from '../lib/api';
import { formatIstDateTime, formatPaise } from '../lib/format';
import type { CaseRecord, UserRole } from '../types';
import { ConfirmActionModal } from './ConfirmActionModal';

interface CaseDetailDrawerProps {
  caseId: number | null;
  userRole: UserRole;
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
  settlementEvents?: Array<{
    id: number;
    old_settlement_status: string;
    new_settlement_status: string;
    reason: string | null;
    actor_name: string | null;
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
  notes: Array<{
    id: number;
    case_id: number;
    user_id: number;
    note_text: string;
    is_internal: number;
    created_at: string;
    user_name: string;
    user_role: string;
  }>;
  documents: Array<{
    id: number;
    case_id: number;
    document_name: string;
    document_type: string;
    uploaded_by: number;
    uploaded_by_name: string;
    created_at: string;
  }>;
}

type DrawerTab = 'ownership' | 'payments' | 'feedback' | 'status' | 'notes' | 'documents';

export const CaseDetailDrawer: React.FC<CaseDetailDrawerProps> = ({
  caseId,
  userRole,
  onClose,
  onUpdated,
}) => {
  const isMgmt = userRole === 'MANAGEMENT';
  const [detail, setDetail] = useState<CaseDetailPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<DrawerTab>('ownership');

  // Feedback state
  const [feedbackType, setFeedbackType] = useState('Call Follow-Up');
  const [contactStatus, setContactStatus] = useState('Contacted');
  const [remarks, setRemarks] = useState('');
  const [nextFollowUpAt, setNextFollowUpAt] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Notes state
  const [noteText, setNoteText] = useState('');
  const [isInternalNote, setIsInternalNote] = useState(true);
  const [noteBusy, setNoteBusy] = useState(false);

  // Documents state
  const [docFile, setDocFile] = useState<File | null>(null);
  const [docName, setDocName] = useState('');
  const [docType, setDocType] = useState('Supporting Document');
  const [docBusy, setDocBusy] = useState(false);
  const [docToDelete, setDocToDelete] = useState<{ id: number; name: string } | null>(null);

  // Governance: Restriction modal
  const [restrictModalOpen, setRestrictModalOpen] = useState(false);
  const [restrictBusy, setRestrictBusy] = useState(false);

  // Governance: Controlled Attribute Editor
  const [editAttrsOpen, setEditAttrsOpen] = useState(false);
  const [attrForm, setAttrForm] = useState({
    customer_name: '',
    mobile_number: '',
    city: '',
    bucket: '',
    emi_amount: '',
    principal_outstanding: '',
    approximate_foreclosure_amount: '',
    case_age_days: '',
  });
  const [confirmAttrSaveOpen, setConfirmAttrSaveOpen] = useState(false);
  const [attrBusy, setAttrBusy] = useState(false);

  const fetchDetail = async (id: number) => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<CaseDetailPayload>(`/api/v1/cases/${id}`);
      setDetail(res);
      const r = res.caseRecord;
      setAttrForm({
        customer_name: r.customer_name || '',
        mobile_number: r.mobile_number || '',
        city: r.city || '',
        bucket: r.bucket || '',
        emi_amount: (r.emi_amount_paise / 100).toFixed(2),
        principal_outstanding: (r.principal_outstanding_paise / 100).toFixed(2),
        approximate_foreclosure_amount: (r.approximate_foreclosure_amount_paise / 100).toFixed(2),
        case_age_days: String(r.case_age_days ?? 0),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load case record.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (caseId !== null) {
      setEditAttrsOpen(false);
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
          next_follow_up_at: nextFollowUpAt || null,
        }),
      });
      setRemarks('');
      setNextFollowUpAt('');
      await fetchDetail(caseId);
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record feedback.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteText.trim()) return;
    setNoteBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/v1/cases/${caseId}/notes`, {
        method: 'POST',
        body: JSON.stringify({
          note_text: noteText.trim(),
          is_internal: isMgmt ? isInternalNote : false,
        }),
      });
      setNoteText('');
      await fetchDetail(caseId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add case note.');
    } finally {
      setNoteBusy(false);
    }
  };

  const handleUploadDocument = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!docFile) return;
    setDocBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('file', docFile);
      if (docName.trim()) fd.append('document_name', docName.trim());
      fd.append('document_type', docType);
      await apiFetch(`/api/v1/cases/${caseId}/documents`, {
        method: 'POST',
        body: fd,
      });
      setDocFile(null);
      setDocName('');
      await fetchDetail(caseId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload document.');
    } finally {
      setDocBusy(false);
    }
  };

  const handleDeleteDocument = async () => {
    if (!docToDelete) return;
    setDocBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/v1/cases/${caseId}/documents/${docToDelete.id}`, {
        method: 'DELETE',
      });
      setDocToDelete(null);
      await fetchDetail(caseId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete document.');
    } finally {
      setDocBusy(false);
    }
  };

  const handleRestrictionConfirm = async (reasonText: string) => {
    if (!c) return;
    const isRestricted = c.case_status === 'Restricted / Under Review';
    setRestrictBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/v1/cases/${caseId}/restriction`, {
        method: 'POST',
        body: JSON.stringify({
          action: isRestricted ? 'CLEAR' : 'RESTRICT',
          reason: reasonText,
        }),
      });
      setRestrictModalOpen(false);
      await fetchDetail(caseId);
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update case restriction.');
    } finally {
      setRestrictBusy(false);
    }
  };

  const handleAttributeSaveConfirm = async (reasonText: string) => {
    setAttrBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/v1/cases/${caseId}/attributes`, {
        method: 'PATCH',
        body: JSON.stringify({
          customer_name: attrForm.customer_name.trim(),
          mobile_number: attrForm.mobile_number.trim() || null,
          city: attrForm.city.trim() || null,
          bucket: attrForm.bucket.trim() || null,
          emi_amount: attrForm.emi_amount,
          principal_outstanding: attrForm.principal_outstanding,
          approximate_foreclosure_amount: attrForm.approximate_foreclosure_amount,
          case_age_days: Number(attrForm.case_age_days || 0),
          reason: reasonText || 'Controlled attribute correction',
        }),
      });
      setConfirmAttrSaveOpen(false);
      setEditAttrsOpen(false);
      await fetchDetail(caseId);
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update case attributes.');
    } finally {
      setAttrBusy(false);
    }
  };

  const c = detail?.caseRecord;
  const isRestricted = c?.case_status === 'Restricted / Under Review';
  const restrictionBlocked = Boolean(
    c &&
      (c.settlement_status === 'FULLY_SETTLED' ||
        c.case_status === 'Closed Settled' ||
        c.case_status === 'Rollback Assigned' ||
        c.case_status === 'Rollback Closed')
  );

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="fixed inset-0 bg-slate-900/40" onClick={onClose} />
      <div className="relative z-10 w-full max-w-2xl bg-white h-full border-l border-slate-200 flex flex-col">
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
                    <div className={isRestricted ? 'text-red-700 font-semibold' : ''}>{c.case_status}</div>
                    <div className="text-slate-500 mt-0.5 font-mono">{c.settlement_status}</div>
                  </div>
                </div>

                {c.settlement_discrepancy_flag === 1 && (
                  <div className="mt-3 p-2.5 bg-red-50 border border-red-200 rounded-md text-xs text-red-900">
                    <strong>Settlement Discrepancy:</strong> A confirmed payment was reversed or marked UNPAID after settlement confirmation. Management must explicitly confirm a settlement downgrade in Payments.
                  </div>
                )}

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
                  <span className="font-mono">
                    Age: {c.case_age_days}d · v{c.version}
                    {c.is_locked ? ' · Locked' : ''}
                  </span>
                </div>

                {isMgmt && (
                  <div className="mt-3 pt-3 border-t border-slate-200 flex flex-wrap items-center gap-2">
                    {!restrictionBlocked && (
                      <button
                        type="button"
                        onClick={() => setRestrictModalOpen(true)}
                        className={`px-3 py-1.5 text-xs font-medium rounded-md border flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
                          isRestricted
                            ? 'bg-emerald-50 border-emerald-300 text-emerald-800 hover:bg-emerald-100'
                            : 'bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100'
                        }`}
                      >
                        <ShieldAlert className="w-3.5 h-3.5" />
                        <span>
                          {isRestricted ? 'Clear Restriction' : 'Mark Restricted / Under Review'}
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setEditAttrsOpen((v) => !v)}
                      className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>{editAttrsOpen ? 'Close Attribute Editor' : 'Correct Attributes'}</span>
                    </button>
                  </div>
                )}
              </div>

              {isMgmt && editAttrsOpen && (
                <div className="border border-slate-300 rounded-lg p-4 bg-white space-y-3">
                  <div className="text-xs font-semibold text-slate-900">
                    Controlled Attribute Correction (Audited Version Bump)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div>
                      <label className="block text-slate-600 mb-1">Customer Name</label>
                      <input
                        type="text"
                        value={attrForm.customer_name}
                        onChange={(e) => setAttrForm({ ...attrForm, customer_name: e.target.value })}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-600 mb-1">Mobile Number</label>
                      <input
                        type="text"
                        value={attrForm.mobile_number}
                        onChange={(e) => setAttrForm({ ...attrForm, mobile_number: e.target.value })}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-600 mb-1">City</label>
                      <input
                        type="text"
                        value={attrForm.city}
                        onChange={(e) => setAttrForm({ ...attrForm, city: e.target.value })}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-600 mb-1">Bucket</label>
                      <input
                        type="text"
                        value={attrForm.bucket}
                        onChange={(e) => setAttrForm({ ...attrForm, bucket: e.target.value })}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-600 mb-1">POS (INR)</label>
                      <input
                        type="number"
                        step="0.01"
                        value={attrForm.principal_outstanding}
                        onChange={(e) =>
                          setAttrForm({ ...attrForm, principal_outstanding: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-600 mb-1">EMI (INR)</label>
                      <input
                        type="number"
                        step="0.01"
                        value={attrForm.emi_amount}
                        onChange={(e) => setAttrForm({ ...attrForm, emi_amount: e.target.value })}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-600 mb-1">Foreclosure (INR)</label>
                      <input
                        type="number"
                        step="0.01"
                        value={attrForm.approximate_foreclosure_amount}
                        onChange={(e) =>
                          setAttrForm({
                            ...attrForm,
                            approximate_foreclosure_amount: e.target.value,
                          })
                        }
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-600 mb-1">Case Age (Days)</label>
                      <input
                        type="number"
                        min={0}
                        value={attrForm.case_age_days}
                        onChange={(e) => setAttrForm({ ...attrForm, case_age_days: e.target.value })}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono"
                      />
                    </div>
                  </div>
                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setEditAttrsOpen(false)}
                      className="px-3 py-1.5 text-xs border border-slate-300 rounded-md text-slate-700 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmAttrSaveOpen(true)}
                      className="px-3.5 py-1.5 text-xs font-semibold bg-blue-700 hover:bg-blue-800 text-white rounded-md cursor-pointer"
                    >
                      Review &amp; Save Corrections
                    </button>
                  </div>
                </div>
              )}

              {/* 6 Drawer Navigation Tabs */}
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs font-medium overflow-x-auto">
                <button
                  onClick={() => setTab('ownership')}
                  className={`py-1.5 px-2.5 rounded-md flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    tab === 'ownership' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Clock className="w-3.5 h-3.5" />
                  <span>Ownership ({detail.ownershipHistory.length})</span>
                </button>
                <button
                  onClick={() => setTab('payments')}
                  className={`py-1.5 px-2.5 rounded-md flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    tab === 'payments' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <span>Payments ({detail.paymentHistory?.length || 0})</span>
                </button>
                <button
                  onClick={() => setTab('feedback')}
                  className={`py-1.5 px-2.5 rounded-md flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    tab === 'feedback' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  <span>Feedback ({detail.feedback.length})</span>
                </button>
                <button
                  onClick={() => setTab('status')}
                  className={`py-1.5 px-2.5 rounded-md flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    tab === 'status' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <History className="w-3.5 h-3.5" />
                  <span>
                    History ({detail.statusHistory.length + detail.attributesHistory.length + (detail.settlementEvents?.length ?? 0)})
                  </span>
                </button>
                <button
                  onClick={() => setTab('notes')}
                  className={`py-1.5 px-2.5 rounded-md flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    tab === 'notes' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <StickyNote className="w-3.5 h-3.5" />
                  <span>Notes ({detail.notes?.length || 0})</span>
                </button>
                <button
                  onClick={() => setTab('documents')}
                  className={`py-1.5 px-2.5 rounded-md flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    tab === 'documents' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Paperclip className="w-3.5 h-3.5" />
                  <span>Docs ({detail.documents?.length || 0})</span>
                </button>
              </div>

              {tab === 'payments' && (
                <div className="space-y-2.5">
                  {!detail.paymentHistory || detail.paymentHistory.length === 0 ? (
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
                          <strong className="text-slate-800">
                            {pt.attributed_owner_name || 'Exception / Unattributed'}
                          </strong>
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
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs">
                        <label htmlFor="case-next-followup" className="text-slate-600 whitespace-nowrap">
                          Next Follow-up:
                        </label>
                        <input
                          id="case-next-followup"
                          type="datetime-local"
                          value={nextFollowUpAt}
                          onChange={(e) => setNextFollowUpAt(e.target.value)}
                          className="px-2 py-1 border border-slate-300 rounded-md text-xs font-mono"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={submitting}
                        className="px-3 py-1.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium rounded-md flex items-center gap-1.5 cursor-pointer self-start sm:self-auto"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>{submitting ? 'Saving...' : 'Log Feedback'}</span>
                      </button>
                    </div>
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
                          {fb.next_follow_up_at && (
                            <div className="text-[11px] font-mono text-blue-700">
                              Next Follow-Up: {formatIstDateTime(fb.next_follow_up_at)}
                            </div>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}

              {tab === 'status' && (
                <div className="space-y-4">
                  {detail.settlementEvents && detail.settlementEvents.length > 0 && (
                    <div>
                      <h3 className="text-xs font-semibold text-slate-800 mb-2">
                        Settlement Lifecycle Audit ({detail.settlementEvents.length})
                      </h3>
                      <div className="space-y-2">
                        {detail.settlementEvents.map((se) => (
                          <div key={se.id} className="border border-slate-200 rounded-lg p-3 text-xs space-y-1">
                            <div className="flex items-center justify-between">
                              <span className="font-mono font-semibold text-slate-900">
                                {se.old_settlement_status} → {se.new_settlement_status}
                              </span>
                              <span className="font-mono text-slate-500">{formatIstDateTime(se.created_at)}</span>
                            </div>
                            {se.reason && <div className="text-slate-700">{se.reason}</div>}
                            {se.actor_name && <div className="text-slate-500">By {se.actor_name}</div>}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  <div>
                    <h3 className="text-xs font-semibold text-slate-800 mb-2">Status Transitions</h3>
                    {detail.statusHistory.length === 0 ? (
                      <div className="text-xs text-slate-500 py-4 text-center border border-dashed border-slate-200 rounded-lg">
                        No status transitions logged yet.
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {detail.statusHistory.map((sh) => (
                          <div key={sh.id} className="border border-slate-200 rounded-lg p-3 text-xs space-y-1">
                            <div className="flex items-center justify-between">
                              <span className="font-medium text-slate-900">
                                {sh.old_status || 'NEW'} → {sh.new_status}
                              </span>
                              <span className="font-mono text-slate-500">{formatIstDateTime(sh.created_at)}</span>
                            </div>
                            {sh.reason && <div className="text-slate-700">{sh.reason}</div>}
                            {sh.changed_by_name && (
                              <div className="text-slate-500">By {sh.changed_by_name}</div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div>
                    <h3 className="text-xs font-semibold text-slate-800 mb-2 flex items-center gap-1.5">
                      <FileText className="w-3.5 h-3.5" />
                      <span>Attribute Change Audit ({detail.attributesHistory.length})</span>
                    </h3>
                    {detail.attributesHistory.length === 0 ? (
                      <div className="text-xs text-slate-500 py-4 text-center border border-dashed border-slate-200 rounded-lg">
                        No attribute modifications since initial creation.
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {detail.attributesHistory.map((ah) => (
                          <div key={ah.id} className="border border-slate-200 rounded-lg p-3 text-xs space-y-1">
                            <div className="flex items-center justify-between">
                              <span className="font-mono font-semibold text-slate-800">{ah.attribute_name}</span>
                              <span className="font-mono text-slate-500">{formatIstDateTime(ah.effective_from)}</span>
                            </div>
                            <div className="text-slate-700 font-mono">
                              {ah.old_value ?? 'NULL'} → {ah.new_value ?? 'NULL'}
                            </div>
                            <div className="text-slate-500">
                              {ah.import_batch_id ? `Master Import #${ah.import_batch_id}` : 'Controlled Update'}
                              {ah.changed_by_name ? ` · ${ah.changed_by_name}` : ''}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {tab === 'notes' && (
                <div className="space-y-4">
                  <form onSubmit={handleAddNote} className="border border-slate-200 rounded-lg p-3.5 space-y-3">
                    <div className="text-xs font-semibold text-slate-800">Add Case Note</div>
                    <textarea
                      rows={2}
                      required
                      value={noteText}
                      onChange={(e) => setNoteText(e.target.value)}
                      placeholder="Write operational notes, call escalation summary, or compliance instructions..."
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      {isMgmt ? (
                        <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={isInternalNote}
                            onChange={(e) => setIsInternalNote(e.target.checked)}
                          />
                          <span>Internal management-only note (hidden from employees)</span>
                        </label>
                      ) : (
                        <span className="text-[11px] text-slate-500">Visible to management &amp; assigned owner</span>
                      )}
                      <button
                        type="submit"
                        disabled={noteBusy}
                        className="px-3 py-1.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium rounded-md flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>{noteBusy ? 'Saving...' : 'Save Note'}</span>
                      </button>
                    </div>
                  </form>

                  <div className="space-y-2.5">
                    {!detail.notes || detail.notes.length === 0 ? (
                      <div className="text-sm text-slate-500 py-5 text-center border border-dashed border-slate-200 rounded-lg">
                        No notes recorded on this case yet.
                      </div>
                    ) : (
                      detail.notes.map((n) => (
                        <div key={n.id} className="border border-slate-200 rounded-lg p-3 text-xs space-y-1">
                          <div className="flex items-center justify-between text-slate-500">
                            <span className="font-medium text-slate-800">
                              {n.user_name} ·{' '}
                              <span className={n.is_internal ? 'text-amber-700 font-semibold' : 'text-slate-600'}>
                                {n.is_internal ? 'Internal Only' : 'Shared Note'}
                              </span>
                            </span>
                            <span className="font-mono">{formatIstDateTime(n.created_at)}</span>
                          </div>
                          <p className="text-slate-800 text-sm whitespace-pre-wrap">{n.note_text}</p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}

              {tab === 'documents' && (
                <div className="space-y-4">
                  <form onSubmit={handleUploadDocument} className="border border-slate-200 rounded-lg p-3.5 space-y-3">
                    <div className="text-xs font-semibold text-slate-800">
                      Upload Supporting Document (PDF, PNG, JPG, CSV, XLSX, DOCX · max 10 MB)
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <input
                        type="text"
                        value={docName}
                        onChange={(e) => setDocName(e.target.value)}
                        placeholder="Document label (optional)"
                        className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
                      />
                      <select
                        value={docType}
                        onChange={(e) => setDocType(e.target.value)}
                        className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        <option>Supporting Document</option>
                        <option>Payment Receipt</option>
                        <option>Settlement Letter</option>
                        <option>Field Visit Photo</option>
                        <option>KYC / Mandate Proof</option>
                      </select>
                    </div>
                    <div className="flex items-center justify-between gap-3 flex-wrap">
                      <input
                        type="file"
                        accept=".pdf,.png,.jpg,.jpeg,.csv,.xlsx,.xls,.txt,.doc,.docx"
                        onChange={(e) => setDocFile(e.target.files?.[0] || null)}
                        className="text-xs text-slate-700"
                      />
                      <button
                        type="submit"
                        disabled={!docFile || docBusy}
                        className="px-3.5 py-1.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium rounded-md disabled:opacity-50 cursor-pointer whitespace-nowrap"
                      >
                        {docBusy ? 'Uploading...' : 'Upload Document'}
                      </button>
                    </div>
                  </form>

                  <div className="space-y-2.5">
                    {!detail.documents || detail.documents.length === 0 ? (
                      <div className="text-sm text-slate-500 py-5 text-center border border-dashed border-slate-200 rounded-lg">
                        No case documents attached yet.
                      </div>
                    ) : (
                      detail.documents.map((doc) => (
                        <div
                          key={doc.id}
                          className="border border-slate-200 rounded-lg p-3 flex items-center justify-between gap-3 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-900 truncate">{doc.document_name}</div>
                            <div className="text-slate-500 mt-0.5">
                              {doc.document_type} · By {doc.uploaded_by_name} ·{' '}
                              <span className="font-mono">{formatIstDateTime(doc.created_at)}</span>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                downloadWithAuth(
                                  `/api/v1/cases/${caseId}/documents/${doc.id}/download`,
                                  doc.document_name
                                )
                              }
                              className="px-2.5 py-1.5 border border-slate-300 text-slate-700 hover:bg-slate-50 rounded-md flex items-center gap-1 cursor-pointer whitespace-nowrap"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>Download</span>
                            </button>
                            {isMgmt && (
                              <button
                                type="button"
                                onClick={() => setDocToDelete({ id: doc.id, name: doc.document_name })}
                                aria-label={`Delete ${doc.document_name}`}
                                className="p-1.5 border border-red-200 text-red-700 hover:bg-red-50 rounded-md cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>

      <ConfirmActionModal
        open={restrictModalOpen}
        title={isRestricted ? 'Clear Case Restriction' : 'Mark Case Restricted / Under Review'}
        summary={
          isRestricted
            ? 'Clearing restriction unlocks this case for standard allocation, transfers, and release workflows.'
            : 'Marking this case Restricted / Under Review locks automated allocation and flags the agreement for compliance review.'
        }
        details={
          c
            ? [
                { label: 'Agreement ID', value: c.agreement_id },
                { label: 'Customer', value: c.customer_name },
                { label: 'Current Status', value: c.case_status },
              ]
            : []
        }
        confirmLabel={isRestricted ? 'Clear Restriction' : 'Mark Restricted'}
        confirmTone={isRestricted ? 'emerald' : 'amber'}
        requireRemarks
        remarksLabel="Governance Reason"
        remarksPlaceholder="Enter compliance/review justification..."
        busy={restrictBusy}
        onConfirm={handleRestrictionConfirm}
        onCancel={() => setRestrictModalOpen(false)}
      />

      <ConfirmActionModal
        open={confirmAttrSaveOpen}
        title="Confirm Audited Attribute Correction"
        summary="This updates case master fields, increments case version, and records field-level before/after entries in Case Attributes History."
        details={
          c
            ? [
                { label: 'Agreement ID', value: c.agreement_id },
                { label: 'New POS', value: `₹${attrForm.principal_outstanding}` },
                { label: 'Bucket / City', value: `${attrForm.bucket || '—'} · ${attrForm.city || '—'}` },
              ]
            : []
        }
        confirmLabel="Save Attribute Corrections"
        confirmTone="primary"
        requireRemarks
        remarksLabel="Correction Reason"
        remarksPlaceholder="Reason for attribute correction (e.g. client ledger reconciliation)..."
        busy={attrBusy}
        onConfirm={handleAttributeSaveConfirm}
        onCancel={() => setConfirmAttrSaveOpen(false)}
      />

      <ConfirmActionModal
        open={Boolean(docToDelete)}
        title="Delete Case Document"
        summary={`Remove "${docToDelete?.name || ''}" permanently from this case ledger and secure server storage?`}
        confirmLabel="Delete Document"
        confirmTone="danger"
        showRemarks={false}
        busy={docBusy}
        onConfirm={handleDeleteDocument}
        onCancel={() => setDocToDelete(null)}
      />
    </div>
  );
};
