import React, { useEffect, useState } from 'react';
import {
  Upload,
  Download,
  CheckCircle2,
  XCircle,
  RotateCcw,
  ShieldCheck,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react';
import { apiFetch, downloadWithAuth } from '../lib/api';
import { formatIstDateTime, formatNumber, formatPaise } from '../lib/format';
import type { AuthUser, CaseRecord, ClientRecord } from '../types';
import { ConfirmActionModal } from './ConfirmActionModal';

interface PaymentsViewProps {
  user: AuthUser;
  clients: ClientRecord[];
  selectedClientId: number | null;
}

interface PaymentTxRow {
  id: number;
  client_id: number;
  client_name: string;
  case_id: number;
  agreement_id: string;
  customer_name: string;
  city: string | null;
  bucket: string | null;
  principal_outstanding_paise: number;
  case_status: string;
  settlement_status: string;
  source_reference: string;
  amount_paise: number;
  payment_type: 'DAC' | 'ECS' | 'SPECIAL';
  actual_payment_at: string;
  decision: 'PENDING_REVIEW' | 'PAID' | 'UNPAID' | 'REVERSED';
  decision_maker_name: string | null;
  attributed_owner_id: number | null;
  attributed_owner_name: string | null;
  attribution_status: string;
}

interface PaymentTotals {
  dacPaidPaise: number;
  ecsPaidPaise: number;
  specialPaidPaise: number;
  pendingReviewCount: number;
  unpaidCount: number;
  reversedCount: number;
  exceptionCount: number;
  discrepancyCount?: number;
}

interface DiscrepancyCaseRow {
  id: number;
  agreement_id: string;
  customer_name: string;
  client_id: number;
  client_name: string;
  principal_outstanding_paise: number;
  case_status: string;
  settlement_status: string;
  net_paid_paise: number;
}

type PendingActionModal =
  | { type: 'DECISION'; tx: PaymentTxRow; decision: 'PAID' | 'UNPAID' }
  | { type: 'REVERSE'; tx: PaymentTxRow }
  | { type: 'RESOLVE_ATTR'; tx: PaymentTxRow; ownerId: number; ownerName: string }
  | { type: 'SETTLEMENT'; caseRecord: CaseRecord }
  | {
      type: 'DOWNGRADE_SETTLEMENT';
      caseRecord: DiscrepancyCaseRow;
      targetSettlementStatus: 'PARTIALLY_PAID' | 'UNPAID' | 'PENDING_SETTLEMENT_REVIEW';
    }
  | { type: 'COMMIT_WIZARD'; batchId: number; validRows: number; errorRows: number; skipErrors: boolean }
  | null;

export const PaymentsView: React.FC<PaymentsViewProps> = ({
  user,
  clients,
  selectedClientId,
}) => {
  const isMgmt = user.role_code === 'MANAGEMENT';
  const [transactions, setTransactions] = useState<PaymentTxRow[]>([]);
  const [totals, setTotals] = useState<PaymentTotals>({
    dacPaidPaise: 0,
    ecsPaidPaise: 0,
    specialPaidPaise: 0,
    pendingReviewCount: 0,
    unpaidCount: 0,
    reversedCount: 0,
    exceptionCount: 0,
    discrepancyCount: 0,
  });
  const [batches, setBatches] = useState<Array<Record<string, unknown>>>([]);
  const [executives, setExecutives] = useState<Array<{ id: number; name: string }>>([]);
  const [pendingSettlementCases, setPendingSettlementCases] = useState<CaseRecord[]>([]);
  const [discrepancyCases, setDiscrepancyCases] = useState<DiscrepancyCaseRow[]>([]);
  const [downgradeTargetMap, setDowngradeTargetMap] = useState<
    Record<number, 'PARTIALLY_PAID' | 'UNPAID' | 'PENDING_SETTLEMENT_REVIEW'>
  >({});

  // Filters
  const [paymentType, setPaymentType] = useState('');
  const [decisionFilter, setDecisionFilter] = useState('');
  const [attrFilter, setAttrFilter] = useState('');
  const [search, setSearch] = useState('');

  // 3-Step Payment Import Wizard State
  const [wizardStep, setWizardStep] = useState<1 | 2 | 3>(1);
  const [uploadClientId, setUploadClientId] = useState<number>(selectedClientId || clients[0]?.id || 0);
  const [file, setFile] = useState<File | null>(null);
  const [parsedBatch, setParsedBatch] = useState<{
    batchId: number;
    fileName: string;
    totalRows: number;
    headers: string[];
    sampleRows: Array<Record<string, unknown>>;
  } | null>(null);
  const [colMap, setColMap] = useState<Record<string, string>>({
    agreement_id: '',
    source_reference: '',
    amount: '',
    payment_type: '',
    actual_date: '',
    actual_time: '',
    combined_datetime: '',
  });
  const [validationResult, setValidationResult] = useState<{
    batchId: number;
    totalRows: number;
    validRows: number;
    errorRows: number;
    exceptionRows: number;
    previewItems: Array<{
      rowNumber: number;
      agreementId: string;
      sourceRef: string;
      amountPaise: number;
      paymentType: string;
      actualPaymentAt: string;
      attributionStatus: string;
      attributedOwnerName: string;
    }>;
    errors: Array<{ rowNumber: number; errorMessage: string }>;
  } | null>(null);
  const [skipErrors, setSkipErrors] = useState(false);

  // Resolution inputs & confirmation modal
  const [resolveOwnerMap, setResolveOwnerMap] = useState<Record<number, string>>({});
  const [settlementRemarks, setSettlementRemarks] = useState<Record<number, string>>({});
  const [pendingModal, setPendingModal] = useState<PendingActionModal>(null);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (selectedClientId) setUploadClientId(selectedClientId);
    else if (!uploadClientId && clients[0]) setUploadClientId(clients[0].id);
  }, [selectedClientId, clients]);

  const loadPayments = async () => {
    setLoading(true);
    setError(null);
    try {
      const p = new URLSearchParams();
      if (selectedClientId) p.set('clientId', String(selectedClientId));
      if (paymentType) p.set('paymentType', paymentType);
      if (decisionFilter) p.set('decision', decisionFilter);
      if (attrFilter) p.set('attributionStatus', attrFilter);
      if (search.trim()) p.set('search', search.trim());

      const res = await apiFetch<{
        transactions: PaymentTxRow[];
        totals: PaymentTotals;
        batches: Array<Record<string, unknown>>;
        discrepancyCases?: DiscrepancyCaseRow[];
      }>(`/api/v1/payments?${p.toString()}`);
      setTransactions(res.transactions);
      setTotals(res.totals);
      setBatches(res.batches);
      setDiscrepancyCases(res.discrepancyCases ?? []);

      if (isMgmt) {
        const qs = selectedClientId ? `?clientId=${selectedClientId}` : '';
        const [exRes, setRes] = await Promise.all([
          apiFetch<{ executives: Array<{ id: number; name: string }> }>(`/api/v1/users/executives${qs}`),
          apiFetch<{ rows: CaseRecord[] }>(
            `/api/v1/cases?paidState=PENDING_SETTLEMENT_REVIEW${selectedClientId ? `&clientId=${selectedClientId}` : ''}`
          ),
        ]);
        setExecutives(exRes.executives);
        setPendingSettlementCases(setRes.rows);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load payment transactions.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadPayments();
  }, [selectedClientId, paymentType, decisionFilter, attrFilter]);

  const resetWizard = () => {
    setWizardStep(1);
    setFile(null);
    setParsedBatch(null);
    setValidationResult(null);
    setSkipErrors(false);
    setColMap({
      agreement_id: '',
      source_reference: '',
      amount: '',
      payment_type: '',
      actual_date: '',
      actual_time: '',
      combined_datetime: '',
    });
  };

  const handleWizardParse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file || !uploadClientId) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const fd = new FormData();
      fd.append('clientId', String(uploadClientId));
      fd.append('file', file);
      const res = await apiFetch<{
        batchId: number;
        fileName: string;
        totalRows: number;
        headers: string[];
        suggestedMapping: Record<string, string>;
        sampleRows: Array<Record<string, unknown>>;
      }>('/api/v1/payments/batches/parse', {
        method: 'POST',
        body: fd,
      });
      setParsedBatch({
        batchId: res.batchId,
        fileName: res.fileName,
        totalRows: res.totalRows,
        headers: res.headers,
        sampleRows: res.sampleRows,
      });
      setColMap({
        agreement_id: res.suggestedMapping.agreement_id || '',
        source_reference: res.suggestedMapping.source_reference || '',
        amount: res.suggestedMapping.amount || '',
        payment_type: res.suggestedMapping.payment_type || '',
        actual_date: res.suggestedMapping.actual_date || '',
        actual_time: res.suggestedMapping.actual_time || '',
        combined_datetime: res.suggestedMapping.combined_datetime || '',
      });
      setWizardStep(2);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to parse payment file.');
    } finally {
      setBusy(false);
    }
  };

  const handleWizardValidate = async () => {
    if (!parsedBatch) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<NonNullable<typeof validationResult>>(
        `/api/v1/payments/batches/${parsedBatch.batchId}/validate`,
        {
          method: 'POST',
          body: JSON.stringify({ mapping: colMap }),
        }
      );
      setValidationResult(res);
      setSkipErrors(res.errorRows === 0);
      setWizardStep(3);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Validation failed.');
    } finally {
      setBusy(false);
    }
  };

  const executeConfirmModal = async (remarks: string) => {
    if (!pendingModal) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      if (pendingModal.type === 'COMMIT_WIZARD') {
        const res = await apiFetch<{ batchId: number; validRows: number; errorRows: number }>(
          `/api/v1/payments/batches/${pendingModal.batchId}/commit`,
          {
            method: 'POST',
            body: JSON.stringify({ skipErrors: pendingModal.skipErrors }),
          }
        );
        setPendingModal(null);
        resetWizard();
        setMessage(
          `Committed Payment Batch #${res.batchId}: ${res.validRows} transaction(s) queued for Paid/Unpaid decision.`
        );
      } else if (pendingModal.type === 'DECISION') {
        await apiFetch(`/api/v1/payments/${pendingModal.tx.id}/decision`, {
          method: 'POST',
          body: JSON.stringify({ decision: pendingModal.decision, remarks }),
        });
        setPendingModal(null);
        setMessage(`Transaction #${pendingModal.tx.id} marked ${pendingModal.decision}.`);
      } else if (pendingModal.type === 'REVERSE') {
        await apiFetch(`/api/v1/payments/${pendingModal.tx.id}/reverse`, {
          method: 'POST',
          body: JSON.stringify({ reason: remarks }),
        });
        setPendingModal(null);
        setMessage(`Transaction #${pendingModal.tx.id} reversed via separate reversal entry.`);
      } else if (pendingModal.type === 'RESOLVE_ATTR') {
        await apiFetch(`/api/v1/payments/${pendingModal.tx.id}/resolve-attribution`, {
          method: 'POST',
          body: JSON.stringify({ ownerId: pendingModal.ownerId, remarks }),
        });
        setPendingModal(null);
        setMessage(`Attribution resolved for transaction #${pendingModal.tx.id}.`);
      } else if (pendingModal.type === 'SETTLEMENT') {
        await apiFetch('/api/v1/payments/settlements/confirm', {
          method: 'POST',
          body: JSON.stringify({
            caseId: pendingModal.caseRecord.id,
            remarks: remarks || 'Management verified full settlement',
          }),
        });
        setPendingModal(null);
        setMessage(`Case ${pendingModal.caseRecord.agreement_id} marked "Closed Settled (FULLY_SETTLED)" and locked.`);
      } else if (pendingModal.type === 'DOWNGRADE_SETTLEMENT') {
        await apiFetch('/api/v1/payments/settlements/downgrade', {
          method: 'POST',
          body: JSON.stringify({
            caseId: pendingModal.caseRecord.id,
            targetSettlementStatus: pendingModal.targetSettlementStatus,
            reason: remarks,
          }),
        });
        setPendingModal(null);
        setMessage(
          `Case ${pendingModal.caseRecord.agreement_id} settlement downgraded to ${pendingModal.targetSettlementStatus} and discrepancy cleared.`
        );
      }
      await loadPayments();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Strict DAC / ECS / SPECIAL Ledger Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs font-medium text-slate-500">Confirmed DAC Collection</div>
          <div className="mt-1.5 text-2xl font-bold text-emerald-700 font-mono tabular-nums">
            {formatPaise(totals.dacPaidPaise)}
          </div>
          <div className="mt-1 text-xs text-slate-500">Paid DAC only (ECS/Special excluded)</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs font-medium text-slate-500">Confirmed ECS</div>
          <div className="mt-1.5 text-2xl font-bold text-slate-900 font-mono tabular-nums">
            {formatPaise(totals.ecsPaidPaise)}
          </div>
          <div className="mt-1 text-xs text-slate-500">Mandate stream · separated from DAC</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs font-medium text-slate-500">Confirmed Special</div>
          <div className="mt-1.5 text-2xl font-bold text-slate-900 font-mono tabular-nums">
            {formatPaise(totals.specialPaidPaise)}
          </div>
          <div className="mt-1 text-xs text-slate-500">Special / settlement stream</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs font-medium text-slate-500">Verification &amp; Exceptions</div>
          <div className="mt-1.5 text-2xl font-bold text-amber-700 font-mono tabular-nums">
            {formatNumber(totals.pendingReviewCount)}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Pending Paid/Unpaid · {formatNumber(totals.exceptionCount)} attribution exception(s)
            {(totals.discrepancyCount ?? 0) > 0 && (
              <span className="text-red-700 font-semibold">
                {' '}· {formatNumber(totals.discrepancyCount ?? 0)} discrepancy
              </span>
            )}
          </div>
        </div>
      </div>

      {error && (
        <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg">{error}</div>
      )}
      {message && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm rounded-lg">
          {message}
        </div>
      )}

      {/* 3-Step Payment Import Wizard (Management Only) */}
      {isMgmt && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Payment Import &amp; Attribution Wizard (Step {wizardStep} of 3)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Upload sheet, map columns, inspect timestamp ownership attribution, and commit atomically.
              </p>
            </div>
            <div className="flex items-center gap-2 self-start">
              {wizardStep > 1 && (
                <button
                  type="button"
                  onClick={resetWizard}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer whitespace-nowrap"
                >
                  Start Over
                </button>
              )}
              <button
                onClick={() =>
                  downloadWithAuth('/api/v1/payments/template.csv', 'payment_upload_template.csv')
                }
                className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-md flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Template CSV</span>
              </button>
            </div>
          </div>

          {wizardStep === 1 && (
            <form onSubmit={handleWizardParse} className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Client *</label>
                <select
                  value={uploadClientId}
                  onChange={(e) => setUploadClientId(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                >
                  {clients.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Payment File (CSV / XLSX / XLS) *
                </label>
                <input
                  type="file"
                  accept=".csv,.xlsx,.xls"
                  onChange={(e) => setFile(e.target.files?.[0] || null)}
                  className="w-full text-xs text-slate-700 file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border file:border-slate-300 file:text-xs file:font-medium file:bg-slate-50 hover:file:bg-slate-100"
                />
              </div>
              <div>
                <button
                  type="submit"
                  disabled={busy || !file}
                  className="w-full px-4 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-semibold rounded-md flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>{busy ? 'Parsing File...' : '1. Parse & Detect Columns'}</span>
                </button>
              </div>
            </form>
          )}

          {wizardStep === 2 && parsedBatch && (
            <div className="space-y-4 text-xs">
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-md flex items-center justify-between">
                <span>
                  File: <strong>{parsedBatch.fileName}</strong> ({parsedBatch.totalRows} rows)
                </span>
                <span className="font-mono text-slate-500">Batch #{parsedBatch.batchId}</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {[
                  { key: 'agreement_id', label: 'Agreement ID *' },
                  { key: 'source_reference', label: 'Source Reference *' },
                  { key: 'amount', label: 'Amount *' },
                  { key: 'payment_type', label: 'Payment Type *' },
                  { key: 'actual_date', label: 'Actual Payment Date' },
                  { key: 'actual_time', label: 'Actual Payment Time' },
                  { key: 'combined_datetime', label: 'Or Combined Timestamp' },
                ].map((f) => (
                  <div key={f.key}>
                    <label className="block font-medium text-slate-600 mb-1">{f.label}</label>
                    <select
                      value={colMap[f.key] || ''}
                      onChange={(e) => setColMap({ ...colMap, [f.key]: e.target.value })}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                    >
                      <option value="">-- Select Column --</option>
                      {parsedBatch.headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setWizardStep(1)}
                  className="px-3 py-1.5 border border-slate-300 rounded-md text-slate-700 cursor-pointer"
                >
                  Back
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleWizardValidate}
                  className="px-4 py-1.5 bg-blue-700 hover:bg-blue-800 text-white font-semibold rounded-md cursor-pointer"
                >
                  {busy ? 'Validating Attribution...' : '2. Validate & Preview Attribution'}
                </button>
              </div>
            </div>
          )}

          {wizardStep === 3 && validationResult && (
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="border border-slate-200 rounded p-2.5">
                  <div className="text-slate-500">Total Staged</div>
                  <div className="text-lg font-bold font-mono">{validationResult.totalRows}</div>
                </div>
                <div className="border border-slate-200 rounded p-2.5">
                  <div className="text-slate-500">Valid Rows</div>
                  <div className="text-lg font-bold font-mono text-emerald-700">
                    {validationResult.validRows}
                  </div>
                </div>
                <div className="border border-slate-200 rounded p-2.5">
                  <div className="text-slate-500">Exceptions (Unattributed)</div>
                  <div className="text-lg font-bold font-mono text-amber-700">
                    {validationResult.exceptionRows}
                  </div>
                </div>
                <div className="border border-slate-200 rounded p-2.5">
                  <div className="text-slate-500">Validation Errors</div>
                  <div className="text-lg font-bold font-mono text-red-700">
                    {validationResult.errorRows}
                  </div>
                </div>
              </div>

              {validationResult.errorRows > 0 && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-md space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-amber-900">
                      {validationResult.errorRows} invalid payment row(s) rejected
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        downloadWithAuth(
                          `/api/v1/payments/batches/${validationResult.batchId}/errors.csv`,
                          `payment_errors_${validationResult.batchId}.csv`
                        )
                      }
                      className="text-blue-700 hover:underline font-medium cursor-pointer"
                    >
                      Download Error CSV
                    </button>
                  </div>
                  <ul className="list-disc pl-4 text-amber-800 space-y-0.5 max-h-24 overflow-y-auto">
                    {validationResult.errors.slice(0, 10).map((er) => (
                      <li key={er.rowNumber}>
                        Row {er.rowNumber}: {er.errorMessage}
                      </li>
                    ))}
                  </ul>
                  {validationResult.validRows > 0 && (
                    <label className="flex items-center gap-2 pt-1 font-medium text-amber-900 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={skipErrors}
                        onChange={(e) => setSkipErrors(e.target.checked)}
                      />
                      <span>Commit {validationResult.validRows} valid row(s) and skip {validationResult.errorRows} invalid row(s)</span>
                    </label>
                  )}
                </div>
              )}

              {validationResult.previewItems.length > 0 && (
                <div className="border border-slate-200 rounded overflow-x-auto max-h-52">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="text-left px-3 py-2 font-medium">Row</th>
                        <th className="text-left px-3 py-2 font-medium">Agreement ID</th>
                        <th className="text-left px-3 py-2 font-medium">Source Ref</th>
                        <th className="text-left px-3 py-2 font-medium">Type</th>
                        <th className="text-right px-3 py-2 font-medium">Amount</th>
                        <th className="text-left px-3 py-2 font-medium">Resolved Owner</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {validationResult.previewItems.map((it) => (
                        <tr key={it.rowNumber}>
                          <td className="px-3 py-1.5 font-mono">{it.rowNumber}</td>
                          <td className="px-3 py-1.5 font-mono">{it.agreementId}</td>
                          <td className="px-3 py-1.5 font-mono">{it.sourceRef}</td>
                          <td className="px-3 py-1.5 font-mono">{it.paymentType}</td>
                          <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                            {formatPaise(it.amountPaise)}
                          </td>
                          <td className="px-3 py-1.5">
                            <span
                              className={
                                it.attributionStatus === 'ATTRIBUTED' ? 'text-emerald-700 font-medium' : 'text-amber-700 font-medium'
                              }
                            >
                              {it.attributedOwnerName} ({it.attributionStatus})
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setWizardStep(2)}
                  className="px-3 py-1.5 border border-slate-300 rounded-md text-slate-700 cursor-pointer"
                >
                  Remap Columns
                </button>
                <button
                  type="button"
                  disabled={
                    busy ||
                    validationResult.validRows === 0 ||
                    (validationResult.errorRows > 0 && !skipErrors)
                  }
                  onClick={() =>
                    setPendingModal({
                      type: 'COMMIT_WIZARD',
                      batchId: validationResult.batchId,
                      validRows: validationResult.validRows,
                      errorRows: validationResult.errorRows,
                      skipErrors,
                    })
                  }
                  className="px-4 py-1.5 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white font-semibold rounded-md cursor-pointer"
                >
                  3. Confirm &amp; Commit {validationResult.validRows} Payments
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Settlement Discrepancy Review (Requires Explicit Downgrade Confirmation) */}
      {isMgmt && discrepancyCases.length > 0 && (
        <div className="bg-red-50/70 border border-red-200 rounded-lg p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-red-900">
            <AlertTriangle className="w-4 h-4 text-red-700" />
            <span>Settlement Discrepancy Review ({discrepancyCases.length})</span>
          </div>
          <p className="text-xs text-red-800">
            A confirmed payment on these FULLY_SETTLED cases was reversed or marked UNPAID. Cases are never auto-downgraded — Management must explicitly select the target settlement status and confirm downgrade.
          </p>
          <div className="divide-y divide-red-200 bg-white border border-red-200 rounded-lg">
            {discrepancyCases.map((dc) => {
              const chosenTarget =
                downgradeTargetMap[dc.id] ||
                (dc.net_paid_paise > 0 ? 'PARTIALLY_PAID' : 'UNPAID');
              return (
                <div
                  key={dc.id}
                  className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <span className="font-mono font-bold text-blue-800">{dc.agreement_id}</span>
                    <span className="mx-2 text-slate-900 font-medium">{dc.customer_name}</span>
                    <span className="text-slate-600">{dc.client_name} · </span>
                    <span className="font-mono text-slate-700">
                      POS {formatPaise(dc.principal_outstanding_paise)} · Net Paid {formatPaise(dc.net_paid_paise)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      value={chosenTarget}
                      onChange={(e) =>
                        setDowngradeTargetMap((prev) => ({
                          ...prev,
                          [dc.id]: e.target.value as
                            | 'PARTIALLY_PAID'
                            | 'UNPAID'
                            | 'PENDING_SETTLEMENT_REVIEW',
                        }))
                      }
                      className="px-2.5 py-1.5 border border-slate-300 rounded text-xs bg-white"
                    >
                      <option value="PARTIALLY_PAID">Downgrade to PARTIALLY_PAID</option>
                      <option value="UNPAID">Downgrade to UNPAID</option>
                      <option value="PENDING_SETTLEMENT_REVIEW">Move to PENDING_SETTLEMENT_REVIEW</option>
                    </select>
                    <button
                      onClick={() =>
                        setPendingModal({
                          type: 'DOWNGRADE_SETTLEMENT',
                          caseRecord: dc,
                          targetSettlementStatus: chosenTarget,
                        })
                      }
                      disabled={busy}
                      className="px-3 py-1.5 bg-red-700 hover:bg-red-800 text-white text-xs font-medium rounded-md cursor-pointer whitespace-nowrap"
                    >
                      Confirm Downgrade
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Pending Full Settlement Confirmations (Management Only) */}
      {isMgmt && pendingSettlementCases.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <ShieldCheck className="w-4 h-4 text-blue-700" />
            <span>Pending Full Settlement Confirmation ({pendingSettlementCases.length})</span>
          </div>
          <p className="text-xs text-slate-500">
            Partial payments never auto-settle a case. Management must explicitly confirm full settlement to mark a case &quot;Closed Settled (FULLY_SETTLED)&quot; and lock it.
          </p>
          <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
            {pendingSettlementCases.map((c) => (
              <div
                key={c.id}
                className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div>
                  <span className="font-mono font-bold text-blue-800">{c.agreement_id}</span>
                  <span className="mx-2 text-slate-900 font-medium">{c.customer_name}</span>
                  <span className="font-mono text-slate-600">
                    POS {formatPaise(c.principal_outstanding_paise)}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={settlementRemarks[c.id] || ''}
                    onChange={(e) =>
                      setSettlementRemarks((prev) => ({ ...prev, [c.id]: e.target.value }))
                    }
                    placeholder="Settlement verification note..."
                    className="px-2.5 py-1.5 border border-slate-300 rounded text-xs"
                  />
                  <button
                    onClick={() => setPendingModal({ type: 'SETTLEMENT', caseRecord: c })}
                    disabled={busy}
                    className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium rounded-md cursor-pointer whitespace-nowrap"
                  >
                    Confirm Fully Settled
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Transaction Filter Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-center">
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && loadPayments()}
          placeholder="Search Agreement ID or Ref..."
          className="px-3 py-1.5 text-sm border border-slate-300 rounded-md"
        />
        <select
          value={paymentType}
          onChange={(e) => setPaymentType(e.target.value)}
          className="px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
        >
          <option value="">All Payment Types</option>
          <option value="DAC">DAC</option>
          <option value="ECS">ECS</option>
          <option value="SPECIAL">SPECIAL</option>
        </select>
        <select
          value={decisionFilter}
          onChange={(e) => setDecisionFilter(e.target.value)}
          className="px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
        >
          <option value="">All Decisions</option>
          <option value="PENDING_REVIEW">Pending Review</option>
          <option value="PAID">Paid</option>
          <option value="UNPAID">Unpaid</option>
          <option value="REVERSED">Reversed</option>
        </select>
        <select
          value={attrFilter}
          onChange={(e) => setAttrFilter(e.target.value)}
          className="px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
        >
          <option value="">All Attribution States</option>
          <option value="ATTRIBUTED">Attributed</option>
          <option value="UNATTRIBUTED_EXCEPTION">Unattributed Exception</option>
          <option value="AMBIGUOUS_CONFLICT">Ambiguous Conflict</option>
        </select>
        <div className="flex items-center justify-end gap-2">
          <button
            onClick={loadPayments}
            className="px-3 py-1.5 bg-slate-900 text-white text-xs font-medium rounded-md flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Apply</span>
          </button>
        </div>
      </div>

      {/* Transaction Ledger */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
              <tr>
                <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">Source Ref</th>
                <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">Agreement / Customer</th>
                <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">Type</th>
                <th className="text-right font-medium px-3 py-2.5 whitespace-nowrap">Amount</th>
                <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">Actual Time (IST)</th>
                <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">Attributed Owner</th>
                <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">Decision</th>
                {isMgmt && <th className="text-right font-medium px-3 py-2.5 whitespace-nowrap">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={isMgmt ? 8 : 7} className="px-4 py-8 text-center text-xs text-slate-500">
                    Loading payment ledger...
                  </td>
                </tr>
              ) : transactions.length === 0 ? (
                <tr>
                  <td colSpan={isMgmt ? 8 : 7} className="px-4 py-10 text-center text-xs text-slate-500">
                    No payment transactions match these filters.
                  </td>
                </tr>
              ) : (
                transactions.map((tx) => (
                  <tr key={tx.id} className="hover:bg-slate-50 align-top">
                    <td className="px-3 py-2.5 font-mono text-xs font-semibold text-slate-900 whitespace-nowrap">
                      {tx.source_reference}
                    </td>
                    <td className="px-3 py-2.5 text-xs">
                      <div className="font-mono font-semibold text-blue-800">{tx.agreement_id}</div>
                      <div className="text-slate-600">{tx.customer_name}</div>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs font-semibold text-slate-800 whitespace-nowrap">
                      {tx.payment_type}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-xs font-bold text-slate-900 whitespace-nowrap">
                      {formatPaise(tx.amount_paise)}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-slate-600 whitespace-nowrap">
                      {formatIstDateTime(tx.actual_payment_at)}
                    </td>
                    <td className="px-3 py-2.5 text-xs">
                      {tx.attribution_status === 'ATTRIBUTED' ? (
                        <div className="font-medium text-slate-900">{tx.attributed_owner_name || '—'}</div>
                      ) : (
                        <div className="space-y-1.5">
                          <div className="text-amber-700 font-semibold flex items-center gap-1">
                            <AlertTriangle className="w-3.5 h-3.5" />
                            <span>{tx.attribution_status}</span>
                          </div>
                          {isMgmt && (
                            <div className="flex items-center gap-1">
                              <select
                                value={resolveOwnerMap[tx.id] || ''}
                                onChange={(e) =>
                                  setResolveOwnerMap((prev) => ({ ...prev, [tx.id]: e.target.value }))
                                }
                                className="px-2 py-1 text-xs border border-slate-300 rounded bg-white"
                              >
                                <option value="">Assign owner...</option>
                                {executives.map((ex) => (
                                  <option key={ex.id} value={ex.id}>
                                    {ex.name}
                                  </option>
                                ))}
                              </select>
                              <button
                                onClick={() => {
                                  const oid = Number(resolveOwnerMap[tx.id]);
                                  if (!oid) {
                                    setError('Select an executive before resolving attribution.');
                                    return;
                                  }
                                  const ex = executives.find((e) => e.id === oid);
                                  setPendingModal({
                                    type: 'RESOLVE_ATTR',
                                    tx,
                                    ownerId: oid,
                                    ownerName: ex?.name || `Executive #${oid}`,
                                  });
                                }}
                                className="px-2 py-1 bg-slate-900 text-white text-[11px] rounded cursor-pointer"
                              >
                                Resolve
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-xs font-semibold whitespace-nowrap">
                      <span
                        className={
                          tx.decision === 'PAID'
                            ? 'text-emerald-700'
                            : tx.decision === 'REVERSED'
                              ? 'text-red-700'
                              : tx.decision === 'UNPAID'
                                ? 'text-slate-600'
                                : 'text-amber-700'
                        }
                      >
                        {tx.decision}
                      </span>
                    </td>
                    {isMgmt && (
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1.5">
                          {tx.decision !== 'REVERSED' && tx.decision !== 'PAID' && (
                            <button
                              onClick={() => setPendingModal({ type: 'DECISION', tx, decision: 'PAID' })}
                              disabled={busy}
                              className="px-2 py-1 bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-medium rounded flex items-center gap-1 cursor-pointer"
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              <span>Paid</span>
                            </button>
                          )}
                          {tx.decision !== 'REVERSED' && tx.decision !== 'UNPAID' && (
                            <button
                              onClick={() => setPendingModal({ type: 'DECISION', tx, decision: 'UNPAID' })}
                              disabled={busy}
                              className="px-2 py-1 bg-slate-200 hover:bg-slate-300 text-slate-800 text-[11px] font-medium rounded flex items-center gap-1 cursor-pointer"
                            >
                              <XCircle className="w-3 h-3" />
                              <span>Unpaid</span>
                            </button>
                          )}
                          {tx.decision !== 'REVERSED' && (
                            <button
                              onClick={() => setPendingModal({ type: 'REVERSE', tx })}
                              className="px-2 py-1 text-red-700 border border-red-200 hover:bg-red-50 text-[11px] font-medium rounded flex items-center gap-1 cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>Reverse</span>
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {isMgmt && batches.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-2">
          <h3 className="text-xs font-semibold text-slate-800 uppercase tracking-wide">
            Recent Payment Import Batches
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="text-left py-2">Batch</th>
                  <th className="text-left py-2">File</th>
                  <th className="text-left py-2">Client</th>
                  <th className="text-right py-2">Valid</th>
                  <th className="text-right py-2">Errors</th>
                  <th className="text-left py-2 pl-4">Status</th>
                  <th className="text-left py-2 pl-4">Uploaded (IST)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {batches.map((b) => (
                  <tr key={String(b.id)}>
                    <td className="py-2 font-mono">#{String(b.id)}</td>
                    <td className="py-2">{String(b.file_name)}</td>
                    <td className="py-2">{String(b.client_name)}</td>
                    <td className="py-2 text-right font-mono text-emerald-700">{String(b.valid_rows)}</td>
                    <td className="py-2 text-right font-mono text-red-700">{String(b.error_rows)}</td>
                    <td className="py-2 pl-4 font-mono">{String(b.status || 'COMMITTED')}</td>
                    <td className="py-2 pl-4 font-mono text-slate-500">
                      {formatIstDateTime(String(b.created_at))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <ConfirmActionModal
        open={Boolean(pendingModal)}
        title={
          pendingModal?.type === 'DECISION'
            ? `Mark Payment ${pendingModal.decision}`
            : pendingModal?.type === 'REVERSE'
              ? 'Reverse Payment Transaction'
              : pendingModal?.type === 'RESOLVE_ATTR'
                ? 'Resolve Payment Attribution'
                : pendingModal?.type === 'SETTLEMENT'
                  ? 'Confirm Full Settlement (Closed Settled)'
                  : pendingModal?.type === 'DOWNGRADE_SETTLEMENT'
                    ? 'Confirm Settlement Downgrade'
                    : 'Commit Staged Payment Import Batch'
        }
        summary={
          pendingModal?.type === 'DECISION'
            ? `Confirm marking transaction ${pendingModal.tx.source_reference} as ${pendingModal.decision}. This updates collection totals and settlement eligibility.`
            : pendingModal?.type === 'REVERSE'
              ? `Reversing ${pendingModal.tx.source_reference} logs an immutable reversal entry and excludes the amount from confirmed collection.`
              : pendingModal?.type === 'RESOLVE_ATTR'
                ? `Assign payment attribution for ${pendingModal.tx.source_reference} to ${pendingModal.ownerName}.`
                : pendingModal?.type === 'SETTLEMENT'
                  ? `Confirming full settlement marks agreement ${pendingModal.caseRecord.agreement_id} as "Closed Settled (FULLY_SETTLED)" and locks it from further assignment.`
                  : pendingModal?.type === 'DOWNGRADE_SETTLEMENT'
                    ? `Confirm downgrading agreement ${pendingModal.caseRecord.agreement_id} from FULLY_SETTLED to ${pendingModal.targetSettlementStatus}. This clears the discrepancy flag and returns the case to active/review handling.`
                    : pendingModal?.type === 'COMMIT_WIZARD'
                      ? `Commit ${pendingModal.validRows} validated payment transaction(s) into the collection ledger for Paid/Unpaid verification.`
                      : ''
        }
        details={
          pendingModal && 'tx' in pendingModal
            ? [
                { label: 'Source Ref', value: pendingModal.tx.source_reference },
                { label: 'Agreement ID', value: pendingModal.tx.agreement_id },
                { label: 'Stream / Amount', value: `${pendingModal.tx.payment_type} · ${formatPaise(pendingModal.tx.amount_paise)}` },
              ]
            : pendingModal?.type === 'SETTLEMENT'
              ? [
                  { label: 'Agreement ID', value: pendingModal.caseRecord.agreement_id },
                  { label: 'Customer', value: pendingModal.caseRecord.customer_name },
                  { label: 'POS', value: formatPaise(pendingModal.caseRecord.principal_outstanding_paise) },
                ]
              : pendingModal?.type === 'DOWNGRADE_SETTLEMENT'
                ? [
                    { label: 'Agreement ID', value: pendingModal.caseRecord.agreement_id },
                    { label: 'Target Status', value: pendingModal.targetSettlementStatus },
                    { label: 'Net Paid', value: formatPaise(pendingModal.caseRecord.net_paid_paise) },
                  ]
                : pendingModal?.type === 'COMMIT_WIZARD'
                  ? [
                      { label: 'Batch ID', value: `#${pendingModal.batchId}` },
                      { label: 'Valid Rows', value: String(pendingModal.validRows) },
                      { label: 'Skipped Errors', value: String(pendingModal.errorRows) },
                    ]
                  : []
        }
        confirmLabel={
          pendingModal?.type === 'REVERSE'
            ? 'Confirm Reversal'
            : pendingModal?.type === 'DOWNGRADE_SETTLEMENT'
              ? 'Confirm Downgrade'
              : pendingModal?.type === 'DECISION'
                ? `Mark ${pendingModal.decision}`
                : pendingModal?.type === 'SETTLEMENT'
                  ? 'Confirm Closed Settled'
                  : 'Confirm Action'
        }
        confirmTone={
          pendingModal?.type === 'REVERSE' || pendingModal?.type === 'DOWNGRADE_SETTLEMENT'
            ? 'danger'
            : 'emerald'
        }
        showRemarks={pendingModal?.type !== 'COMMIT_WIZARD'}
        requireRemarks={pendingModal?.type === 'REVERSE' || pendingModal?.type === 'DOWNGRADE_SETTLEMENT'}
        initialRemarks={
          pendingModal?.type === 'SETTLEMENT'
            ? settlementRemarks[pendingModal.caseRecord.id] || ''
            : ''
        }
        remarksLabel={
          pendingModal?.type === 'REVERSE'
            ? 'Reversal Reason'
            : pendingModal?.type === 'DOWNGRADE_SETTLEMENT'
              ? 'Downgrade Reason'
              : 'Audit Remarks'
        }
        busy={busy}
        onConfirm={executeConfirmModal}
        onCancel={() => setPendingModal(null)}
      />
    </div>
  );
};
