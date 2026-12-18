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
import { apiFetch, downloadWithAuth, getAuthToken } from '../lib/api';
import { formatIstDateTime, formatNumber, formatPaise } from '../lib/format';
import type { AuthUser, CaseRecord, ClientRecord } from '../types';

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
}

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
  });
  const [batches, setBatches] = useState<Array<Record<string, unknown>>>([]);
  const [executives, setExecutives] = useState<Array<{ id: number; name: string }>>([]);
  const [pendingSettlementCases, setPendingSettlementCases] = useState<CaseRecord[]>([]);

  // Filters
  const [paymentType, setPaymentType] = useState('');
  const [decisionFilter, setDecisionFilter] = useState('');
  const [attrFilter, setAttrFilter] = useState('');
  const [search, setSearch] = useState('');

  // Upload state
  const [uploadClientId, setUploadClientId] = useState<number>(selectedClientId || clients[0]?.id || 0);
  const [file, setFile] = useState<File | null>(null);
  const [uploadResult, setUploadResult] = useState<{
    batchId: number;
    validRows: number;
    errorRows: number;
    exceptionRows: number;
    errors: Array<{ rowNumber: number; errorMessage: string }>;
  } | null>(null);

  // Resolution / reversal inputs
  const [resolveOwnerMap, setResolveOwnerMap] = useState<Record<number, string>>({});
  const [reverseReasonMap, setReverseReasonMap] = useState<Record<number, string>>({});
  const [confirmReverseId, setConfirmReverseId] = useState<number | null>(null);
  const [settlementRemarks, setSettlementRemarks] = useState<Record<number, string>>({});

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
      }>(`/api/v1/payments?${p.toString()}`);
      setTransactions(res.transactions);
      setTotals(res.totals);
      setBatches(res.batches);

      if (isMgmt) {
        const qs = selectedClientId ? `?clientId=${selectedClientId}` : '';
        const [exRes, setRes] = await Promise.all([
          apiFetch<{ executives: Array<{ id: number; name: string }> }>(`/api/v1/users/executives${qs}`),
          apiFetch<{ rows: CaseRecord[] }>(
            `/api/v1/cases?paidState=PENDING_SETTLEMENT${selectedClientId ? `&clientId=${selectedClientId}` : ''}`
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

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file || !uploadClientId) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    setUploadResult(null);
    try {
      const fd = new FormData();
      fd.append('clientId', String(uploadClientId));
      fd.append('file', file);
      const token = getAuthToken();
      const resp = await fetch('/api/v1/payments/upload', {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: fd,
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || 'Payment upload failed.');
      setUploadResult(json);
      setFile(null);
      setMessage(
        `Uploaded Batch #${json.batchId}: ${json.validRows} valid row(s) queued for Paid/Unpaid review, ${json.errorRows} error(s).`
      );
      await loadPayments();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleDecision = async (txId: number, decision: 'PAID' | 'UNPAID') => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/v1/payments/${txId}/decision`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      setMessage(`Transaction #${txId} marked ${decision}.`);
      await loadPayments();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update decision.');
    } finally {
      setBusy(false);
    }
  };

  const handleReverse = async (txId: number) => {
    const reason = (reverseReasonMap[txId] || '').trim();
    if (!reason) {
      setError('Reversal reason is mandatory.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/v1/payments/${txId}/reverse`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      });
      setConfirmReverseId(null);
      setMessage(`Transaction #${txId} reversed via separate reversal entry.`);
      await loadPayments();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reversal failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleResolveAttribution = async (txId: number) => {
    const ownerId = Number(resolveOwnerMap[txId]);
    if (!ownerId) {
      setError('Select an executive before resolving attribution.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/v1/payments/${txId}/resolve-attribution`, {
        method: 'POST',
        body: JSON.stringify({ ownerId }),
      });
      setMessage(`Attribution resolved for transaction #${txId}.`);
      await loadPayments();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Attribution resolution failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmSettlement = async (caseId: number) => {
    setBusy(true);
    setError(null);
    try {
      await apiFetch('/api/v1/payments/settlements/confirm', {
        method: 'POST',
        body: JSON.stringify({
          caseId,
          remarks: settlementRemarks[caseId] || 'Management verified full settlement',
        }),
      });
      setMessage(`Case #${caseId} marked "Already Paid" and locked.`);
      await loadPayments();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Settlement confirmation failed.');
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

      {/* Management Payment Upload Panel */}
      {isMgmt && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Import Payment Verification Sheet</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Strict validation: missing dates/times or negative amounts are rejected (never guessed). Ownership is resolved by exact payment timestamp.
              </p>
            </div>
            <button
              onClick={() =>
                downloadWithAuth('/api/v1/payments/template.csv', 'payment_upload_template.csv')
              }
              className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-md flex items-center gap-1.5 cursor-pointer whitespace-nowrap self-start"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Template CSV</span>
            </button>
          </div>

          <form onSubmit={handleUpload} className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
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
                <span>{busy ? 'Importing...' : 'Upload & Attribute Payments'}</span>
              </button>
            </div>
          </form>

          {uploadResult && uploadResult.errorRows > 0 && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-xs space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-amber-900">
                  {uploadResult.errorRows} invalid payment row(s) flagged
                </span>
                <button
                  onClick={() =>
                    downloadWithAuth(
                      `/api/v1/payments/batches/${uploadResult.batchId}/errors.csv`,
                      `payment_errors_${uploadResult.batchId}.csv`
                    )
                  }
                  className="text-blue-700 hover:underline font-medium cursor-pointer"
                >
                  Download Error CSV
                </button>
              </div>
              <ul className="list-disc pl-4 text-amber-800 space-y-0.5">
                {uploadResult.errors.slice(0, 5).map((err) => (
                  <li key={err.rowNumber}>
                    Row {err.rowNumber}: {err.errorMessage}
                  </li>
                ))}
              </ul>
            </div>
          )}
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
            Partial payments never auto-settle a case. Management must explicitly confirm full settlement to mark a case "Already Paid" and lock it.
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
                    onClick={() => handleConfirmSettlement(c.id)}
                    disabled={busy}
                    className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium rounded-md cursor-pointer whitespace-nowrap"
                  >
                    Confirm Already Paid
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
                                onClick={() => handleResolveAttribution(tx.id)}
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
                              onClick={() => handleDecision(tx.id, 'PAID')}
                              disabled={busy}
                              className="px-2 py-1 bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-medium rounded flex items-center gap-1 cursor-pointer"
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              <span>Paid</span>
                            </button>
                          )}
                          {tx.decision !== 'REVERSED' && tx.decision !== 'UNPAID' && (
                            <button
                              onClick={() => handleDecision(tx.id, 'UNPAID')}
                              disabled={busy}
                              className="px-2 py-1 bg-slate-200 hover:bg-slate-300 text-slate-800 text-[11px] font-medium rounded flex items-center gap-1 cursor-pointer"
                            >
                              <XCircle className="w-3 h-3" />
                              <span>Unpaid</span>
                            </button>
                          )}
                          {tx.decision !== 'REVERSED' && confirmReverseId !== tx.id && (
                            <button
                              onClick={() => setConfirmReverseId(tx.id)}
                              className="px-2 py-1 text-red-700 border border-red-200 hover:bg-red-50 text-[11px] font-medium rounded flex items-center gap-1 cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>Reverse</span>
                            </button>
                          )}
                        </div>
                        {confirmReverseId === tx.id && (
                          <div className="mt-2 flex items-center justify-end gap-1">
                            <input
                              type="text"
                              value={reverseReasonMap[tx.id] || ''}
                              onChange={(e) =>
                                setReverseReasonMap((prev) => ({ ...prev, [tx.id]: e.target.value }))
                              }
                              placeholder="Reversal reason*"
                              className="px-2 py-1 text-xs border border-red-300 rounded w-36"
                            />
                            <button
                              onClick={() => handleReverse(tx.id)}
                              disabled={busy}
                              className="px-2 py-1 bg-red-700 text-white text-[11px] rounded cursor-pointer"
                            >
                              Confirm
                            </button>
                            <button
                              onClick={() => setConfirmReverseId(null)}
                              className="px-1.5 py-1 text-xs text-slate-500 cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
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
    </div>
  );
};
