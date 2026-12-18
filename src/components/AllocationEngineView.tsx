import React, { useEffect, useState } from 'react';
import {
  Play,
  CheckCircle2,
  AlertCircle,
  BookmarkPlus,
  Trash2,
  Download,
  Upload,
  ClipboardPaste,
  GitBranch,
  Search,
  X,
} from 'lucide-react';
import { apiFetch, downloadWithAuth } from '../lib/api';
import { formatIstDateTime, formatNumber, formatPaise } from '../lib/format';
import type { AllocationRemainderRule, ClientRecord } from '../types';
import { ConfirmActionModal } from './ConfirmActionModal';

interface AllocationEngineViewProps {
  clients: ClientRecord[];
  selectedClientId: number | null;
  preselectedCaseIds: number[];
  preselectedClientId: number | null;
  onClearPreselection: () => void;
  onAllocationCommitted: () => void;
}

type MethodCode =
  | 'EQUAL'
  | 'ROUND_ROBIN'
  | 'ABC_RATIO'
  | 'LOWER_MIDDLE_UPPER'
  | 'POS_BALANCED'
  | 'WEIGHTED'
  | 'RANDOM_SHUFFLE'
  | 'BUCKET_WISE'
  | 'CITY_WISE'
  | 'CAPACITY_BASED'
  | 'CUSTOM'
  | 'HYBRID';

const METHODS: Array<{ code: MethodCode; label: string; desc: string }> = [
  { code: 'EQUAL', label: '1. Equal Distribution', desc: 'Splits cases evenly across selected executives.' },
  { code: 'ROUND_ROBIN', label: '2. Round Robin', desc: 'Rotates one case at a time starting from a chosen executive.' },
  { code: 'ABC_RATIO', label: '3. ABC Ratio (%)', desc: 'Distributes by exact percentage shares totaling 100%.' },
  { code: 'LOWER_MIDDLE_UPPER', label: '4. Lower / Middle / Upper', desc: 'Tiers cases by POS, EMI, Foreclosure, or Age (metric tier, not quality).' },
  { code: 'POS_BALANCED', label: '5. POS-Balanced', desc: 'Minimizes Principal Outstanding variance across executives.' },
  { code: 'WEIGHTED', label: '6. Weighted Distribution', desc: 'Allocates proportionally using per-executive weights.' },
  { code: 'RANDOM_SHUFFLE', label: '7. Random Shuffle', desc: 'Cryptographically seeded shuffle with reproducible seed.' },
  { code: 'BUCKET_WISE', label: '8. Bucket-Wise', desc: 'Groups dynamically by bucket and distributes each bucket.' },
  { code: 'CITY_WISE', label: '9. City-Wise', desc: 'Routes cases to executives eligible for each city.' },
  { code: 'CAPACITY_BASED', label: '10. Capacity-Based', desc: 'Enforces max active cases & max POS limits strictly.' },
  { code: 'CUSTOM', label: '11. Custom Counts / %', desc: 'Assign exact manual counts or percentages per executive.' },
  { code: 'HYBRID', label: '12. Hybrid Pipeline', desc: 'Combines Bucket grouping, City eligibility, POS balance & Capacity.' },
];

interface ExecItem {
  id: number;
  name: string;
  city: string | null;
  active_cases: number;
  active_pos_paise: number;
  max_active_cases: number;
  max_active_pos_paise: number;
  default_weight: number;
  eligible_cities: string[];
  eligible_buckets: string[];
}

