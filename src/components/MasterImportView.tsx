import React, { useEffect, useState } from 'react';
import { Upload, Download, CheckCircle2, AlertCircle, FileSpreadsheet } from 'lucide-react';
import { apiFetch, downloadWithAuth } from '../lib/api';
import { formatIstDateTime, formatNumber, formatPaise } from '../lib/format';
import type { ClientRecord } from '../types';

interface MasterImportViewProps {
  clients: ClientRecord[];
  selectedClientId: number | null;
  onImportComplete: () => void;
}

const TARGET_FIELDS = [
  { key: 'agreement_id', label: 'Agreement ID', required: true },
  { key: 'customer_name', label: 'Customer Name', required: true },
  { key: 'principal_outstanding', label: 'Principal Outstanding (POS)', required: true },
  { key: 'emi_amount', label: 'EMI Amount', required: false },
  { key: 'approximate_foreclosure_amount', label: 'Foreclosure Amount', required: false },
  { key: 'mobile_number', label: 'Mobile Number', required: false },
  { key: 'city', label: 'City', required: false },
  { key: 'bucket', label: 'Bucket', required: false },
  { key: 'case_age_days', label: 'Case Age (Days)', required: false },
  { key: 'current_owner', label: 'Current Owner (Optional Ownership Check)', required: false },
];

