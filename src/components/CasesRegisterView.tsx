import React, { useEffect, useState } from 'react';
import {
  Search,
  Download,
  RotateCcw,
  GitBranch,
  ChevronLeft,
  ChevronRight,
  SlidersHorizontal,
  Bookmark,
  Trash2,
} from 'lucide-react';
import { apiFetch, downloadWithAuth } from '../lib/api';
import { formatIstDate, formatNumber, formatPaise } from '../lib/format';
import type { AuthUser, CaseFilterState, CaseRecord } from '../types';
import { CaseDetailDrawer } from './CaseDetailDrawer';

interface SavedFilterItem {
  id: number;
  client_id: number | null;
  scope: string;
  name: string;
  filters: Record<string, string>;
}

interface CasesRegisterViewProps {
  user: AuthUser;
  selectedClientId: number | null;
  initialFilter?: CaseFilterState;
  onClearInitialFilter?: () => void;
  onSendToAllocation: (caseIds: number[], clientId: number) => void;
  onSendToRelease?: (caseIds: number[]) => void;
  onSendToTransfer?: (caseIds: number[]) => void;
}

export const CasesRegisterView: React.FC<CasesRegisterViewProps> = ({
  user,
  selectedClientId,
  initialFilter,
  onClearInitialFilter,
  onSendToAllocation,
  onSendToRelease,
  onSendToTransfer,
}) => {
  const isMgmt = user.role_code === 'MANAGEMENT';

  const [assignedState, setAssignedState] = useState(initialFilter?.assignedState || '');
  const [bucket, setBucket] = useState(initialFilter?.bucket || '');
  const [city, setCity] = useState(initialFilter?.city || '');
  const [ownerId, setOwnerId] = useState(initialFilter?.ownerId || '');
  const [paidState, setPaidState] = useState(initialFilter?.paidState || '');
  const [caseStatus, setCaseStatus] = useState('');
  const [minPos, setMinPos] = useState('');
  const [maxPos, setMaxPos] = useState('');
  const [minEmi, setMinEmi] = useState('');
  const [maxEmi, setMaxEmi] = useState('');
  const [minAge, setMinAge] = useState('');
  const [maxAge, setMaxAge] = useState('');
  const [agreementIds, setAgreementIds] = useState<string[]>(initialFilter?.agreementIds || []);
  const [search, setSearch] = useState(initialFilter?.search || '');
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [page, setPage] = useState(1);
  const [sortBy, setSortBy] = useState('updated_at');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const [rows, setRows] = useState<CaseRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPosPaise, setTotalPosPaise] = useState(0);
  const [buckets, setBuckets] = useState<string[]>([]);
  const [cities, setCities] = useState<string[]>([]);
  const [executives, setExecutives] = useState<Array<{ id: number; name: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [activeCaseId, setActiveCaseId] = useState<number | null>(null);

  // Saved Filter Presets
  const [savedFilters, setSavedFilters] = useState<SavedFilterItem[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState('');
  const [savingPresetOpen, setSavingPresetOpen] = useState(false);
  const [presetName, setPresetName] = useState('');

  useEffect(() => {
    if (initialFilter) {
      setAssignedState(initialFilter.assignedState || '');
      setBucket(initialFilter.bucket || '');
      setCity(initialFilter.city || '');
      setOwnerId(initialFilter.ownerId || '');
      setPaidState(initialFilter.paidState || '');
      setSearch(initialFilter.search || '');
      setAgreementIds(initialFilter.agreementIds || []);
      setPage(1);
    }
  }, [initialFilter]);

  useEffect(() => {
    if (assignedState === 'UNASSIGNED' || assignedState === 'READY_TO_ASSIGN') {
      setOwnerId('');
    }
  }, [assignedState]);

  const loadSavedFilters = () => {
    apiFetch<{ filters: SavedFilterItem[] }>('/api/v1/cases/saved-filters?scope=CASES')
      .then((res) => setSavedFilters(res.filters))
      .catch(() => {});
  };

  useEffect(() => {
    loadSavedFilters();
    if (isMgmt) {
      const qs = selectedClientId ? `?clientId=${selectedClientId}` : '';
      apiFetch<{ executives: Array<{ id: number; name: string }> }>(`/api/v1/users/executives${qs}`)
        .then((res) => setExecutives(res.executives))
        .catch(() => {});
    }
  }, [isMgmt, selectedClientId]);

  const buildQueryString = () => {
    const p = new URLSearchParams();
    if (selectedClientId) p.set('clientId', String(selectedClientId));
    if (assignedState) p.set('assignedState', assignedState);
    if (bucket) p.set('bucket', bucket);
    if (city) p.set('city', city);
    if (paidState) p.set('paidState', paidState);
    if (caseStatus) p.set('caseStatus', caseStatus);
    if (ownerId && assignedState !== 'UNASSIGNED') p.set('ownerId', ownerId);
    if (minPos.trim()) p.set('minPos', minPos.trim());
    if (maxPos.trim()) p.set('maxPos', maxPos.trim());
    if (minEmi.trim()) p.set('minEmi', minEmi.trim());
    if (maxEmi.trim()) p.set('maxEmi', maxEmi.trim());
    if (minAge.trim()) p.set('minAge', minAge.trim());
    if (maxAge.trim()) p.set('maxAge', maxAge.trim());
    if (agreementIds.length > 0) p.set('agreementIds', agreementIds.join(','));
    if (search.trim()) p.set('search', search.trim());
    p.set('page', String(page));
    p.set('pageSize', '25');
    p.set('sortBy', sortBy);
    p.set('sortDir', sortDir);
    return p.toString();
  };

  const loadCases = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{
        rows: CaseRecord[];
        total: number;
        totalPosPaise: number;
        facets: { buckets: string[]; cities: string[] };
      }>(`/api/v1/cases?${buildQueryString()}`);
      setRows(res.rows);
      setTotal(res.total);
      setTotalPosPaise(res.totalPosPaise);
      setBuckets(res.facets.buckets);
      setCities(res.facets.cities);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load cases.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadCases();
  }, [
    selectedClientId,
    assignedState,
    bucket,
    city,
    ownerId,
    paidState,
    caseStatus,
    minPos,
    maxPos,
    minEmi,
    maxEmi,
    minAge,
    maxAge,
    agreementIds,
    page,
    sortBy,
    sortDir,
  ]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    loadCases();
  };

  const handleReset = () => {
    setAssignedState('');
    setBucket('');
    setCity('');
    setOwnerId('');
    setPaidState('');
    setCaseStatus('');
    setMinPos('');
    setMaxPos('');
    setMinEmi('');
    setMaxEmi('');
    setMinAge('');
    setMaxAge('');
    setAgreementIds([]);
    setSearch('');
    setSelectedPresetId('');
    setPage(1);
    onClearInitialFilter?.();
  };

  const handleSavePreset = async () => {
    if (!presetName.trim()) return;
    setError(null);
    try {
      const res = await apiFetch<{ filter: SavedFilterItem }>('/api/v1/cases/saved-filters', {
        method: 'POST',
        body: JSON.stringify({
          name: presetName.trim(),
          scope: 'CASES',
          clientId: selectedClientId,
          filters: {
            assignedState,
            bucket,
            city,
            ownerId,
            paidState,
            caseStatus,
            minPos,
            maxPos,
            minEmi,
            maxEmi,
            minAge,
            maxAge,
            search,
          },
        }),
      });
      setPresetName('');
      setSavingPresetOpen(false);
      await loadSavedFilters();
      setSelectedPresetId(String(res.filter.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save filter preset.');
    }
  };

  const handleApplyPreset = (idStr: string) => {
    setSelectedPresetId(idStr);
    if (!idStr) return;
    const found = savedFilters.find((f) => String(f.id) === idStr);
    if (!found) return;
    const flt = found.filters || {};
    setAssignedState(flt.assignedState || '');
    setBucket(flt.bucket || '');
    setCity(flt.city || '');
    setOwnerId(flt.ownerId || '');
    setPaidState(flt.paidState || '');
    setCaseStatus(flt.caseStatus || '');
    setMinPos(flt.minPos || '');
    setMaxPos(flt.maxPos || '');
    setMinEmi(flt.minEmi || '');
    setMaxEmi(flt.maxEmi || '');
    setMinAge(flt.minAge || '');
    setMaxAge(flt.maxAge || '');
    setSearch(flt.search || '');
    setAgreementIds([]);
    setPage(1);
  };

  const handleDeletePreset = async () => {
    if (!selectedPresetId) return;
    try {
      await apiFetch(`/api/v1/cases/saved-filters/${selectedPresetId}`, { method: 'DELETE' });
      setSelectedPresetId('');
      loadSavedFilters();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete preset.');
    }
  };

  const toggleSort = (col: string) => {
    if (sortBy === col) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(col);
      setSortDir('asc');
    }
    setPage(1);
  };

  const toggleSelectAllPage = () => {
    const pageIds = rows.map((r) => r.id);
    const allSelected = pageIds.length > 0 && pageIds.every((id) => selectedIds.includes(id));
    if (allSelected) {
      setSelectedIds((prev) => prev.filter((id) => !pageIds.includes(id)));
    } else {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...pageIds])));
    }
  };

  const toggleRow = (id: number) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const totalPages = Math.max(1, Math.ceil(total / 25));
  const hasFilters = Boolean(
    assignedState ||
      bucket ||
      city ||
      ownerId ||
      paidState ||
      caseStatus ||
      minPos ||
      maxPos ||
      minEmi ||
      maxEmi ||
      minAge ||
      maxAge ||
      agreementIds.length > 0 ||
      search.trim()
  );

  const handleSendAllocation = () => {
    const chosen = rows.filter((r) => selectedIds.includes(r.id));
    const clientSet = new Set(chosen.map((c) => c.client_id));
    if (clientSet.size > 1) {
      setError('Select cases belonging to a single client before launching Smart Allocation.');
      return;
    }
    const targetClientId = selectedClientId || (chosen[0]?.client_id ?? 0);
    if (!targetClientId) {
      setError('Select a client scope first.');
      return;
    }
    onSendToAllocation(selectedIds, targetClientId);
  };

  return (
    <div className="space-y-4">
      {/* Sticky Filter Hierarchy Panel */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center gap-3">
          <form onSubmit={handleSearchSubmit} className="flex-1 flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search Agreement ID, customer, mobile, city, executive..."
                className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
            <button
              type="submit"
              className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium rounded-lg cursor-pointer whitespace-nowrap"
            >
              Search
            </button>
          </form>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className={`px-3 py-2 text-xs font-medium rounded-lg border flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                showAdvanced
                  ? 'bg-blue-50 border-blue-300 text-blue-800'
                  : 'border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Advanced Filters</span>
            </button>

            {hasFilters && (
              <button
                onClick={handleReset}
                className="px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset Filters</span>
              </button>
            )}
            <button
              onClick={() => downloadWithAuth(`/api/v1/cases/export.csv?${buildQueryString()}`, 'mahavtaar_cases.csv')}
              className="px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-lg flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export CSV</span>
            </button>
          </div>
        </div>

        {agreementIds.length > 0 && (
          <div className="px-3 py-2 bg-blue-50 border border-blue-200 rounded-md flex items-center justify-between text-xs text-blue-900">
            <span>
              Drilled down to{' '}
              <strong className="font-mono tabular-nums">{agreementIds.length}</strong>{' '}
              matching Agreement ID(s) from Reports / Intelligence.
            </span>
            <button
              type="button"
              onClick={() => {
                setAgreementIds([]);
                onClearInitialFilter?.();
              }}
              className="font-medium text-blue-700 hover:text-blue-900 cursor-pointer whitespace-nowrap"
            >
              Clear Agreement Filter
            </button>
          </div>
        )}

        {/* Saved Filters Preset Row */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-xs">
          <div className="flex items-center gap-2 flex-wrap">
            <Bookmark className="w-3.5 h-3.5 text-slate-500" />
            <select
              value={selectedPresetId}
              onChange={(e) => handleApplyPreset(e.target.value)}
              aria-label="Saved Filter Presets"
              className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white text-slate-700 min-w-[190px]"
            >
              <option value="">Load Saved Filter Preset...</option>
              {savedFilters.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
            {selectedPresetId && (
              <button
                type="button"
                onClick={handleDeletePreset}
                title="Delete selected preset"
                className="p-1.5 border border-red-200 text-red-700 hover:bg-red-50 rounded-md cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {!savingPresetOpen ? (
            <button
              type="button"
              onClick={() => setSavingPresetOpen(true)}
              className="text-blue-700 hover:text-blue-800 font-medium cursor-pointer whitespace-nowrap"
            >
              + Save Current Filter Preset
            </button>
          ) : (
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
                placeholder="Preset name..."
                className="px-2.5 py-1 border border-slate-300 rounded-md text-xs w-44"
              />
              <button
                type="button"
                onClick={handleSavePreset}
                className="px-2.5 py-1 bg-blue-700 text-white rounded-md font-medium cursor-pointer"
              >
                Save
              </button>
              <button
                type="button"
                onClick={() => setSavingPresetOpen(false)}
                className="px-2 py-1 text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          )}
        </div>

        {/* Cascading Filter Hierarchy */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 pt-2 border-t border-slate-100">
          {isMgmt && (
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">
                1. Allocation State
              </label>
              <select
                value={assignedState}
                onChange={(e) => {
                  setAssignedState(e.target.value);
                  setPage(1);
                }}
                className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">All Cases</option>
                <option value="ASSIGNED">Assigned</option>
                <option value="UNASSIGNED">Unassigned (incl. Ready)</option>
                <option value="READY_TO_ASSIGN">Ready to Assign Only</option>
              </select>
            </div>
          )}

          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              {isMgmt ? '2. Bucket' : 'Bucket'}
            </label>
            <select
              value={bucket}
              onChange={(e) => {
                setBucket(e.target.value);
                setPage(1);
              }}
              className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
            >
              <option value="">All Buckets</option>
              {buckets.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              {isMgmt ? '3. City' : 'City'}
            </label>
            <select
              value={city}
              onChange={(e) => {
                setCity(e.target.value);
                setPage(1);
              }}
              className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
            >
              <option value="">All Cities</option>
              {cities.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          {isMgmt && assignedState !== 'UNASSIGNED' && assignedState !== 'READY_TO_ASSIGN' && (
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">
                4. Executive (Assigned Only)
              </label>
              <select
                value={ownerId}
                onChange={(e) => {
                  setOwnerId(e.target.value);
                  setPage(1);
                }}
                className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">All Executives</option>
                {executives.map((ex) => (
                  <option key={ex.id} value={ex.id}>
                    {ex.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              Paid / Settlement State
            </label>
            <select
              value={paidState}
              onChange={(e) => {
                setPaidState(e.target.value);
                setPage(1);
              }}
              className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
            >
              <option value="">All Settlement States</option>
              <option value="FULLY_SETTLED">Fully Settled (Closed Settled)</option>
              <option value="PARTIALLY_PAID">Partially Paid (Active)</option>
              <option value="PENDING_SETTLEMENT_REVIEW">Pending Settlement Review</option>
              <option value="UNPAID">Unpaid Only</option>
              <option value="DISCREPANCY">Settlement Discrepancy</option>
              <option value="PENDING_REVIEW">Pending Payment Decision</option>
              <option value="ROLLBACK">Rollback Cases</option>
            </select>
          </div>
        </div>

        {showAdvanced && (
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 pt-2 border-t border-slate-100 text-xs">
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Case Status</label>
              <select
                value={caseStatus}
                onChange={(e) => {
                  setCaseStatus(e.target.value);
                  setPage(1);
                }}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
              >
                <option value="">All Statuses</option>
                <option value="Active">Active</option>
                <option value="Unassigned">Unassigned</option>
                <option value="Ready to Assign">Ready to Assign</option>
                <option value="Release Requested">Release Requested</option>
                <option value="Restricted / Under Review">Restricted / Under Review</option>
                <option value="Closed Settled">Closed Settled</option>
                <option value="Rollback Assigned">Rollback Assigned</option>
                <option value="Rollback Closed">Rollback Closed</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Min POS (INR)</label>
              <input
                type="number"
                value={minPos}
                onChange={(e) => {
                  setMinPos(e.target.value);
                  setPage(1);
                }}
                placeholder="0"
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Max POS (INR)</label>
              <input
                type="number"
                value={maxPos}
                onChange={(e) => {
                  setMaxPos(e.target.value);
                  setPage(1);
                }}
                placeholder="Any"
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Min EMI (INR)</label>
              <input
                type="number"
                value={minEmi}
                onChange={(e) => {
                  setMinEmi(e.target.value);
                  setPage(1);
                }}
                placeholder="0"
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Max EMI (INR)</label>
              <input
                type="number"
                value={maxEmi}
                onChange={(e) => {
                  setMaxEmi(e.target.value);
                  setPage(1);
                }}
                placeholder="Any"
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Min Age (d)</label>
              <input
                type="number"
                value={minAge}
                onChange={(e) => {
                  setMinAge(e.target.value);
                  setPage(1);
                }}
                placeholder="0"
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Max Age (d)</label>
              <input
                type="number"
                value={maxAge}
                onChange={(e) => {
                  setMaxAge(e.target.value);
                  setPage(1);
                }}
                placeholder="Any"
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono"
              />
            </div>
          </div>
        )}
      </div>

      {/* Summary Bar + Bulk Action */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-600 px-1">
        <div>
          Showing <strong className="text-slate-900 font-mono tabular-nums">{formatNumber(total)}</strong>{' '}
          unique cases · Combined POS{' '}
          <strong className="text-slate-900 font-mono tabular-nums">{formatPaise(totalPosPaise)}</strong>
        </div>

        {selectedIds.length > 0 && (
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-medium text-blue-700">{selectedIds.length} selected</span>
            {isMgmt ? (
              <button
                onClick={handleSendAllocation}
                className="px-3 py-1.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium rounded-md flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <GitBranch className="w-3.5 h-3.5" />
                <span>Allocate Selected</span>
              </button>
            ) : (
              <>
                {onSendToRelease && (
                  <button
                    onClick={() => onSendToRelease(selectedIds)}
                    className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-medium rounded-md cursor-pointer whitespace-nowrap"
                  >
                    Request Release
                  </button>
                )}
                {onSendToTransfer && (
                  <button
                    onClick={() => onSendToTransfer(selectedIds)}
                    className="px-3 py-1.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium rounded-md cursor-pointer whitespace-nowrap"
                  >
                    Request Transfer
                  </button>
                )}
              </>
            )}
            <button
              onClick={() => setSelectedIds([])}
              className="text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
            >
              Clear
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg">
          {error}
        </div>
      )}

      {/* Spreadsheet-Like Case Register Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
              <tr>
                <th className="w-10 px-3 py-2.5 text-center">
                  <input
                    type="checkbox"
                    checked={rows.length > 0 && rows.every((r) => selectedIds.includes(r.id))}
                    onChange={toggleSelectAllPage}
                    aria-label="Select all rows on page"
                  />
                </th>
                <th
                  onClick={() => toggleSort('agreement_id')}
                  className="text-left font-medium px-3 py-2.5 cursor-pointer hover:text-slate-900 whitespace-nowrap"
                >
                  Agreement ID
                </th>
                <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">Client</th>
                <th
                  onClick={() => toggleSort('customer_name')}
                  className="text-left font-medium px-3 py-2.5 cursor-pointer hover:text-slate-900 whitespace-nowrap"
                >
                  Customer
                </th>
                <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">Mobile</th>
                <th
                  onClick={() => toggleSort('city')}
                  className="text-left font-medium px-3 py-2.5 cursor-pointer hover:text-slate-900 whitespace-nowrap"
                >
                  City
                </th>
                <th
                  onClick={() => toggleSort('bucket')}
                  className="text-left font-medium px-3 py-2.5 cursor-pointer hover:text-slate-900 whitespace-nowrap"
                >
                  Bucket
                </th>
                <th
                  onClick={() => toggleSort('emi_amount_paise')}
                  className="text-right font-medium px-3 py-2.5 cursor-pointer hover:text-slate-900 whitespace-nowrap"
                >
                  EMI
                </th>
                <th
                  onClick={() => toggleSort('principal_outstanding_paise')}
                  className="text-right font-medium px-3 py-2.5 cursor-pointer hover:text-slate-900 whitespace-nowrap"
                >
                  POS
                </th>
                <th className="text-right font-medium px-3 py-2.5 whitespace-nowrap">Foreclosure</th>
                <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">Owner</th>
                <th
                  onClick={() => toggleSort('case_status')}
                  className="text-left font-medium px-3 py-2.5 cursor-pointer hover:text-slate-900 whitespace-nowrap"
                >
                  Status
                </th>
                <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">Latest Feedback</th>
                <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">Assigned (IST)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                Array.from({ length: 8 }).map((_, idx) => (
                  <tr key={idx}>
                    <td colSpan={14} className="px-4 py-3">
                      <div className="h-4 bg-slate-100 rounded animate-pulse" />
                    </td>
                  </tr>
                ))
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={14} className="px-4 py-12 text-center text-sm text-slate-500">
                    No cases match the active filters.
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr
                    key={r.id}
                    onClick={() => setActiveCaseId(r.id)}
                    className="hover:bg-blue-50/40 cursor-pointer transition-colors"
                  >
                    <td
                      className="px-3 py-2 text-center"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleRow(r.id);
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(r.id)}
                        onChange={() => {}}
                        aria-label={`Select ${r.agreement_id}`}
                      />
                    </td>
                    <td className="px-3 py-2 font-mono text-xs font-medium text-blue-800 whitespace-nowrap">
                      {r.agreement_id}
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-600 whitespace-nowrap">{r.client_name}</td>
                    <td className="px-3 py-2 text-slate-900 font-medium whitespace-nowrap">
                      {r.customer_name}
                    </td>
                    <td className="px-3 py-2 font-mono text-xs text-slate-600 whitespace-nowrap">
                      {r.mobile_number || '—'}
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-700 whitespace-nowrap">{r.city || '—'}</td>
                    <td className="px-3 py-2 font-mono text-xs text-slate-700 whitespace-nowrap">
                      {r.bucket || '—'}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-xs tabular-nums text-slate-700 whitespace-nowrap">
                      {formatPaise(r.emi_amount_paise)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-xs tabular-nums font-medium text-slate-900 whitespace-nowrap">
                      {formatPaise(r.principal_outstanding_paise)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-xs tabular-nums text-slate-700 whitespace-nowrap">
                      {formatPaise(r.approximate_foreclosure_amount_paise)}
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-800 whitespace-nowrap">
                      {r.owner_name || <span className="text-slate-400">Unassigned</span>}
                    </td>
                    <td className="px-3 py-2 text-xs whitespace-nowrap">
                      <span
                        className={`font-medium ${
                          r.case_status === 'Active'
                            ? 'text-emerald-700'
                            : r.case_status === 'Restricted / Under Review'
                              ? 'text-red-700'
                              : r.case_status === 'Unassigned' || r.case_status === 'Ready to Assign'
                                ? 'text-amber-700'
                                : 'text-slate-700'
                        }`}
                      >
                        {r.case_status}
                      </span>
                      <div className="text-[10px] font-mono text-slate-500">
                        {r.settlement_status}
                        {r.settlement_discrepancy_flag === 1 && (
                          <span className="ml-1 text-red-700 font-semibold">· DISCREPANCY</span>
                        )}
                      </div>
                    </td>
                    <td
                      className="px-3 py-2 text-xs text-slate-600 max-w-[200px] truncate"
                      title={r.last_feedback || ''}
                    >
                      {r.last_feedback || '—'}
                    </td>
                    <td className="px-3 py-2 font-mono text-xs text-slate-500 whitespace-nowrap">
                      {formatIstDate(r.assigned_at)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="px-4 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-600">
          <div>
            Page <strong className="text-slate-900">{page}</strong> of{' '}
            <strong className="text-slate-900">{totalPages}</strong>
          </div>
          <div className="flex items-center gap-2">
            <button
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="px-2.5 py-1.5 bg-white border border-slate-300 rounded-md disabled:opacity-50 flex items-center gap-1 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Prev</span>
            </button>
            <button
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="px-2.5 py-1.5 bg-white border border-slate-300 rounded-md disabled:opacity-50 flex items-center gap-1 cursor-pointer"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      <CaseDetailDrawer
        caseId={activeCaseId}
        userRole={user.role_code}
        onClose={() => setActiveCaseId(null)}
        onUpdated={loadCases}
      />
    </div>
  );
};