export const AllocationEngineView: React.FC<AllocationEngineViewProps> = ({
  clients,
  selectedClientId,
  preselectedCaseIds,
  preselectedClientId,
  onClearPreselection,
  onAllocationCommitted,
}) => {
  const [tab, setTab] = useState<'SMART' | 'EXCEL' | 'PASTE'>('SMART');
  const [clientId, setClientId] = useState<number>(
    preselectedClientId || selectedClientId || clients[0]?.id || 0
  );

  // Selection criteria
  const [selectionMode, setSelectionMode] = useState<'FILTERS' | 'PRESELECTED' | 'AGREEMENTS'>(
    preselectedCaseIds.length > 0 ? 'PRESELECTED' : 'FILTERS'
  );
  const [pastedAgreementIds, setPastedAgreementIds] = useState('');
  const [assignedState, setAssignedState] = useState('UNASSIGNED');
  const [bucketFilter, setBucketFilter] = useState('');
  const [cityFilter, setCityFilter] = useState('');
  const [minPos, setMinPos] = useState('');
  const [maxPos, setMaxPos] = useState('');
  const [minEmi, setMinEmi] = useState('');
  const [maxEmi, setMaxEmi] = useState('');
  const [minForeclosure, setMinForeclosure] = useState('');
  const [maxForeclosure, setMaxForeclosure] = useState('');
  const [minAge, setMinAge] = useState('');
  const [maxAge, setMaxAge] = useState('');
  const [previousOwnerId, setPreviousOwnerId] = useState('');
  const [releaseReason, setReleaseReason] = useState('');
  const [releaseDateFrom, setReleaseDateFrom] = useState('');
  const [releaseDateTo, setReleaseDateTo] = useState('');
  const [excludeSearch, setExcludeSearch] = useState('');
  const [excludedIds, setExcludedIds] = useState<number[]>([]);
  const [filtersMeta, setFiltersMeta] = useState<{
    buckets: string[];
    cities: string[];
    previousExecutives: Array<{ id: number; name: string }>;
    releaseReasons: string[];
  }>({ buckets: [], cities: [], previousExecutives: [], releaseReasons: [] });
  const [selectionSummary, setSelectionSummary] = useState<{
    selectedCount: number;
    totalPosPaise: number;
    sampleCases: Array<{
      id: number;
      agreement_id: string;
      customer_name: string;
      city: string;
      bucket: string;
      principal_outstanding_paise: number;
    }>;
  } | null>(null);

  // Executives & Executive Filter Controls
  const [executives, setExecutives] = useState<ExecItem[]>([]);
  const [selectedExecIds, setSelectedExecIds] = useState<number[]>([]);
  const [execCityFilter, setExecCityFilter] = useState('');
  const [execOnlyCapacity, setExecOnlyCapacity] = useState(false);

  // Method Config
  const [method, setMethod] = useState<MethodCode>('EQUAL');
  const [allowReassign, setAllowReassign] = useState(false);
  const [overrideCapacity, setOverrideCapacity] = useState(false);
  const [remainderRule, setRemainderRule] = useState<AllocationRemainderRule>('LARGEST_REMAINDER');

  // Method-specific controls
  const [startExecId, setStartExecId] = useState<number>(0);
  const [ratios, setRatios] = useState<Record<number, number>>({});
  const [weights, setWeights] = useState<Record<number, number>>({});
  const [customMode, setCustomMode] = useState<'COUNT' | 'PERCENT'>('COUNT');
  const [customCounts, setCustomCounts] = useState<Record<number, number>>({});
  const [lmuMetric, setLmuMetric] = useState<'POS' | 'EMI' | 'FORECLOSURE' | 'CASE_AGE'>('POS');
  const [lmuMode, setLmuMode] = useState<'QUANTILE' | 'VALUE_RANGE'>('QUANTILE');
  const [lmuLowerMax, setLmuLowerMax] = useState('50000');
  const [lmuMiddleMax, setLmuMiddleMax] = useState('150000');
  const [tierExecutives, setTierExecutives] = useState<{
    LOWER: number[];
    MIDDLE: number[];
    UPPER: number[];
  }>({ LOWER: [], MIDDLE: [], UPPER: [] });
  const [balanceMode, setBalanceMode] = useState<'BATCH_ONLY' | 'TOTAL_WORKLOAD'>('TOTAL_WORKLOAD');
  const [seedInput, setSeedInput] = useState('');
  const [respectCapacityInShuffle, setRespectCapacityInShuffle] = useState(true);
  const [cityMode, setCityMode] = useState<'EQUAL' | 'WEIGHTED'>('EQUAL');
  const [cityRules, setCityRules] = useState<Record<string, number[]>>({});
  const [cityWeights, setCityWeights] = useState<Record<string, Record<number, number>>>({});
  const [allowCityFallback, setAllowCityFallback] = useState(false);
  const [bucketMode, setBucketMode] = useState<'EQUAL' | 'WEIGHTED'>('EQUAL');
  const [bucketRules, setBucketRules] = useState<Record<string, number[]>>({});
  const [bucketWeights, setBucketWeights] = useState<Record<string, Record<number, number>>>({});
  const [allowBucketFallback, setAllowBucketFallback] = useState(false);
  const [hybridInner, setHybridInner] = useState<'POS_BALANCED' | 'EQUAL' | 'WEIGHTED' | 'ROUND_ROBIN'>('POS_BALANCED');
  const [hybridBucket, setHybridBucket] = useState(true);
  const [hybridCity, setHybridCity] = useState(true);
  const [hybridCap, setHybridCap] = useState(true);
  const [hybridRemainderFallback, setHybridRemainderFallback] = useState<'ROUND_ROBIN' | 'NONE'>('ROUND_ROBIN');

  // Preview & Commit State
  const [preview, setPreview] = useState<Record<string, unknown> | null>(null);
  const [confirmCommitToken, setConfirmCommitToken] = useState<{
    token: string;
    count: number;
    posPaise: number;
    label: string;
  } | null>(null);
  const [commitSuccess, setCommitSuccess] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Strategies & Batches
  const [strategies, setStrategies] = useState<Array<Record<string, unknown>>>([]);
  const [strategyName, setStrategyName] = useState('');
  const [batches, setBatches] = useState<Array<Record<string, unknown>>>([]);
  const [batchDetail, setBatchDetail] = useState<{
    batch: Record<string, unknown>;
    items: Array<Record<string, unknown>>;
    executives: Array<Record<string, unknown>>;
  } | null>(null);

  // Bulk Excel / Paste State
  const [bulkFile, setBulkFile] = useState<File | null>(null);
  const [bulkParsed, setBulkParsed] = useState<{
    headers: string[];
    sampleRows: Array<Record<string, unknown>>;
    totalRows: number;
    agreementCol: string;
    executiveCol: string;
    ambiguous: boolean;
  } | null>(null);
  const [pasteText, setPasteText] = useState('');
  const [bulkAllowReassign, setBulkAllowReassign] = useState(false);
  const [bulkDefaultExecId, setBulkDefaultExecId] = useState<number>(0);
  const [bulkValidation, setBulkValidation] = useState<Record<string, unknown> | null>(null);

  useEffect(() => {
    if (preselectedClientId) setClientId(preselectedClientId);
    else if (selectedClientId) setClientId(selectedClientId);
    else if (!clientId && clients[0]?.id) setClientId(clients[0].id);
  }, [preselectedClientId, selectedClientId, clients]);

  useEffect(() => {
    if (preselectedCaseIds.length > 0) setSelectionMode('PRESELECTED');
  }, [preselectedCaseIds]);

  const loadMeta = async () => {
    if (!clientId) return;
    try {
      const [execRes, stratRes, batchRes, metaRes] = await Promise.all([
        apiFetch<{ executives: ExecItem[] }>(`/api/v1/users/executives?clientId=${clientId}`),
        apiFetch<{ strategies: Array<Record<string, unknown>> }>('/api/v1/allocations/strategies'),
        apiFetch<{ batches: Array<Record<string, unknown>> }>('/api/v1/allocations/batches'),
        apiFetch<typeof filtersMeta>(`/api/v1/allocations/filters-meta?clientId=${clientId}`),
      ]);
      setExecutives(execRes.executives);
      setSelectedExecIds(execRes.executives.map((e) => e.id));
      if (execRes.executives[0]) {
        setStartExecId(execRes.executives[0].id);
        setBulkDefaultExecId(execRes.executives[0].id);
      }
      const equalPct = execRes.executives.length > 0 ? Math.floor(100 / execRes.executives.length) : 0;
      const initRatios: Record<number, number> = {};
      const initWeights: Record<number, number> = {};
      execRes.executives.forEach((e, idx) => {
        initRatios[e.id] = idx === 0 ? 100 - equalPct * (execRes.executives.length - 1) : equalPct;
        initWeights[e.id] = e.default_weight || 1;
      });
      setRatios(initRatios);
      setWeights(initWeights);
      setStrategies(stratRes.strategies);
      setBatches(batchRes.batches);
      setFiltersMeta(metaRes);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadMeta();
  }, [clientId]);

  const buildSelectionPayload = () => {
    if (selectionMode === 'PRESELECTED' && preselectedCaseIds.length > 0) {
      return { caseIds: preselectedCaseIds, excludeCaseIds: excludedIds };
    }
    if (selectionMode === 'AGREEMENTS') {
      const ids = pastedAgreementIds
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      return { agreementIds: ids.length > 0 ? ids : ['__NONE__'], excludeCaseIds: excludedIds };
    }
    return {
      excludeCaseIds: excludedIds,
      filters: {
        assignedState: assignedState || undefined,
        bucket: bucketFilter || undefined,
        city: cityFilter || undefined,
        minPos: minPos ? Number(minPos) : undefined,
        maxPos: maxPos ? Number(maxPos) : undefined,
        minEmi: minEmi ? Number(minEmi) : undefined,
        maxEmi: maxEmi ? Number(maxEmi) : undefined,
        minForeclosure: minForeclosure ? Number(minForeclosure) : undefined,
        maxForeclosure: maxForeclosure ? Number(maxForeclosure) : undefined,
        minAge: minAge ? Number(minAge) : undefined,
        maxAge: maxAge ? Number(maxAge) : undefined,
        previousOwnerId: previousOwnerId ? Number(previousOwnerId) : undefined,
        releaseReason: releaseReason || undefined,
        releaseDateFrom: releaseDateFrom || undefined,
        releaseDateTo: releaseDateTo || undefined,
      },
    };
  };

  const refreshSelectionSummary = async () => {
    if (!clientId) return;
    try {
      const res = await apiFetch<typeof selectionSummary>('/api/v1/allocations/select-summary', {
        method: 'POST',
        body: JSON.stringify({
          clientId,
          selection: buildSelectionPayload(),
          excludeSearch: excludeSearch.trim() || undefined,
        }),
      });
      setSelectionSummary(res);
    } catch {
      setSelectionSummary(null);
    }
  };

  useEffect(() => {
    refreshSelectionSummary();
    setPreview(null);
  }, [
    clientId,
    selectionMode,
    pastedAgreementIds,
    preselectedCaseIds,
    assignedState,
    bucketFilter,
    cityFilter,
    minPos,
    maxPos,
    minEmi,
    maxEmi,
    minForeclosure,
    maxForeclosure,
    minAge,
    maxAge,
    previousOwnerId,
    releaseReason,
    releaseDateFrom,
    releaseDateTo,
    excludedIds,
    excludeSearch,
  ]);

  const buildConfigPayload = () => ({
    allowReassign,
    overrideCapacity,
    remainderRule,
    startExecutiveId: startExecId || undefined,
    ratios,
    weights,
    customMode,
    customCounts,
    lmuMetric,
    lmuMode,
    lmuLowerMax: Number(lmuLowerMax || 50000),
    lmuMiddleMax: Number(lmuMiddleMax || 150000),
    tierExecutives: {
      LOWER: tierExecutives.LOWER.length > 0 ? tierExecutives.LOWER : undefined,
      MIDDLE: tierExecutives.MIDDLE.length > 0 ? tierExecutives.MIDDLE : undefined,
      UPPER: tierExecutives.UPPER.length > 0 ? tierExecutives.UPPER : undefined,
    },
    balanceMode,
    seed: seedInput.trim() || undefined,
    respectCapacityInShuffle,
    cityMode,
    cityRules: Object.keys(cityRules).length > 0 ? cityRules : undefined,
    cityWeights: Object.keys(cityWeights).length > 0 ? cityWeights : undefined,
    allowCityFallback,
    bucketMode,
    bucketRules: Object.keys(bucketRules).length > 0 ? bucketRules : undefined,
    bucketWeights: Object.keys(bucketWeights).length > 0 ? bucketWeights : undefined,
    allowBucketFallback,
    hybridStages: {
      groupByBucket: hybridBucket,
      respectCityEligibility: hybridCity,
      innerMethod: hybridInner,
      respectCapacity: hybridCap,
      remainderFallback: hybridRemainderFallback,
    },
  });

  const handleGeneratePreview = async () => {
    setBusy(true);
    setError(null);
    setCommitSuccess(null);
    try {
      const res = await apiFetch<Record<string, unknown>>('/api/v1/allocations/preview', {
        method: 'POST',
        body: JSON.stringify({
          clientId,
          method,
          executiveIds: selectedExecIds,
          selection: buildSelectionPayload(),
          config: buildConfigPayload(),
        }),
      });
      setPreview(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Preview generation failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleCommitToken = async (token: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ batchId: number; totalCases: number; totalPosPaise: number }>(
        '/api/v1/allocations/commit',
        {
          method: 'POST',
          body: JSON.stringify({ previewToken: token }),
        }
      );
      setConfirmCommitToken(null);
      setPreview(null);
      setBulkValidation(null);
      setBulkParsed(null);
      setBulkFile(null);
      setCommitSuccess(
        `Committed Batch #${res.batchId}: ${formatNumber(res.totalCases)} case(s), ${formatPaise(res.totalPosPaise)} POS assigned atomically.`
      );
      if (selectionMode === 'PRESELECTED') {
        setSelectionMode('FILTERS');
        onClearPreselection();
      }
      await loadMeta();
      await refreshSelectionSummary();
      onAllocationCommitted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Atomic commit failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveStrategy = async () => {
    if (!strategyName.trim()) return;
    try {
      await apiFetch('/api/v1/allocations/strategies', {
        method: 'POST',
        body: JSON.stringify({
          name: strategyName.trim(),
          clientId,
          method,
          config: buildConfigPayload(),
        }),
      });
      setStrategyName('');
      loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save strategy.');
    }
  };

  const handleLoadStrategy = (s: Record<string, unknown>) => {
    const cfg = (s.config || {}) as Record<string, unknown>;
    setMethod(s.method as MethodCode);
    setAllowReassign(Boolean(cfg.allowReassign));
    setOverrideCapacity(Boolean(cfg.overrideCapacity));
    if (cfg.remainderRule) setRemainderRule(cfg.remainderRule as AllocationRemainderRule);
    if (cfg.ratios) setRatios(cfg.ratios as Record<number, number>);
    if (cfg.weights) setWeights(cfg.weights as Record<number, number>);
    if (cfg.lmuMetric) setLmuMetric(cfg.lmuMetric as typeof lmuMetric);
    if (cfg.lmuMode) setLmuMode(cfg.lmuMode as typeof lmuMode);
    if (cfg.tierExecutives) {
      const te = cfg.tierExecutives as { LOWER?: number[]; MIDDLE?: number[]; UPPER?: number[] };
      setTierExecutives({
        LOWER: te.LOWER || [],
        MIDDLE: te.MIDDLE || [],
        UPPER: te.UPPER || [],
      });
    }
    if (cfg.balanceMode) setBalanceMode(cfg.balanceMode as typeof balanceMode);
    if (cfg.cityMode) setCityMode(cfg.cityMode as 'EQUAL' | 'WEIGHTED');
    if (cfg.cityRules) setCityRules(cfg.cityRules as Record<string, number[]>);
    if (cfg.cityWeights) setCityWeights(cfg.cityWeights as Record<string, Record<number, number>>);
    if (cfg.allowCityFallback !== undefined) setAllowCityFallback(Boolean(cfg.allowCityFallback));
    if (cfg.bucketMode) setBucketMode(cfg.bucketMode as 'EQUAL' | 'WEIGHTED');
    if (cfg.bucketRules) setBucketRules(cfg.bucketRules as Record<string, number[]>);
    if (cfg.bucketWeights) setBucketWeights(cfg.bucketWeights as Record<string, Record<number, number>>);
    if (cfg.allowBucketFallback !== undefined) setAllowBucketFallback(Boolean(cfg.allowBucketFallback));
    setPreview(null);
  };

  const handleBulkFileChange = async (fileObj: File | null) => {
    setBulkFile(fileObj);
    setBulkParsed(null);
    setBulkValidation(null);
    if (!fileObj || !clientId) return;
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('clientId', String(clientId));
      fd.append('file', fileObj);
      const parsed = await apiFetch<{
        headers: string[];
        sampleRows: Array<Record<string, unknown>>;
        totalRows: number;
        suggestedMapping: { agreementCol: string; executiveCol: string };
        ambiguous: boolean;
      }>('/api/v1/allocations/bulk-parse', { method: 'POST', body: fd });
      setBulkParsed({
        headers: parsed.headers,
        sampleRows: parsed.sampleRows,
        totalRows: parsed.totalRows,
        agreementCol: parsed.suggestedMapping.agreementCol,
        executiveCol: parsed.suggestedMapping.executiveCol,
        ambiguous: parsed.ambiguous,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to parse uploaded spreadsheet.');
    } finally {
      setBusy(false);
    }
  };

  const handleBulkValidate = async (mode: 'EXCEL' | 'PASTE', stripInvalid = false) => {
    setBusy(true);
    setError(null);
    setCommitSuccess(null);
    try {
      let res: Record<string, unknown>;
      if (mode === 'EXCEL') {
        if (!bulkFile) throw new Error('Select an Excel or CSV file first.');
        const fd = new FormData();
        fd.append('clientId', String(clientId));
        fd.append('mode', 'EXCEL');
        fd.append('allowReassign', String(bulkAllowReassign));
        fd.append('stripInvalid', String(stripInvalid));
        if (bulkParsed?.agreementCol) fd.append('agreementCol', bulkParsed.agreementCol);
        if (bulkParsed?.executiveCol) fd.append('executiveCol', bulkParsed.executiveCol);
        fd.append('file', bulkFile);
        res = await apiFetch('/api/v1/allocations/bulk-validate', { method: 'POST', body: fd });
      } else {
        res = await apiFetch('/api/v1/allocations/bulk-validate', {
          method: 'POST',
          body: JSON.stringify({
            clientId,
            mode: 'PASTE',
            pasteText,
            allowReassign: bulkAllowReassign,
            defaultExecutiveId: bulkDefaultExecId || null,
            stripInvalid,
          }),
        });
      }
      setBulkValidation(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk validation failed.');
    } finally {
      setBusy(false);
    }
  };

  const openBatchDetail = async (id: number) => {
    try {
      const res = await apiFetch<NonNullable<typeof batchDetail>>(`/api/v1/allocations/batches/${id}`);
      setBatchDetail(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load batch detail.');
    }
  };

  const filteredExecutives = executives.filter((ex) => {
    if (execCityFilter && ex.eligible_cities.length > 0 && !ex.eligible_cities.includes(execCityFilter)) {
      return false;
    }
    if (execOnlyCapacity && ex.active_cases >= ex.max_active_cases) {
      return false;
    }
    return true;
  });

  const ratioTotal = selectedExecIds.reduce((acc, id) => acc + Number(ratios[id] || 0), 0);
  const showsRemainderRule = ['EQUAL', 'ABC_RATIO', 'WEIGHTED', 'CUSTOM'].includes(method);

  return (
    <div className="space-y-6">
      {/* Mode Switcher + Client */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs font-medium self-start">
          <button
            onClick={() => setTab('SMART')}
            className={`px-3 py-1.5 rounded-md flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
              tab === 'SMART' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <GitBranch className="w-3.5 h-3.5" />
            <span>Smart Distribution Engine</span>
          </button>
          <button
            onClick={() => setTab('EXCEL')}
            className={`px-3 py-1.5 rounded-md flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
              tab === 'EXCEL' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Bulk Excel Upload</span>
          </button>
          <button
            onClick={() => setTab('PASTE')}
            className={`px-3 py-1.5 rounded-md flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
              tab === 'PASTE' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ClipboardPaste className="w-3.5 h-3.5" />
            <span>Bulk Paste</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs text-slate-500">Target Client:</span>
          <select
            value={clientId}
            onChange={(e) => setClientId(Number(e.target.value))}
            className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
          >
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && (
        <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {commitSuccess && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm rounded-lg flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{commitSuccess}</span>
        </div>
      )}

      {tab === 'SMART' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
          {/* Left Configuration Column */}
          <div className="xl:col-span-7 space-y-5">
            {/* A. Case Selection */}
            <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <h3 className="text-sm font-semibold text-slate-900">A. Case Selection Pool</h3>
                <div className="flex items-center gap-3">
                  <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded text-[11px] font-medium">
                    <button
                      type="button"
                      onClick={() => setSelectionMode('FILTERS')}
                      className={`px-2 py-1 rounded cursor-pointer ${
                        selectionMode === 'FILTERS' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                      }`}
                    >
                      Filter Rules
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectionMode('AGREEMENTS')}
                      className={`px-2 py-1 rounded cursor-pointer ${
                        selectionMode === 'AGREEMENTS' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                      }`}
                    >
                      Paste Agreement IDs
                    </button>
                    {preselectedCaseIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setSelectionMode('PRESELECTED')}
                        className={`px-2 py-1 rounded cursor-pointer ${
                          selectionMode === 'PRESELECTED' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                        }`}
                      >
                        Register ({preselectedCaseIds.length})
                      </button>
                    )}
                  </div>
                  {selectionSummary && (
                    <span className="text-xs font-mono text-blue-800 font-semibold">
                      {formatNumber(selectionSummary.selectedCount)} cases ·{' '}
                      {formatPaise(selectionSummary.totalPosPaise)} POS
                    </span>
                  )}
                </div>
              </div>

              {selectionMode === 'PRESELECTED' ? (
                <div className="p-3 bg-blue-50 border border-blue-200 rounded-md flex items-center justify-between text-xs">
                  <span className="text-blue-900">
                    Using <strong>{preselectedCaseIds.length}</strong> case(s) manually selected from Case Register.
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectionMode('FILTERS');
                      onClearPreselection();
                    }}
                    className="text-blue-700 underline cursor-pointer"
                  >
                    Switch to Filter Mode
                  </button>
                </div>
              ) : selectionMode === 'AGREEMENTS' ? (
                <div className="space-y-1.5 text-xs">
                  <label className="block text-slate-600">
                    Paste Agreement IDs (one per line, comma, or whitespace separated)
                  </label>
                  <textarea
                    rows={4}
                    value={pastedAgreementIds}
                    onChange={(e) => setPastedAgreementIds(e.target.value)}
                    placeholder="AGR187329800, AGR187329801..."
                    className="w-full px-3 py-2 font-mono border border-slate-300 rounded-md"
                  />
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div>
                    <label className="block text-slate-600 mb-1">Pool Scope</label>
                    <select
                      value={assignedState}
                      onChange={(e) => setAssignedState(e.target.value)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                    >
                      <option value="UNASSIGNED">Unassigned + Ready to Assign</option>
                      <option value="READY_TO_ASSIGN">Ready to Assign Only</option>
                      <option value="ASSIGNED">Currently Assigned (Reassign)</option>
                      <option value="">All Eligible Cases</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Bucket</label>
                    <select
                      value={bucketFilter}
                      onChange={(e) => setBucketFilter(e.target.value)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                    >
                      <option value="">All Buckets</option>
                      {filtersMeta.buckets.map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">City</label>
                    <select
                      value={cityFilter}
                      onChange={(e) => setCityFilter(e.target.value)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                    >
                      <option value="">All Cities</option>
                      {filtersMeta.cities.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Previous Executive</label>
                    <select
                      value={previousOwnerId}
                      onChange={(e) => setPreviousOwnerId(e.target.value)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                    >
                      <option value="">Any Previous Owner</option>
                      {filtersMeta.previousExecutives.map((ex) => (
                        <option key={ex.id} value={ex.id}>
                          {ex.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Min POS (INR)</label>
                    <input
                      type="number"
                      placeholder="0"
                      value={minPos}
                      onChange={(e) => setMinPos(e.target.value)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Max POS (INR)</label>
                    <input
                      type="number"
                      placeholder="Any"
                      value={maxPos}
                      onChange={(e) => setMaxPos(e.target.value)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Min EMI (INR)</label>
                    <input
                      type="number"
                      placeholder="0"
                      value={minEmi}
                      onChange={(e) => setMinEmi(e.target.value)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Max EMI (INR)</label>
                    <input
                      type="number"
                      placeholder="Any"
                      value={maxEmi}
                      onChange={(e) => setMaxEmi(e.target.value)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Min Foreclosure</label>
                    <input
                      type="number"
                      placeholder="0"
                      value={minForeclosure}
                      onChange={(e) => setMinForeclosure(e.target.value)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Max Foreclosure</label>
                    <input
                      type="number"
                      placeholder="Any"
                      value={maxForeclosure}
                      onChange={(e) => setMaxForeclosure(e.target.value)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <div>
                      <label className="block text-slate-600 mb-1">Min Age</label>
                      <input
                        type="number"
                        value={minAge}
                        onChange={(e) => setMinAge(e.target.value)}
                        className="w-full px-2 py-1.5 border border-slate-300 rounded-md font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-600 mb-1">Max Age</label>
                      <input
                        type="number"
                        value={maxAge}
                        onChange={(e) => setMaxAge(e.target.value)}
                        className="w-full px-2 py-1.5 border border-slate-300 rounded-md font-mono"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Release Reason</label>
                    <select
                      value={releaseReason}
                      onChange={(e) => setReleaseReason(e.target.value)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                    >
                      <option value="">All Reasons</option>
                      {filtersMeta.releaseReasons.map((rr) => (
                        <option key={rr} value={rr}>
                          {rr}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Release From</label>
                    <input
                      type="date"
                      value={releaseDateFrom}
                      onChange={(e) => setReleaseDateFrom(e.target.value)}
                      className="w-full px-2 py-1.5 border border-slate-300 rounded-md font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Release To</label>
                    <input
                      type="date"
                      value={releaseDateTo}
                      onChange={(e) => setReleaseDateTo(e.target.value)}
                      className="w-full px-2 py-1.5 border border-slate-300 rounded-md font-mono"
                    />
                  </div>
                </div>
              )}

              {/* Searchable Manual Exclusion Picker */}
              {selectionSummary && (selectionSummary.sampleCases.length > 0 || excludedIds.length > 0 || excludeSearch) && (
                <div className="pt-3 border-t border-slate-100 space-y-2">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="text-[11px] text-slate-500">
                      Search &amp; click any Agreement ID to manually exclude ({excludedIds.length} excluded):
                    </div>
                    <div className="relative">
                      <Search className="w-3 h-3 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={excludeSearch}
                        onChange={(e) => setExcludeSearch(e.target.value)}
                        placeholder="Filter pool by agreement/name..."
                        className="pl-6 pr-2 py-1 text-[11px] border border-slate-300 rounded bg-white w-52"
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                    {selectionSummary.sampleCases.slice(0, 30).map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => setExcludedIds((prev) => [...prev, c.id])}
                        title={`Exclude ${c.agreement_id} (${c.customer_name})`}
                        className="px-2 py-0.5 text-[11px] font-mono bg-slate-100 hover:bg-red-50 hover:text-red-700 border border-slate-200 rounded cursor-pointer"
                      >
                        {c.agreement_id} ×
                      </button>
                    ))}
                    {excludedIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setExcludedIds([])}
                        className="px-2 py-0.5 text-[11px] text-blue-700 underline cursor-pointer"
                      >
                        Restore Excluded ({excludedIds.length})
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* B. Executive Selection + Filters */}
            <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900">
                  B. Eligible Executives ({selectedExecIds.length} selected)
                </h3>
                <div className="flex items-center gap-2 text-xs flex-wrap">
                  <select
                    value={execCityFilter}
                    onChange={(e) => setExecCityFilter(e.target.value)}
                    aria-label="Filter executives by eligible city"
                    className="px-2 py-1 border border-slate-300 rounded bg-white text-xs"
                  >
                    <option value="">All Cities</option>
                    {filtersMeta.cities.map((c) => (
                      <option key={c} value={c}>
                        Eligible: {c}
                      </option>
                    ))}
                  </select>
                  <label className="flex items-center gap-1 cursor-pointer text-slate-700">
                    <input
                      type="checkbox"
                      checked={execOnlyCapacity}
                      onChange={(e) => setExecOnlyCapacity(e.target.checked)}
                    />
                    <span>Available Capacity Only</span>
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedExecIds((prev) =>
                        Array.from(new Set([...prev, ...filteredExecutives.map((e) => e.id)]))
                      )
                    }
                    className="text-blue-700 hover:underline cursor-pointer"
                  >
                    Select Visible
                  </button>
                  <span className="text-slate-300">|</span>
                  <button
                    type="button"
                    onClick={() => setSelectedExecIds([])}
                    className="text-slate-600 hover:underline cursor-pointer"
                  >
                    Clear
                  </button>
                </div>
              </div>

              {filteredExecutives.length === 0 ? (
                <div className="text-xs text-slate-500 py-3">
                  No active employees match the active filters for this client.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto">
                  {filteredExecutives.map((ex) => {
                    const checked = selectedExecIds.includes(ex.id);
                    return (
                      <label
                        key={ex.id}
                        className={`flex items-start gap-2.5 p-2.5 rounded-lg border text-xs cursor-pointer ${
                          checked ? 'border-blue-600 bg-blue-50/40' : 'border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedExecIds((prev) =>
                              checked ? prev.filter((id) => id !== ex.id) : [...prev, ex.id]
                            )
                          }
                          className="mt-0.5"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="font-medium text-slate-900 truncate">{ex.name}</div>
                          <div className="text-slate-500 font-mono tabular-nums mt-0.5">
                            {ex.active_cases}/{ex.max_active_cases} cases · {formatPaise(ex.active_pos_paise, true)}
                          </div>
                          {ex.eligible_cities.length > 0 && (
                            <div className="text-[11px] text-slate-500 truncate">
                              Cities: {ex.eligible_cities.join(', ')}
                            </div>
                          )}
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            {/* C. Algorithm & Dynamic Controls */}
            <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900">
                  C. Distribution Method &amp; Rules
                </h3>
                {strategies.length > 0 && (
                  <select
                    defaultValue=""
                    onChange={(e) => {
                      const found = strategies.find((s) => String(s.id) === e.target.value);
                      if (found) handleLoadStrategy(found);
                    }}
                    className="px-2.5 py-1 text-xs border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">Load Saved Strategy Template...</option>
                    {strategies.map((s) => (
                      <option key={String(s.id)} value={String(s.id)}>
                        {String(s.name)} ({String(s.method)})
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div>
                <select
                  value={method}
                  onChange={(e) => {
                    setMethod(e.target.value as MethodCode);
                    setPreview(null);
                  }}
                  className="w-full px-3 py-2 text-sm font-medium border border-slate-300 rounded-lg bg-white"
                >
                  {METHODS.map((m) => (
                    <option key={m.code} value={m.code}>
                      {m.label} — {m.desc}
                    </option>
                  ))}
                </select>
              </div>

              {showsRemainderRule && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <label className="font-medium text-slate-700">Remainder Distribution Rule</label>
                  <select
                    value={remainderRule}
                    onChange={(e) => setRemainderRule(e.target.value as AllocationRemainderRule)}
                    className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                  >
                    <option value="LARGEST_REMAINDER">Largest Fractional Remainder</option>
                    <option value="ROUND_ROBIN">Sequential Round-Robin</option>
                    <option value="FIRST_EXEC">First Eligible Executive</option>
                    <option value="HIGHEST_WEIGHT">Highest Weight / Ratio Share</option>
                  </select>
                </div>
              )}

              {/* Dynamic Method Controls */}
              {method === 'ROUND_ROBIN' && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs space-y-2">
                  <label className="block font-medium text-slate-700">Starting Executive</label>
                  <select
                    value={startExecId}
                    onChange={(e) => setStartExecId(Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                  >
                    {executives
                      .filter((e) => selectedExecIds.includes(e.id))
                      .map((e) => (
                        <option key={e.id} value={e.id}>
                          {e.name}
                        </option>
                      ))}
                  </select>
                </div>
              )}

              {method === 'ABC_RATIO' && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-slate-700">Executive Percentage Share</span>
                    <span
                      className={`font-mono font-semibold ${
                        Math.abs(ratioTotal - 100) <= 0.05 ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      Total: {ratioTotal.toFixed(1)}% / 100%
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {executives
                      .filter((e) => selectedExecIds.includes(e.id))
                      .map((e) => (
                        <div key={e.id} className="flex items-center justify-between gap-2 bg-white p-2 border border-slate-200 rounded">
                          <span className="truncate">{e.name}</span>
                          <input
                            type="number"
                            min={0}
                            max={100}
                            step="0.5"
                            value={ratios[e.id] ?? 0}
                            onChange={(ev) =>
                              setRatios((prev) => ({ ...prev, [e.id]: Number(ev.target.value) }))
                            }
                            className="w-20 px-2 py-1 border border-slate-300 rounded text-right font-mono"
                          />
                        </div>
                      ))}
                  </div>
                </div>
              )}

              {method === 'WEIGHTED' && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs space-y-2">
                  <div className="font-medium text-slate-700">Executive Weights (e.g. 0.5, 1.0, 1.5)</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {executives
                      .filter((e) => selectedExecIds.includes(e.id))
                      .map((e) => (
                        <div key={e.id} className="flex items-center justify-between gap-2 bg-white p-2 border border-slate-200 rounded">
                          <span className="truncate">{e.name}</span>
                          <input
                            type="number"
                            min={0.1}
                            step="0.1"
                            value={weights[e.id] ?? 1}
                            onChange={(ev) =>
                              setWeights((prev) => ({ ...prev, [e.id]: Number(ev.target.value) }))
                            }
                            className="w-20 px-2 py-1 border border-slate-300 rounded text-right font-mono"
                          />
                        </div>
                      ))}
                  </div>
                </div>
              )}

              {method === 'LOWER_MIDDLE_UPPER' && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs space-y-3">
                  <div className="text-slate-600">
                    Note: Lower, Middle, and Upper classify the selected numeric metric — never case quality.
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Metric</label>
                      <select
                        value={lmuMetric}
                        onChange={(e) => setLmuMetric(e.target.value as typeof lmuMetric)}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                      >
                        <option value="POS">Principal Outstanding (POS)</option>
                        <option value="EMI">EMI Amount</option>
                        <option value="FORECLOSURE">Foreclosure Amount</option>
                        <option value="CASE_AGE">Case Age (Days)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Split Strategy</label>
                      <select
                        value={lmuMode}
                        onChange={(e) => setLmuMode(e.target.value as typeof lmuMode)}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                      >
                        <option value="QUANTILE">Quantile Split (Equal 1/3rds)</option>
                        <option value="VALUE_RANGE">Value-Range Thresholds</option>
                      </select>
                    </div>
                  </div>
                  {lmuMode === 'VALUE_RANGE' && (
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-slate-600 mb-1">Lower Max Threshold</label>
                        <input
                          type="number"
                          value={lmuLowerMax}
                          onChange={(e) => setLmuLowerMax(e.target.value)}
                          className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono bg-white"
                        />
                      </div>
                      <div>
                        <label className="block text-slate-600 mb-1">Middle Max Threshold</label>
                        <input
                          type="number"
                          value={lmuMiddleMax}
                          onChange={(e) => setLmuMiddleMax(e.target.value)}
                          className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono bg-white"
                        />
                      </div>
                    </div>
                  )}

                  {/* Per-Tier Executive Multi-Select */}
                  <div className="space-y-2 pt-2 border-t border-slate-200">
                    <div className="font-medium text-slate-700">
                      Per-Tier Executive Eligibility (leave unchecked to use all selected executives)
                    </div>
                    {(['LOWER', 'MIDDLE', 'UPPER'] as const).map((tierKey) => (
                      <div key={tierKey} className="bg-white border border-slate-200 rounded p-2">
                        <div className="font-semibold text-slate-800 mb-1">{tierKey} Tier</div>
                        <div className="flex flex-wrap gap-2">
                          {executives
                            .filter((e) => selectedExecIds.includes(e.id))
                            .map((ex) => {
                              const checked = tierExecutives[tierKey].includes(ex.id);
                              return (
                                <label key={ex.id} className="flex items-center gap-1 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() =>
                                      setTierExecutives((prev) => ({
                                        ...prev,
                                        [tierKey]: checked
                                          ? prev[tierKey].filter((id) => id !== ex.id)
                                          : [...prev[tierKey], ex.id],
                                      }))
                                    }
                                  />
                                  <span>{ex.name}</span>
                                </label>
                              );
                            })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {method === 'POS_BALANCED' && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs">
                  <label className="block font-medium text-slate-700 mb-1">Balancing Objective</label>
                  <select
                    value={balanceMode}
                    onChange={(e) => setBalanceMode(e.target.value as typeof balanceMode)}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                  >
                    <option value="TOTAL_WORKLOAD">Balance Total Projected Active POS (Existing + New)</option>
                    <option value="BATCH_ONLY">Balance Selected Batch POS Only</option>
                  </select>
                </div>
              )}

              {method === 'RANDOM_SHUFFLE' && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs space-y-2">
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">
                      Reproducibility Seed (leave blank to auto-generate)
                    </label>
                    <input
                      type="text"
                      value={seedInput}
                      onChange={(e) => setSeedInput(e.target.value)}
                      placeholder="Auto-generated cryptographic seed"
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono bg-white"
                    />
                  </div>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={respectCapacityInShuffle}
                      onChange={(e) => setRespectCapacityInShuffle(e.target.checked)}
                    />
                    <span>Enforce executive capacity guardrails during shuffle</span>
                  </label>
                </div>
              )}

              {method === 'BUCKET_WISE' && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={allowBucketFallback}
                        onChange={(e) => setAllowBucketFallback(e.target.checked)}
                      />
                      <span>Fallback to all selected executives if a bucket has no mapped specialists</span>
                    </label>
                    <select
                      value={bucketMode}
                      onChange={(e) => setBucketMode(e.target.value as 'EQUAL' | 'WEIGHTED')}
                      className="px-2 py-1 border border-slate-300 rounded bg-white"
                    >
                      <option value="EQUAL">Equal Split per Bucket</option>
                      <option value="WEIGHTED">Weighted Split per Bucket</option>
                    </select>
                  </div>

                  {filtersMeta.buckets.length > 0 && (
                    <div className="space-y-2 max-h-48 overflow-y-auto">
                      <div className="font-medium text-slate-700">
                        Per-Bucket Executive Matrix (optional override over profile eligible buckets)
                      </div>
                      {filtersMeta.buckets.map((bName) => (
                        <div key={bName} className="bg-white border border-slate-200 rounded p-2 space-y-1.5">
                          <div className="font-semibold text-slate-800">{bName}</div>
                          <div className="flex flex-wrap gap-2">
                            {executives
                              .filter((e) => selectedExecIds.includes(e.id))
                              .map((ex) => {
                                const assigned = (bucketRules[bName] || []).includes(ex.id);
                                return (
                                  <div key={ex.id} className="flex items-center gap-1">
                                    <label className="flex items-center gap-1 cursor-pointer">
                                      <input
                                        type="checkbox"
                                        checked={assigned}
                                        onChange={() => {
                                          const cur = bucketRules[bName] || [];
                                          const next = assigned
                                            ? cur.filter((id) => id !== ex.id)
                                            : [...cur, ex.id];
                                          setBucketRules((prev) => {
                                            const copy = { ...prev };
                                            if (next.length === 0) delete copy[bName];
                                            else copy[bName] = next;
                                            return copy;
                                          });
                                        }}
                                      />
                                      <span>{ex.name}</span>
                                    </label>
                                    {bucketMode === 'WEIGHTED' && assigned && (
                                      <input
                                        type="number"
                                        min={0.1}
                                        step="0.1"
                                        value={bucketWeights[bName]?.[ex.id] ?? ex.default_weight ?? 1}
                                        onChange={(ev) =>
                                          setBucketWeights((prev) => ({
                                            ...prev,
                                            [bName]: {
                                              ...(prev[bName] || {}),
                                              [ex.id]: Number(ev.target.value),
                                            },
                                          }))
                                        }
                                        className="w-12 px-1 py-0.5 border border-slate-300 rounded text-right font-mono text-[11px]"
                                      />
                                    )}
                                  </div>
                                );
                              })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {method === 'CITY_WISE' && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={allowCityFallback}
                        onChange={(e) => setAllowCityFallback(e.target.checked)}
                      />
                      <span>Fallback to all selected executives if a city has zero specialists</span>
                    </label>
                    <select
                      value={cityMode}
                      onChange={(e) => setCityMode(e.target.value as 'EQUAL' | 'WEIGHTED')}
                      className="px-2 py-1 border border-slate-300 rounded bg-white"
                    >
                      <option value="EQUAL">Equal Split per City</option>
                      <option value="WEIGHTED">Weighted Split per City</option>
                    </select>
                  </div>

                  {filtersMeta.cities.length > 0 && (
                    <div className="space-y-2 max-h-48 overflow-y-auto">
                      <div className="font-medium text-slate-700">
                        Per-City Executive Matrix (optional override over profile cities)
                      </div>
                      {filtersMeta.cities.map((cName) => (
                        <div key={cName} className="bg-white border border-slate-200 rounded p-2 space-y-1.5">
                          <div className="font-semibold text-slate-800">{cName}</div>
                          <div className="flex flex-wrap gap-2">
                            {executives
                              .filter((e) => selectedExecIds.includes(e.id))
                              .map((ex) => {
                                const assigned = (cityRules[cName] || []).includes(ex.id);
                                return (
                                  <div key={ex.id} className="flex items-center gap-1">
                                    <label className="flex items-center gap-1 cursor-pointer">
                                      <input
                                        type="checkbox"
                                        checked={assigned}
                                        onChange={() => {
                                          const cur = cityRules[cName] || [];
                                          const next = assigned
                                            ? cur.filter((id) => id !== ex.id)
                                            : [...cur, ex.id];
                                          setCityRules((prev) => {
                                            const copy = { ...prev };
                                            if (next.length === 0) delete copy[cName];
                                            else copy[cName] = next;
                                            return copy;
                                          });
                                        }}
                                      />
                                      <span>{ex.name}</span>
                                    </label>
                                    {cityMode === 'WEIGHTED' && assigned && (
                                      <input
                                        type="number"
                                        min={0.1}
                                        step="0.1"
                                        value={cityWeights[cName]?.[ex.id] ?? ex.default_weight ?? 1}
                                        onChange={(ev) =>
                                          setCityWeights((prev) => ({
                                            ...prev,
                                            [cName]: {
                                              ...(prev[cName] || {}),
                                              [ex.id]: Number(ev.target.value),
                                            },
                                          }))
                                        }
                                        className="w-12 px-1 py-0.5 border border-slate-300 rounded text-right font-mono text-[11px]"
                                      />
                                    )}
                                  </div>
                                );
                              })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {method === 'CUSTOM' && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-slate-700">Custom Allocation Input</span>
                    <select
                      value={customMode}
                      onChange={(e) => setCustomMode(e.target.value as 'COUNT' | 'PERCENT')}
                      className="px-2 py-1 border border-slate-300 rounded bg-white"
                    >
                      <option value="COUNT">Exact Case Counts</option>
                      <option value="PERCENT">Exact Percentages (%)</option>
                    </select>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {executives
                      .filter((e) => selectedExecIds.includes(e.id))
                      .map((e) => (
                        <div key={e.id} className="flex items-center justify-between gap-2 bg-white p-2 border border-slate-200 rounded">
                          <span className="truncate">{e.name}</span>
                          <input
                            type="number"
                            min={0}
                            value={customCounts[e.id] ?? 0}
                            onChange={(ev) =>
                              setCustomCounts((prev) => ({ ...prev, [e.id]: Number(ev.target.value) }))
                            }
                            className="w-20 px-2 py-1 border border-slate-300 rounded text-right font-mono"
                          />
                        </div>
                      ))}
                  </div>
                </div>
              )}

              {method === 'HYBRID' && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs space-y-2.5">
                  <div className="font-medium text-slate-700">Hybrid Multi-Stage Pipeline</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={hybridBucket} onChange={(e) => setHybridBucket(e.target.checked)} />
                      <span>Stage 1: Group by Bucket</span>
                    </label>
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={hybridCity} onChange={(e) => setHybridCity(e.target.checked)} />
                      <span>Stage 2: Respect City Eligibility</span>
                    </label>
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={hybridCap} onChange={(e) => setHybridCap(e.target.checked)} />
                      <span>Stage 4: Respect Capacity Caps</span>
                    </label>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <label className="block text-slate-600 mb-1">Stage 3: Distribution Within Each Group</label>
                      <select
                        value={hybridInner}
                        onChange={(e) => setHybridInner(e.target.value as typeof hybridInner)}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                      >
                        <option value="POS_BALANCED">POS-Balanced</option>
                        <option value="EQUAL">Equal</option>
                        <option value="WEIGHTED">Weighted</option>
                        <option value="ROUND_ROBIN">Round Robin</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-slate-600 mb-1">Stage 5: Remainder Fallback</label>
                      <select
                        value={hybridRemainderFallback}
                        onChange={(e) => setHybridRemainderFallback(e.target.value as 'ROUND_ROBIN' | 'NONE')}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                      >
                        <option value="ROUND_ROBIN">Round-Robin Across Eligible Capacity</option>
                        <option value="NONE">Leave Strict Unmatched Unassigned</option>
                      </select>
                    </div>
                  </div>
                </div>
              )}

              {/* Global Switches */}
              <div className="flex flex-wrap items-center gap-4 pt-2 border-t border-slate-100 text-xs text-slate-700">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allowReassign}
                    onChange={(e) => setAllowReassign(e.target.checked)}
                  />
                  <span>Include already-assigned cases (Reassign)</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={overrideCapacity}
                    onChange={(e) => setOverrideCapacity(e.target.checked)}
                  />
                  <span>Allow capacity override (Management authorization)</span>
                </label>
              </div>

              {overrideCapacity && (
                <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-900">
                  <strong>Capacity Override Active:</strong> Case counts and maximum POS caps may be exceeded for selected executives. This override will be recorded in the allocation audit trail.
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <button
                  onClick={handleGeneratePreview}
                  disabled={busy}
                  className="px-4 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-sm font-medium rounded-lg flex items-center gap-2 cursor-pointer whitespace-nowrap"
                >
                  <Play className="w-4 h-4" />
                  <span>{busy ? 'Computing Preview...' : 'Generate Allocation Preview'}</span>
                </button>

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    placeholder="Save as strategy name..."
                    value={strategyName}
                    onChange={(e) => setStrategyName(e.target.value)}
                    className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
                  />
                  <button
                    type="button"
                    onClick={handleSaveStrategy}
                    className="px-2.5 py-1.5 text-xs font-medium border border-slate-300 hover:bg-slate-50 rounded-md flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <BookmarkPlus className="w-3.5 h-3.5" />
                    <span>Save Template</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Right Live Preview Column */}
          <div className="xl:col-span-5 space-y-5">
            <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-4">
              <h3 className="text-sm font-semibold text-slate-900">
                Live Allocation Preview &amp; Workload Comparison
              </h3>

              {!preview ? (
                <div className="py-12 text-center text-sm text-slate-500 border border-dashed border-slate-200 rounded-lg">
                  Configure selection, executives, and algorithm, then click{' '}
                  <strong>Generate Allocation Preview</strong>. No cases change until you confirm commit.
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="border border-slate-200 rounded-lg p-3">
                      <div className="text-slate-500">Will Assign</div>
                      <div className="text-lg font-bold font-mono tabular-nums text-blue-700">
                        {formatNumber(Number(preview.assignedCount))} cases
                      </div>
                      <div className="font-mono text-slate-600">
                        {formatPaise(Number(preview.assignedPosPaise))}
                      </div>
                    </div>
                    <div className="border border-slate-200 rounded-lg p-3">
                      <div className="text-slate-500">POS Spread / Excluded</div>
                      <div className="text-lg font-bold font-mono tabular-nums text-slate-900">
                        {formatPaise(Number(preview.posImbalanceSpreadPaise), true)}
                      </div>
                      <div className="font-mono text-amber-700">
                        {formatNumber(Number(preview.unassignedCount))} excluded
                      </div>
                    </div>
                  </div>

                  {Boolean(preview.resolvedSeed) && (
                    <div className="text-xs font-mono bg-slate-50 border border-slate-200 px-3 py-2 rounded">
                      Reproducible Seed: <strong>{String(preview.resolvedSeed)}</strong>
                    </div>
                  )}

                  {Array.isArray(preview.warnings) && preview.warnings.length > 0 && (
                    <div className="p-2.5 bg-amber-50 border border-amber-200 rounded text-xs text-amber-900 space-y-1">
                      {(preview.warnings as string[]).map((w, i) => (
                        <div key={i}>{w}</div>
                      ))}
                    </div>
                  )}

                  <div className="overflow-x-auto border border-slate-200 rounded-lg">
                    <table className="w-full text-xs">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                        <tr>
                          <th className="text-left px-2.5 py-2 font-medium">Executive</th>
                          <th className="text-right px-2 py-2 font-medium">Curr</th>
                          <th className="text-right px-2 py-2 font-medium">+New</th>
                          <th className="text-right px-2 py-2 font-medium">Proj</th>
                          <th className="text-right px-2 py-2 font-medium">Curr POS</th>
                          <th className="text-right px-2 py-2 font-medium">+New POS</th>
                          <th className="text-right px-2 py-2 font-medium">Proj POS</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {(preview.perExecutive as Array<Record<string, unknown>>).map((ex) => (
                          <tr
                            key={String(ex.executiveId)}
                            className={ex.capacityViolation ? 'bg-red-50/70' : ''}
                          >
                            <td className="px-2.5 py-2 font-medium text-slate-900">
                              {String(ex.name)}
                              {Boolean(ex.capacityViolation) && (
                                <span className="block text-[10px] text-red-700 font-semibold">
                                  Capacity Exceeded (Max {String(ex.maxCases)})
                                </span>
                              )}
                            </td>
                            <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-600">
                              {String(ex.currentCases)}
                            </td>
                            <td className="px-2 py-2 text-right font-mono tabular-nums text-blue-700 font-semibold">
                              +{String(ex.addedCases)}
                            </td>
                            <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-900">
                              {String(ex.projectedCases)}
                            </td>
                            <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-600">
                              {formatPaise(Number(ex.currentPosPaise), true)}
                            </td>
                            <td className="px-2 py-2 text-right font-mono tabular-nums text-blue-700 font-semibold">
                              +{formatPaise(Number(ex.addedPosPaise), true)}
                            </td>
                            <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-900 font-semibold">
                              {formatPaise(Number(ex.projectedPosPaise), true)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Bucket & City Distribution */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    {Array.isArray(preview.bucketDistribution) && preview.bucketDistribution.length > 0 && (
                      <div className="border border-slate-200 rounded-lg p-3 space-y-1">
                        <div className="font-semibold text-slate-800">Bucket Distribution</div>
                        {(preview.bucketDistribution as Array<{ bucket: string; count: number; posPaise: number }>).map(
                          (b) => (
                            <div key={b.bucket} className="flex justify-between font-mono text-[11px]">
                              <span className="truncate">{b.bucket}</span>
                              <span>
                                {b.count} · {formatPaise(b.posPaise, true)}
                              </span>
                            </div>
                          )
                        )}
                      </div>
                    )}
                    {Array.isArray(preview.cityDistribution) && preview.cityDistribution.length > 0 && (
                      <div className="border border-slate-200 rounded-lg p-3 space-y-1 max-h-40 overflow-y-auto">
                        <div className="font-semibold text-slate-800">City Distribution</div>
                        {(preview.cityDistribution as Array<{ city: string; count: number; posPaise: number }>).map(
                          (c) => (
                            <div key={c.city} className="flex justify-between font-mono text-[11px]">
                              <span className="truncate">{c.city}</span>
                              <span>
                                {c.count} · {formatPaise(c.posPaise, true)}
                              </span>
                            </div>
                          )
                        )}
                      </div>
                    )}
                  </div>

                  {Array.isArray(preview.tierDistribution) && preview.tierDistribution.length > 0 && (
                    <div className="text-xs border border-slate-200 rounded-lg p-3 space-y-1">
                      <div className="font-semibold text-slate-800">Metric Tier Breakdown</div>
                      {(preview.tierDistribution as Array<{ tier: string; count: number; posPaise: number }>).map(
                        (t) => (
                          <div key={t.tier} className="flex justify-between font-mono">
                            <span>{t.tier}</span>
                            <span>
                              {t.count} cases · {formatPaise(t.posPaise, true)}
                            </span>
                          </div>
                        )
                      )}
                    </div>
                  )}

                  {Array.isArray(preview.excludedCases) && preview.excludedCases.length > 0 && (
                    <div className="border border-slate-200 rounded-lg p-3 space-y-1 max-h-36 overflow-y-auto text-xs">
                      <div className="font-semibold text-slate-800">
                        Excluded / Unassigned ({preview.excludedCases.length})
                      </div>
                      {(preview.excludedCases as Array<{ agreementId: string; reason: string }>)
                        .slice(0, 20)
                        .map((ex, i) => (
                          <div key={i} className="text-slate-600 font-mono">
                            {ex.agreementId}: {ex.reason}
                          </div>
                        ))}
                    </div>
                  )}

                  <button
                    onClick={() =>
                      setConfirmCommitToken({
                        token: String(preview.previewToken),
                        count: Number(preview.assignedCount),
                        posPaise: Number(preview.assignedPosPaise),
                        label: `Smart Allocation (${method})`,
                      })
                    }
                    disabled={busy || Number(preview.assignedCount) === 0}
                    className="w-full py-2.5 px-4 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-sm font-medium rounded-lg flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>
                      {busy
                        ? 'Committing Atomic Batch...'
                        : `Confirm & Commit ${formatNumber(Number(preview.assignedCount))} Assignments`}
                    </span>
                  </button>
                </>
              )}
            </div>

            {strategies.length > 0 && (
              <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-2">
                <h4 className="text-xs font-semibold text-slate-700 uppercase tracking-wide">
                  Saved Strategy Templates
                </h4>
                <div className="divide-y divide-slate-100 text-xs">
                  {strategies.map((s) => (
                    <div key={String(s.id)} className="py-2 flex items-center justify-between gap-2">
                      <div>
                        <div className="font-medium text-slate-900">{String(s.name)}</div>
                        <div className="text-slate-500 font-mono">{String(s.method)}</div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => handleLoadStrategy(s)}
                          className="text-blue-700 hover:underline cursor-pointer"
                        >
                          Load
                        </button>
                        <button
                          onClick={async () => {
                            await apiFetch(`/api/v1/allocations/strategies/${s.id}`, {
                              method: 'DELETE',
                            });
                            loadMeta();
                          }}
                          aria-label="Delete template"
                          className="text-slate-400 hover:text-red-700 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {(tab === 'EXCEL' || tab === 'PASTE') && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                {tab === 'EXCEL' ? 'Bulk Excel / CSV Assignment' : 'Bulk Paste Assignment'}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {tab === 'EXCEL'
                  ? 'Upload spreadsheet, verify Agreement ID & Executive Name columns, and validate atomically before commit.'
                  : 'Paste tab, comma, or newline-separated rows (Agreement ID + Executive Name, or Agreement IDs only for one executive).'}
              </p>
            </div>
            {tab === 'EXCEL' && (
              <button
                onClick={() =>
                  downloadWithAuth('/api/v1/allocations/bulk-template.csv', 'bulk_assignment_template.csv')
                }
                className="px-3 py-1.5 text-xs font-medium border border-slate-300 rounded-md flex items-center gap-1.5 self-start cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Template</span>
              </button>
            )}
          </div>

          {tab === 'EXCEL' ? (
            <div className="space-y-4">
              <div className="max-w-lg">
                <input
                  type="file"
                  accept=".csv,.xls,.xlsx"
                  onChange={(e) => handleBulkFileChange(e.target.files?.[0] || null)}
                  className="block w-full text-sm text-slate-700 file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border file:border-slate-300 file:text-xs file:font-medium file:bg-slate-50"
                />
              </div>

              {bulkParsed && (
                <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-3 text-xs">
                  <div className="font-semibold text-slate-800">
                    Column Mapping ({bulkParsed.totalRows} rows detected)
                    {bulkParsed.ambiguous && ' — verify column selection below'}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-xl">
                    <div>
                      <label className="block text-slate-600 mb-1">Agreement ID Column *</label>
                      <select
                        value={bulkParsed.agreementCol}
                        onChange={(e) =>
                          setBulkParsed({ ...bulkParsed, agreementCol: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                      >
                        {bulkParsed.headers.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-slate-600 mb-1">Executive Name Column *</label>
                      <select
                        value={bulkParsed.executiveCol}
                        onChange={(e) =>
                          setBulkParsed({ ...bulkParsed, executiveCol: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                      >
                        {bulkParsed.headers.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  {bulkParsed.sampleRows.length > 0 && (
                    <div className="overflow-x-auto border border-slate-200 rounded bg-white">
                      <table className="w-full text-[11px]">
                        <thead className="bg-slate-50 border-b border-slate-200">
                          <tr>
                            <th className="text-left px-2 py-1.5 font-medium">
                              Mapped Agreement ({bulkParsed.agreementCol})
                            </th>
                            <th className="text-left px-2 py-1.5 font-medium">
                              Mapped Executive ({bulkParsed.executiveCol})
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 font-mono">
                          {bulkParsed.sampleRows.slice(0, 4).map((sr, idx) => (
                            <tr key={idx}>
                              <td className="px-2 py-1">{String(sr[bulkParsed.agreementCol] ?? '')}</td>
                              <td className="px-2 py-1">{String(sr[bulkParsed.executiveCol] ?? '')}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <textarea
                rows={7}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder={'187329802\tRahul Sharma\n178868190\tAmit Verma'}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              <div className="max-w-xs">
                <label className="block text-xs text-slate-600 mb-1">
                  Fallback Executive (when pasting Agreement IDs only)
                </label>
                <select
                  value={bulkDefaultExecId}
                  onChange={(e) => setBulkDefaultExecId(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                >
                  <option value={0}>-- None (require Executive column) --</option>
                  {executives.map((ex) => (
                    <option key={ex.id} value={ex.id}>
                      {ex.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={bulkAllowReassign}
              onChange={(e) => setBulkAllowReassign(e.target.checked)}
            />
            <span>Allow reassignment of currently assigned cases</span>
          </label>

          <button
            onClick={() => handleBulkValidate(tab, false)}
            disabled={busy}
            className="px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium rounded-lg cursor-pointer"
          >
            {busy ? 'Validating...' : 'Validate & Preview Bulk Batch'}
          </button>

          {bulkValidation && (
            <div className="pt-4 border-t border-slate-200 space-y-4">
              <div className="grid grid-cols-3 gap-3 text-xs">
                <div className="border border-slate-200 rounded-lg p-3">
                  <div className="text-slate-500">Total Parsed</div>
                  <div className="text-lg font-bold font-mono">{String(bulkValidation.totalRows)}</div>
                </div>
                <div className="border border-slate-200 rounded-lg p-3">
                  <div className="text-slate-500">Valid Rows</div>
                  <div className="text-lg font-bold font-mono text-emerald-700">
                    {String(bulkValidation.validCount)}
                  </div>
                </div>
                <div className="border border-slate-200 rounded-lg p-3">
                  <div className="text-slate-500">Errors</div>
                  <div className="text-lg font-bold font-mono text-red-700">
                    {String(bulkValidation.errorCount)}
                  </div>
                </div>
              </div>

              {Number(bulkValidation.errorCount) > 0 && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-red-800">Validation Errors</span>
                    {Boolean(bulkValidation.failedBatchId) && (
                      <button
                        type="button"
                        onClick={() =>
                          downloadWithAuth(
                            `/api/v1/allocations/batches/${String(bulkValidation.failedBatchId)}/errors.csv`,
                            `bulk_allocation_errors_${String(bulkValidation.failedBatchId)}.csv`
                          )
                        }
                        className="text-blue-700 hover:underline font-medium flex items-center gap-1 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download Error CSV (Batch #{String(bulkValidation.failedBatchId)})</span>
                      </button>
                    )}
                  </div>
                  <ul className="max-h-32 overflow-y-auto font-mono text-red-700 space-y-0.5">
                    {(bulkValidation.errors as Array<{ rowNumber: number; agreementId: string; errorMessage: string }>).map(
                      (er, idx) => (
                        <li key={idx}>
                          Row {er.rowNumber} ({er.agreementId}): {er.errorMessage}
                        </li>
                      )
                    )}
                  </ul>
                  {Number(bulkValidation.validCount) > 0 && !bulkValidation.previewToken && (
                    <button
                      onClick={() => handleBulkValidate(tab, true)}
                      className="mt-2 px-3 py-1.5 bg-amber-700 text-white rounded-md font-medium cursor-pointer"
                    >
                      Strip Invalid Rows &amp; Generate Valid Preview
                    </button>
                  )}
                </div>
              )}

              {Boolean(bulkValidation.previewToken) && (
                <button
                  onClick={() =>
                    setConfirmCommitToken({
                      token: String(bulkValidation.previewToken),
                      count: Number(bulkValidation.validCount),
                      posPaise: Number(bulkValidation.totalValidPosPaise),
                      label: tab === 'EXCEL' ? 'Bulk Excel Allocation' : 'Bulk Paste Allocation',
                    })
                  }
                  disabled={busy}
                  className="px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-medium rounded-lg flex items-center gap-2 cursor-pointer"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>
                    Confirm Atomic Commit ({String(bulkValidation.validCount)} cases ·{' '}
                    {formatPaise(Number(bulkValidation.totalValidPosPaise))})
                  </span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Allocation Batch Audit Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">Allocation Batch Audit Log</h3>
          <span className="text-xs text-slate-500">Click any row to inspect batch items &amp; executive breakdown</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
              <tr>
                <th className="text-left px-4 py-2.5 font-medium">Batch</th>
                <th className="text-left px-4 py-2.5 font-medium">Client</th>
                <th className="text-left px-4 py-2.5 font-medium">Method</th>
                <th className="text-left px-4 py-2.5 font-medium">Source</th>
                <th className="text-left px-4 py-2.5 font-medium">Status</th>
                <th className="text-right px-4 py-2.5 font-medium">Cases</th>
                <th className="text-right px-4 py-2.5 font-medium">POS</th>
                <th className="text-left px-4 py-2.5 font-medium">Operator</th>
                <th className="text-left px-4 py-2.5 font-medium">Timestamp (IST)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {batches.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-sm text-slate-500">
                    No allocation batches committed yet.
                  </td>
                </tr>
              ) : (
                batches.map((b) => (
                  <tr
                    key={String(b.id)}
                    onClick={() => openBatchDetail(Number(b.id))}
                    className="hover:bg-blue-50/40 cursor-pointer"
                  >
                    <td className="px-4 py-2.5 font-mono text-xs text-blue-800 font-semibold">
                      #{String(b.id)}
                    </td>
                    <td className="px-4 py-2.5">{String(b.client_name)}</td>
                    <td className="px-4 py-2.5 font-mono text-xs">{String(b.method)}</td>
                    <td className="px-4 py-2.5 text-xs text-slate-600">{String(b.import_method)}</td>
                    <td className="px-4 py-2.5 text-xs font-semibold">
                      <span className={b.status === 'FAILED' ? 'text-red-700' : 'text-emerald-700'}>
                        {String(b.status)}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                      {formatNumber(Number(b.total_cases))}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                      {formatPaise(Number(b.total_pos_paise))}
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">{String(b.operator_name)}</td>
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

      {/* Batch Detail Modal */}
      {batchDetail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-slate-900/50" onClick={() => setBatchDetail(null)} />
          <div className="relative z-10 w-full max-w-3xl bg-white border border-slate-200 rounded-xl shadow-xl max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 font-mono">
                  Batch #{String(batchDetail.batch.id)} · {String(batchDetail.batch.method)} ({String(batchDetail.batch.status)})
                </h3>
                <div className="text-xs text-slate-500 mt-0.5">
                  {String(batchDetail.batch.client_name)} · By {String(batchDetail.batch.operator_name)} ·{' '}
                  {formatIstDateTime(String(batchDetail.batch.created_at))}
                </div>
              </div>
              <div className="flex items-center gap-2">
                {batchDetail.batch.status === 'FAILED' && (
                  <button
                    type="button"
                    onClick={() =>
                      downloadWithAuth(
                        `/api/v1/allocations/batches/${String(batchDetail.batch.id)}/errors.csv`,
                        `bulk_allocation_errors_${String(batchDetail.batch.id)}.csv`
                      )
                    }
                    className="px-3 py-1.5 text-xs font-medium border border-red-200 text-red-700 hover:bg-red-50 rounded-md flex items-center gap-1 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Errors CSV</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setBatchDetail(null)}
                  className="p-1.5 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              {batchDetail.executives.length > 0 && (
                <div>
                  <div className="font-semibold text-slate-800 mb-2">Executive Breakdown</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {batchDetail.executives.map((ex, i) => (
                      <div key={i} className="border border-slate-200 rounded p-2.5 flex justify-between">
                        <span className="font-medium text-slate-900">{String(ex.executive_name)}</span>
                        <span className="font-mono tabular-nums text-slate-700">
                          {String(ex.assigned_count)} cases · {formatPaise(Number(ex.assigned_pos_paise))}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <div className="font-semibold text-slate-800 mb-2">
                  Batch Items ({batchDetail.items.length})
                </div>
                <div className="border border-slate-200 rounded overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="text-left px-3 py-2 font-medium">Agreement ID</th>
                        <th className="text-left px-3 py-2 font-medium">Previous Owner</th>
                        <th className="text-left px-3 py-2 font-medium">New Owner</th>
                        <th className="text-right px-3 py-2 font-medium">POS</th>
                        <th className="text-left px-3 py-2 font-medium">Status / Message</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {batchDetail.items.map((it, idx) => (
                        <tr key={idx}>
                          <td className="px-3 py-1.5 font-mono">{String(it.agreement_id)}</td>
                          <td className="px-3 py-1.5 text-slate-600">{String(it.previous_owner_name || '—')}</td>
                          <td className="px-3 py-1.5 text-slate-900">{String(it.new_owner_name || '—')}</td>
                          <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                            {formatPaise(Number(it.assigned_pos_paise || 0))}
                          </td>
                          <td className="px-3 py-1.5">
                            <span className={it.status === 'ERROR' ? 'text-red-700 font-mono' : 'text-emerald-700'}>
                              {it.error_message ? String(it.error_message) : String(it.status)}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      <ConfirmActionModal
        open={Boolean(confirmCommitToken)}
        title="Confirm Atomic Allocation Commit"
        summary="This atomically updates case ownership, writes open intervals to Case Ownership History, and records an immutable allocation audit batch."
        details={
          confirmCommitToken
            ? [
                { label: 'Method', value: confirmCommitToken.label },
                { label: 'Assigned Cases', value: formatNumber(confirmCommitToken.count) },
                { label: 'Assigned POS', value: formatPaise(confirmCommitToken.posPaise) },
              ]
            : []
        }
        confirmLabel="Commit Allocation Batch"
        confirmTone="emerald"
        showRemarks={false}
        busy={busy}
        onConfirm={() => {
          if (confirmCommitToken) handleCommitToken(confirmCommitToken.token);
        }}
        onCancel={() => setConfirmCommitToken(null)}
      />
    </div>
  );
};