export const MasterImportView: React.FC<MasterImportViewProps> = ({
  clients,
  selectedClientId,
  onImportComplete,
}) => {
  const [clientId, setClientId] = useState<number>(selectedClientId || clients[0]?.id || 0);
  const [file, setFile] = useState<File | null>(null);
  const [step, setStep] = useState<'UPLOAD' | 'MAP' | 'PREVIEW' | 'DONE'>('UPLOAD');

  const [batchId, setBatchId] = useState<number | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [validation, setValidation] = useState<{
    totalRows: number;
    insertCount: number;
    updateCount: number;
    errorCount: number;
    previewItems: Array<Record<string, unknown>>;
    errors: Array<{ rowNumber: number; agreementId: string; errorCode?: string; errorMessage: string }>;
  } | null>(null);

  const [commitResult, setCommitResult] = useState<{ inserted: number; updated: number } | null>(null);
  const [batches, setBatches] = useState<Array<Record<string, unknown>>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (selectedClientId) setClientId(selectedClientId);
    else if (!clientId && clients[0]?.id) setClientId(clients[0].id);
  }, [selectedClientId, clients]);

  const loadBatches = async () => {
    try {
      const res = await apiFetch<{ batches: Array<Record<string, unknown>> }>('/api/v1/imports/batches');
      setBatches(res.batches);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadBatches();
  }, []);

  const handleParse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file || !clientId) {
      setError('Select a client and choose a CSV, XLS, or XLSX file.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('clientId', String(clientId));
      fd.append('file', file);
      const res = await apiFetch<{
        batchId: number;
        headers: string[];
        suggestedMapping: Record<string, string>;
      }>('/api/v1/imports/master/parse', {
        method: 'POST',
        body: fd,
      });
      setBatchId(res.batchId);
      setHeaders(res.headers);
      setMapping(res.suggestedMapping);
      setStep('MAP');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not parse spreadsheet.');
    } finally {
      setBusy(false);
    }
  };

  const handleValidate = async () => {
    if (!batchId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<typeof validation>(`/api/v1/imports/master/${batchId}/validate`, {
        method: 'POST',
        body: JSON.stringify({ mapping }),
      });
      setValidation(res);
      setStep('PREVIEW');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Validation failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleCommit = async (skipErrors: boolean) => {
    if (!batchId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ inserted: number; updated: number }>(
        `/api/v1/imports/master/${batchId}/commit`,
        {
          method: 'POST',
          body: JSON.stringify({ skipErrors }),
        }
      );
      setCommitResult(res);
      setStep('DONE');
      loadBatches();
      onImportComplete();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Commit failed.');
    } finally {
      setBusy(false);
    }
  };

  const resetWizard = () => {
    setFile(null);
    setBatchId(null);
    setValidation(null);
    setCommitResult(null);
    setStep('UPLOAD');
    setError(null);
  };

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 pb-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Master Allocation Spreadsheet Import
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Upserts unique Agreement IDs per client, logs attribute changes, and preserves historical case ownership.
            </p>
          </div>
          <button
            onClick={() => downloadWithAuth('/api/v1/imports/master/template.csv', 'master_allocation_template.csv')}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-md flex items-center gap-1.5 self-start cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Download CSV Template</span>
          </button>
        </div>

        {/* Step Indicator */}
        <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
          <span className={step === 'UPLOAD' ? 'text-blue-700 font-semibold' : ''}>1. Upload File</span>
          <span>/</span>
          <span className={step === 'MAP' ? 'text-blue-700 font-semibold' : ''}>2. Map Columns</span>
          <span>/</span>
          <span className={step === 'PREVIEW' ? 'text-blue-700 font-semibold' : ''}>3. Validate &amp; Preview</span>
          <span>/</span>
          <span className={step === 'DONE' ? 'text-emerald-700 font-semibold' : ''}>4. Committed</span>
        </div>

        {error && (
          <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {step === 'UPLOAD' && (
          <form onSubmit={handleParse} className="space-y-4 max-w-xl">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Target Financial Client
              </label>
              <select
                value={clientId}
                onChange={(e) => setClientId(Number(e.target.value))}
                required
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                {clients.length === 0 && <option value={0}>No clients created yet — add one in Clients &amp; Team</option>}
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.code})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Master Allocation File (.xlsx, .xls, .csv)
              </label>
              <input
                type="file"
                accept=".csv,.xls,.xlsx"
                onChange={(e) => setFile(e.target.files?.[0] || null)}
                className="block w-full text-sm text-slate-700 file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border file:border-slate-300 file:text-xs file:font-medium file:bg-slate-50 file:text-slate-700 hover:file:bg-slate-100"
              />
            </div>

            <button
              type="submit"
              disabled={busy || clients.length === 0}
              className="px-4 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-sm font-medium rounded-lg flex items-center gap-2 cursor-pointer"
            >
              <Upload className="w-4 h-4" />
              <span>{busy ? 'Reading Spreadsheet...' : 'Parse & Inspect Columns'}</span>
            </button>
          </form>
        )}

        {step === 'MAP' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {TARGET_FIELDS.map((f) => (
                <div key={f.key} className="border border-slate-200 rounded-lg p-3">
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {f.label} {f.required && <span className="text-red-600">*</span>}
                  </label>
                  <select
                    value={mapping[f.key] || ''}
                    onChange={(e) => setMapping((prev) => ({ ...prev, [f.key]: e.target.value }))}
                    className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">-- Not Mapped --</option>
                    {headers.map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>

            <div className="flex items-center gap-3">
              <button
                onClick={handleValidate}
                disabled={busy}
                className="px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium rounded-lg cursor-pointer"
              >
                {busy ? 'Validating Rows...' : 'Run Validation & Preview'}
              </button>
              <button
                onClick={resetWizard}
                className="px-3 py-2 text-sm text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {step === 'PREVIEW' && validation && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="border border-slate-200 rounded-lg p-3">
                <div className="text-xs text-slate-500">Total Rows</div>
                <div className="text-xl font-bold font-mono tabular-nums text-slate-900">
                  {formatNumber(validation.totalRows)}
                </div>
              </div>
              <div className="border border-slate-200 rounded-lg p-3">
                <div className="text-xs text-slate-500">New Cases (Insert)</div>
                <div className="text-xl font-bold font-mono tabular-nums text-emerald-700">
                  {formatNumber(validation.insertCount)}
                </div>
              </div>
              <div className="border border-slate-200 rounded-lg p-3">
                <div className="text-xs text-slate-500">Existing (Update Attrs)</div>
                <div className="text-xl font-bold font-mono tabular-nums text-blue-700">
                  {formatNumber(validation.updateCount)}
                </div>
              </div>
              <div className="border border-slate-200 rounded-lg p-3">
                <div className="text-xs text-slate-500">Validation Errors</div>
                <div className="text-xl font-bold font-mono tabular-nums text-red-700">
                  {formatNumber(validation.errorCount)}
                </div>
              </div>
            </div>

            {validation.errorCount > 0 && batchId && (
              <div className="border border-red-200 bg-red-50 rounded-lg p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold text-red-800">
                    {validation.errorCount} row(s) failed strict validation
                  </span>
                  <button
                    onClick={() =>
                      downloadWithAuth(
                        `/api/v1/imports/${batchId}/errors.csv`,
                        `import_errors_${batchId}.csv`
                      )
                    }
                    className="px-3 py-1 bg-white border border-red-300 text-red-800 text-xs font-medium rounded-md flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download Error Report</span>
                  </button>
                </div>
                <ul className="text-xs text-red-700 space-y-1 max-h-32 overflow-y-auto font-mono">
                  {validation.errors.map((er, i) => (
                    <li key={i}>
                      Row {er.rowNumber} ({er.agreementId || 'blank'})
                      {er.errorCode ? ` [${er.errorCode}]` : ''}: {er.errorMessage}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="border border-slate-200 rounded-lg overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium">Row</th>
                    <th className="text-left px-3 py-2 font-medium">Action</th>
                    <th className="text-left px-3 py-2 font-medium">Agreement ID</th>
                    <th className="text-left px-3 py-2 font-medium">Customer</th>
                    <th className="text-left px-3 py-2 font-medium">City</th>
                    <th className="text-left px-3 py-2 font-medium">Bucket</th>
                    <th className="text-right px-3 py-2 font-medium">POS</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {validation.previewItems.map((it, idx) => (
                    <tr key={idx}>
                      <td className="px-3 py-2 font-mono">{String(it.rowNumber)}</td>
                      <td className="px-3 py-2 font-semibold text-slate-800">{String(it.action)}</td>
                      <td className="px-3 py-2 font-mono">{String(it.agreementId)}</td>
                      <td className="px-3 py-2">{String(it.customerName)}</td>
                      <td className="px-3 py-2">{String(it.city || '—')}</td>
                      <td className="px-3 py-2">{String(it.bucket || '—')}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {formatPaise(Number(it.posPaise))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {validation.errorCount === 0 ? (
                <button
                  onClick={() => handleCommit(false)}
                  disabled={busy}
                  className="px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium rounded-lg cursor-pointer"
                >
                  {busy ? 'Committing Transaction...' : 'Confirm & Commit Master Import'}
                </button>
              ) : (
                validation.insertCount + validation.updateCount > 0 && (
                  <button
                    onClick={() => handleCommit(true)}
                    disabled={busy}
                    className="px-4 py-2 bg-amber-700 hover:bg-amber-800 text-white text-sm font-medium rounded-lg cursor-pointer"
                  >
                    {busy
                      ? 'Committing Valid Rows...'
                      : `Skip ${validation.errorCount} Invalid & Commit ${validation.insertCount + validation.updateCount} Valid Rows`}
                  </button>
                )
              )}
              <button
                onClick={() => setStep('MAP')}
                className="px-3 py-2 text-sm text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Adjust Mapping
              </button>
              <button
                onClick={resetWizard}
                className="px-3 py-2 text-sm text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {step === 'DONE' && commitResult && (
          <div className="p-6 bg-emerald-50 border border-emerald-200 rounded-lg space-y-3">
            <div className="flex items-center gap-2 text-emerald-800 font-semibold text-base">
              <CheckCircle2 className="w-5 h-5" />
              <span>Master Allocation Batch Committed</span>
            </div>
            <p className="text-sm text-emerald-900">
              Inserted <strong>{formatNumber(commitResult.inserted)}</strong> new case(s) and updated{' '}
              <strong>{formatNumber(commitResult.updated)}</strong> existing case(s) with full attribute history.
            </p>
            <button
              onClick={resetWizard}
              className="px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium rounded-lg cursor-pointer"
            >
              Import Another Spreadsheet
            </button>
          </div>
        )}
      </div>

      {/* Import History */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center gap-2">
          <FileSpreadsheet className="w-4 h-4 text-slate-500" />
          <h3 className="text-sm font-semibold text-slate-900">Import Batch History</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
              <tr>
                <th className="text-left font-medium px-4 py-2.5">Batch</th>
                <th className="text-left font-medium px-4 py-2.5">File</th>
                <th className="text-left font-medium px-4 py-2.5">Client</th>
                <th className="text-right font-medium px-4 py-2.5">Inserted</th>
                <th className="text-right font-medium px-4 py-2.5">Updated</th>
                <th className="text-right font-medium px-4 py-2.5">Errors</th>
                <th className="text-left font-medium px-4 py-2.5">Status</th>
                <th className="text-left font-medium px-4 py-2.5">Uploaded (IST)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {batches.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-sm text-slate-500">
                    No import batches recorded yet.
                  </td>
                </tr>
              ) : (
                batches.map((b) => (
                  <tr key={String(b.id)}>
                    <td className="px-4 py-2.5 font-mono text-xs">#{String(b.id)}</td>
                    <td className="px-4 py-2.5 text-slate-900">{String(b.file_name)}</td>
                    <td className="px-4 py-2.5 text-slate-700">{String(b.client_name)}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-emerald-700">
                      {formatNumber(Number(b.inserted_rows))}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-blue-700">
                      {formatNumber(Number(b.updated_rows))}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-red-700">
                      {formatNumber(Number(b.error_rows))}
                    </td>
                    <td className="px-4 py-2.5 text-xs font-medium">{String(b.status)}</td>
                    <td className="px-4 py-2.5 text-xs font-mono text-slate-500">
                      {formatIstDateTime(String(b.created_at))}
                    </td>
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
