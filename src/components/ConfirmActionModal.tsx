import React, { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';

export interface ConfirmActionDetail {
  label: string;
  value: string;
}

interface ConfirmActionModalProps {
  open: boolean;
  title: string;
  summary: string;
  details?: ConfirmActionDetail[];
  confirmLabel?: string;
  confirmTone?: 'primary' | 'danger' | 'amber' | 'emerald';
  showRemarks?: boolean;
  requireRemarks?: boolean;
  remarksLabel?: string;
  remarksPlaceholder?: string;
  initialRemarks?: string;
  busy?: boolean;
  error?: string | null;
  onConfirm: (remarks: string) => void | Promise<void>;
  onCancel: () => void;
}

export const ConfirmActionModal: React.FC<ConfirmActionModalProps> = ({
  open,
  title,
  summary,
  details = [],
  confirmLabel = 'Confirm Action',
  confirmTone = 'primary',
  showRemarks = true,
  requireRemarks = false,
  remarksLabel = 'Audit Remarks / Reason',
  remarksPlaceholder = 'Enter operational remarks for audit log...',
  initialRemarks = '',
  busy = false,
  error = null,
  onConfirm,
  onCancel,
}) => {
  const [remarks, setRemarks] = useState(initialRemarks);

  useEffect(() => {
    if (open) {
      setRemarks(initialRemarks);
    }
  }, [open, initialRemarks]);

  if (!open) return null;

  const toneClasses: Record<NonNullable<ConfirmActionModalProps['confirmTone']>, string> = {
    primary: 'bg-blue-700 hover:bg-blue-800 text-white',
    danger: 'bg-red-700 hover:bg-red-800 text-white',
    amber: 'bg-amber-700 hover:bg-amber-800 text-white',
    emerald: 'bg-emerald-700 hover:bg-emerald-800 text-white',
  };

  const trimmed = remarks.trim();
  const canConfirm = !busy && (!requireRemarks || trimmed.length > 0);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="fixed inset-0 bg-slate-900/50"
        onClick={() => {
          if (!busy) onCancel();
        }}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-action-modal-title"
        className="relative z-10 w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            {confirmTone === 'danger' || confirmTone === 'amber' ? (
              <AlertTriangle
                className={`w-5 h-5 shrink-0 mt-0.5 ${
                  confirmTone === 'danger' ? 'text-red-600' : 'text-amber-600'
                }`}
              />
            ) : null}
            <h3
              id="confirm-action-modal-title"
              className="text-sm font-semibold text-slate-900 leading-snug"
            >
              {title}
            </h3>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            aria-label="Close confirmation dialog"
            className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <p className="text-sm text-slate-700 leading-relaxed">{summary}</p>

          {details.length > 0 && (
            <dl className="bg-slate-50 border border-slate-200 rounded-lg divide-y divide-slate-200 text-xs">
              {details.map((d) => (
                <div key={d.label} className="px-3 py-2 flex items-center justify-between gap-4">
                  <dt className="text-slate-500 font-medium">{d.label}</dt>
                  <dd className="text-slate-900 font-semibold font-mono tabular-nums text-right truncate">
                    {d.value}
                  </dd>
                </div>
              ))}
            </dl>
          )}

          {showRemarks && (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {remarksLabel}{' '}
                {requireRemarks ? (
                  <span className="text-red-600">*</span>
                ) : (
                  <span className="text-slate-400 font-normal">(optional)</span>
                )}
              </label>
              <textarea
                rows={3}
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                placeholder={remarksPlaceholder}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          )}

          {error && (
            <div className="p-2.5 bg-red-50 border border-red-200 text-red-700 text-xs rounded-lg">
              {error}
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="px-3.5 py-2 text-xs font-medium bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!canConfirm}
            onClick={() => onConfirm(trimmed)}
            className={`px-4 py-2 text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed ${toneClasses[confirmTone]}`}
          >
            {busy ? 'Processing...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
