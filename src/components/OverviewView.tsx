import React, { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  Database,
  Upload,
  GitBranch,
  Trash2,
  AlertTriangle,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatIstDateTime, formatNumber, formatPaise } from '../lib/format';
import type {
  AuthUser,
  EmployeeDashboardData,
  ManagementDashboardData,
} from '../types';
import type { NavSection } from './LayoutShell';

interface OverviewViewProps {
  user: AuthUser;
  selectedClientId: number | null;
  onNavigate: (nav: NavSection) => void;
  onDrillToCases: (filter: {
    assignedState?: string;
    bucket?: string;
    city?: string;
    ownerId?: string;
    paidState?: string;
  }) => void;
  onRefreshOrgState: () => Promise<void>;
}

export const OverviewView: React.FC<OverviewViewProps> = ({
  user,
  selectedClientId,
  onNavigate,
  onDrillToCases,
  onRefreshOrgState,
}) => {
  const isMgmt = user.role_code === 'MANAGEMENT';

  // Cascading 4-tier filter hierarchy state: 1. Assigned/Unassigned -> 2. Bucket -> 3. City -> 4. Executive -> Paid/Unpaid
  const [assignedState, setAssignedState] = useState('');
  const [bucket, setBucket] = useState('');
  const [city, setCity] = useState('');
  const [executiveId, setExecutiveId] = useState('');
  const [paidState, setPaidState] = useState('');

  const [mgmtData, setMgmtData] = useState<ManagementDashboardData | null>(null);
  const [empData, setEmpData] = useState<EmployeeDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [demoPassword, setDemoPassword] = useState('Demo@1234');
  const [demoBusy, setDemoBusy] = useState(false);
  const [confirmClearDemo, setConfirmClearDemo] = useState(false);

  const loadDashboard = async () => {
    setLoading(true);
    setError(null);
    try {
      const p = new URLSearchParams();
      if (selectedClientId) p.set('clientId', String(selectedClientId));
      if (isMgmt) {
        if (assignedState) p.set('assignedState', assignedState);
        if (bucket) p.set('bucket', bucket);
        if (city) p.set('city', city);
        if (executiveId && assignedState === 'ASSIGNED') p.set('executiveId', executiveId);
        if (paidState) p.set('paidState', paidState);
        const data = await apiFetch<ManagementDashboardData>(
          `/api/v1/dashboard/management?${p.toString()}`
        );
        setMgmtData(data);
      } else {
        const data = await apiFetch<EmployeeDashboardData>(
          `/api/v1/dashboard/employee?${p.toString()}`
        );
        setEmpData(data);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDashboard();
  }, [selectedClientId, isMgmt, assignedState, bucket, city, executiveId, paidState]);

  const handleAssignedStateChange = (next: string) => {
    setAssignedState(next);
    setBucket('');
    setCity('');
    setExecutiveId('');
  };

  const handleBucketChange = (next: string) => {
    setBucket(next);
    setCity('');
    setExecutiveId('');
  };

  const handleCityChange = (next: string) => {
    setCity(next);
    setExecutiveId('');
  };

  const resetHierarchy = () => {
    setAssignedState('');
    setBucket('');
    setCity('');
    setExecutiveId('');
    setPaidState('');
  };

  const handleLoadDemo = async () => {
    setDemoBusy(true);
    setError(null);
    try {
      await apiFetch('/api/v1/auth/load-demo', {
        method: 'POST',
        body: JSON.stringify({ demoEmployeePassword: demoPassword }),
      });
      await onRefreshOrgState();
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load demo portfolio.');
    } finally {
      setDemoBusy(false);
    }
  };

  const handleClearDemo = async () => {
    setDemoBusy(true);
    setError(null);
    try {
      await apiFetch('/api/v1/auth/clear-demo', { method: 'POST' });
      setConfirmClearDemo(false);
      await onRefreshOrgState();
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear demo data.');
    } finally {
      setDemoBusy(false);
    }
  };

  if (loading && !mgmtData && !empData) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {[1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
            <div key={i} className="h-24 bg-white border border-slate-200 rounded-lg animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  // Empty State for First-Run Management or Unallocated Employee
  const isPortfolioEmpty = isMgmt
    ? Boolean(mgmtData && mgmtData.kpis.totalCases === 0 && !assignedState && !bucket && !city && !paidState)
    : Boolean(empData && empData.kpis.myActiveCases === 0 && empData.kpis.myRollbackCases === 0 && empData.kpis.myPendingReleaseRequests === 0 && empData.kpis.myIncomingTransferRequests === 0 && empData.kpis.myDacCollectionPaise === 0);

  if (isPortfolioEmpty) {
    return (
      <div className="space-y-6">
        {error && (
          <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg">{error}</div>
        )}
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-center max-w-2xl mx-auto">
          <Database className="w-8 h-8 text-slate-400 mx-auto" />
          <h2 className="mt-3 text-lg font-semibold text-slate-900">
            {isMgmt ? 'No Cases in Selected Portfolio' : 'No Active Cases Assigned Yet'}
          </h2>
          <p className="mt-1.5 text-sm text-slate-600">
            {isMgmt
              ? 'Create a financial client and import your first Master Allocation CSV/XLSX sheet, or load the optional Demo Portfolio to evaluate all 23 modules immediately.'
              : 'Management has not allocated active cases to your account under this client scope yet.'}
          </p>

          {isMgmt && (
            <div className="mt-6 flex flex-col sm:flex-row items-center justify-center gap-3">
              <button
                onClick={() => onNavigate('imports')}
                className="px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium rounded-lg flex items-center gap-2 cursor-pointer whitespace-nowrap"
              >
                <Upload className="w-4 h-4" />
                <span>Import Master Allocation</span>
              </button>
              <button
                onClick={() => onNavigate('clients-employees')}
                className="px-4 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-sm font-medium rounded-lg cursor-pointer whitespace-nowrap"
              >
                Manage Clients &amp; Team
              </button>
            </div>
          )}

          {isMgmt && (
            <div className="mt-8 pt-6 border-t border-slate-200 text-left max-w-md mx-auto">
              <div className="text-xs font-semibold text-slate-700 uppercase tracking-wide">
                Optional Demo Data Loader
              </div>
              <p className="mt-1 text-xs text-slate-500">
                Seeds 3 financial clients, 5 field executives, 48 unique cases, historical payments (DAC/ECS/Special), releases, transfers, and rollback data.
              </p>
              <div className="mt-3 flex items-center gap-2">
                <input
                  type="text"
                  value={demoPassword}
                  onChange={(e) => setDemoPassword(e.target.value)}
                  placeholder="Demo executive password"
                  aria-label="Demo executive password"
                  className="flex-1 px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
                <button
                  onClick={handleLoadDemo}
                  disabled={demoBusy}
                  className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-lg whitespace-nowrap cursor-pointer"
                >
                  {demoBusy ? 'Loading...' : 'Load Demo Data'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // ==================== EMPLOYEE 8-KPI DASHBOARD ====================
  if (!isMgmt && empData) {
    const k = empData.kpis;
    return (
      <div className="space-y-6">
        {error && (
          <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg">{error}</div>
        )}

        <div className="flex items-center justify-between text-xs text-slate-500">
          <span>Scoped strictly to your active workload &amp; historical attributed collection · IST</span>
          <button
            onClick={loadDashboard}
            className="text-slate-600 hover:text-slate-900 flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
        </div>

        {/* 8 Employee KPIs */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          <button
            onClick={() => onDrillToCases({})}
            className="text-left bg-white border border-slate-200 hover:border-blue-400 rounded-lg p-4 cursor-pointer group"
          >
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>My Active Cases</span>
              <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700" />
            </div>
            <div className="mt-1.5 text-2xl font-bold text-slate-900 font-mono tabular-nums">
              {formatNumber(k.myActiveCases)}
            </div>
            <div className="mt-1 text-xs text-slate-500">Click to open My Cases</div>
          </button>

          <button
            onClick={() => onDrillToCases({})}
            className="text-left bg-white border border-slate-200 hover:border-blue-400 rounded-lg p-4 cursor-pointer group"
          >
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>My Active POS</span>
              <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700" />
            </div>
            <div className="mt-1.5 text-2xl font-bold text-slate-900 font-mono tabular-nums">
              {formatPaise(k.myActivePosPaise, true)}
            </div>
            <div className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
              {formatPaise(k.myActivePosPaise)}
            </div>
          </button>

          <button
            onClick={() => onNavigate('payments')}
            className="text-left bg-white border border-slate-200 hover:border-blue-400 rounded-lg p-4 cursor-pointer group"
          >
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>My DAC Collection</span>
              <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700" />
            </div>
            <div className="mt-1.5 text-2xl font-bold text-emerald-700 font-mono tabular-nums">
              {formatPaise(k.myDacCollectionPaise, true)}
            </div>
            <div className="mt-1 text-xs text-slate-500">ECS &amp; Special excluded</div>
          </button>

          <button
            onClick={() => onNavigate('payments')}
            className="text-left bg-white border border-slate-200 hover:border-blue-400 rounded-lg p-4 cursor-pointer group"
          >
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>My ECS</span>
              <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700" />
            </div>
            <div className="mt-1.5 text-2xl font-bold text-slate-900 font-mono tabular-nums">
              {formatPaise(k.myEcsPaise, true)}
            </div>
            <div className="mt-1 text-xs text-slate-500">Mandate collection</div>
          </button>

          <button
            onClick={() => onNavigate('payments')}
            className="text-left bg-white border border-slate-200 hover:border-blue-400 rounded-lg p-4 cursor-pointer group"
          >
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>My Special</span>
              <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700" />
            </div>
            <div className="mt-1.5 text-2xl font-bold text-slate-900 font-mono tabular-nums">
              {formatPaise(k.mySpecialPaise, true)}
            </div>
            <div className="mt-1 text-xs text-slate-500">Special / settlement</div>
          </button>

          <button
            onClick={() => onNavigate('releases')}
            className="text-left bg-white border border-slate-200 hover:border-blue-400 rounded-lg p-4 cursor-pointer group"
          >
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>My Pending Release Requests</span>
              <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700" />
            </div>
            <div className="mt-1.5 text-2xl font-bold text-amber-700 font-mono tabular-nums">
              {formatNumber(k.myPendingReleaseRequests)}
            </div>
            <div className="mt-1 text-xs text-slate-500">Awaiting management decision</div>
          </button>

          <button
            onClick={() => onNavigate('transfers')}
            className="text-left bg-white border border-slate-200 hover:border-blue-400 rounded-lg p-4 cursor-pointer group"
          >
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>My Incoming Transfer Requests</span>
              <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700" />
            </div>
            <div className="mt-1.5 text-2xl font-bold text-blue-700 font-mono tabular-nums">
              {formatNumber(k.myIncomingTransferRequests)}
            </div>
            <div className="mt-1 text-xs text-slate-500">Needs your acceptance</div>
          </button>

          <button
            onClick={() => onNavigate('rollback')}
            className="text-left bg-white border border-slate-200 hover:border-blue-400 rounded-lg p-4 cursor-pointer group"
          >
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>My Rollback Cases</span>
              <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700" />
            </div>
            <div className="mt-1.5 text-2xl font-bold text-slate-900 font-mono tabular-nums">
              {formatNumber(k.myRollbackCases)}
            </div>
            <div className="mt-1 text-xs text-slate-500">Tracked outside active load</div>
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">My Active Cases by Bucket</h2>
              <span className="text-xs text-slate-500">Click row to open register</span>
            </div>
            <table className="w-full text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                <tr>
                  <th className="text-left font-medium px-4 py-2">Bucket</th>
                  <th className="text-right font-medium px-4 py-2">Cases</th>
                  <th className="text-right font-medium px-4 py-2">Active POS</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {empData.bucketBreakdown.map((b) => (
                  <tr
                    key={b.bucket}
                    onClick={() =>
                      onDrillToCases({ bucket: b.bucket === 'Unspecified' ? undefined : b.bucket })
                    }
                    className="hover:bg-slate-50 cursor-pointer"
                  >
                    <td className="px-4 py-2.5 font-medium text-slate-900">{b.bucket}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatNumber(b.case_count)}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatPaise(b.pos_paise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">Recent Attributed Payments</h2>
              <button
                onClick={() => onNavigate('payments')}
                className="text-xs font-medium text-blue-700 hover:text-blue-800 cursor-pointer"
              >
                Full Collection Ledger
              </button>
            </div>
            {empData.recentPayments.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No payment transactions attributed to your ownership intervals yet.
              </div>
            ) : (
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="text-left font-medium px-4 py-2">Agreement ID</th>
                    <th className="text-left font-medium px-4 py-2">Type / Status</th>
                    <th className="text-right font-medium px-4 py-2">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {empData.recentPayments.map((pt) => (
                    <tr key={pt.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2">
                        <div className="font-mono text-xs font-medium text-slate-900">{pt.agreement_id}</div>
                        <div className="text-xs text-slate-500">{pt.customer_name}</div>
                      </td>
                      <td className="px-4 py-2 text-xs">
                        <span className="font-semibold text-slate-800">{pt.payment_type}</span>
                        <span className="text-slate-500"> · {pt.decision}</span>
                      </td>
                      <td className="px-4 py-2 text-right font-mono tabular-nums text-xs font-semibold text-slate-900">
                        {formatPaise(pt.amount_paise)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    );
  }

  // ==================== MANAGEMENT 17-KPI DASHBOARD ====================
  const k = mgmtData!.kpis;
  const drillBase = {
    assignedState: assignedState || undefined,
    bucket: bucket || undefined,
    city: city || undefined,
    ownerId: assignedState === 'ASSIGNED' && executiveId ? executiveId : undefined,
    paidState: paidState || undefined,
  };
  const hasFilters = Boolean(assignedState || bucket || city || executiveId || paidState);

  return (
    <div className="space-y-5">
      {error && (
        <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg">{error}</div>
      )}

      {user.is_demo && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-sm text-amber-900">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold">Demo Environment Active:</span> Sample portfolio, payments, releases, transfers, and rollbacks are loaded.
            </div>
          </div>
          {!confirmClearDemo ? (
            <button
              onClick={() => setConfirmClearDemo(true)}
              className="px-3 py-1.5 text-xs font-medium bg-white border border-amber-300 text-amber-900 hover:bg-amber-100 rounded-md whitespace-nowrap shrink-0 cursor-pointer"
            >
              Clear Demo Data
            </button>
          ) : (
            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={handleClearDemo}
                disabled={demoBusy}
                className="px-3 py-1.5 text-xs font-medium bg-red-700 text-white hover:bg-red-800 rounded-md flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{demoBusy ? 'Clearing...' : 'Confirm Wipe'}</span>
              </button>
              <button
                onClick={() => setConfirmClearDemo(false)}
                className="px-2.5 py-1.5 text-xs text-slate-700 hover:bg-amber-100 rounded-md cursor-pointer"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      )}

      {/* 4-Tier Cascading Filter Bar (Section 16 exact order) */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="text-xs font-medium text-slate-700">
            Portfolio Drill Hierarchy: Overview → 1. Assigned/Unassigned → 2. Bucket → 3. City → 4. Executive → Paid/Unpaid
          </div>
          <div className="flex items-center gap-3">
            {hasFilters && (
              <button
                onClick={resetHierarchy}
                className="text-xs font-medium text-blue-700 hover:text-blue-800 flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset Hierarchy</span>
              </button>
            )}
            <button
              onClick={loadDashboard}
              className="text-xs text-slate-600 hover:text-slate-900 flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              1. Assigned / Unassigned
            </label>
            <select
              value={assignedState}
              onChange={(e) => handleAssignedStateChange(e.target.value)}
              className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
            >
              <option value="">All Cases</option>
              <option value="ASSIGNED">Assigned Only</option>
              <option value="UNASSIGNED">Unassigned Only</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">2. Bucket</label>
            <select
              value={bucket}
              onChange={(e) => handleBucketChange(e.target.value)}
              className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
            >
              <option value="">All Buckets</option>
              {mgmtData!.facets.buckets.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">3. City</label>
            <select
              value={city}
              onChange={(e) => handleCityChange(e.target.value)}
              className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
            >
              <option value="">All Cities</option>
              {mgmtData!.facets.cities.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          {assignedState === 'ASSIGNED' && (
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">
                4. Executive (Assigned Only)
              </label>
              <select
                value={executiveId}
                onChange={(e) => setExecutiveId(e.target.value)}
                className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">All Executives</option>
                {mgmtData!.facets.executives.map((ex) => (
                  <option key={ex.id} value={ex.id}>
                    {ex.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Paid / Unpaid Status</label>
            <select
              value={paidState}
              onChange={(e) => setPaidState(e.target.value)}
              className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
            >
              <option value="">All Payment States</option>
              <option value="PAID">Paid / Partial / Settled</option>
              <option value="UNPAID">Unpaid Only</option>
            </select>
          </div>
        </div>
      </div>

      {/* Section 16: All 17 Clickable Management KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {/* 1 & 2: Total Cases / Total POS */}
        <button
          onClick={() => onDrillToCases(drillBase)}
          className="text-left bg-white border border-slate-200 hover:border-blue-400 rounded-lg p-3.5 cursor-pointer group"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
            <span>Total Cases</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700" />
          </div>
          <div className="mt-1 text-xl font-bold text-slate-900 font-mono tabular-nums">
            {formatNumber(k.totalCases)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-600 font-mono tabular-nums">
            POS {formatPaise(k.totalPosPaise, true)}
          </div>
        </button>

        {/* 3 & 4: Assigned Cases / Assigned POS */}
        <button
          onClick={() => onDrillToCases({ ...drillBase, assignedState: 'ASSIGNED' })}
          className="text-left bg-white border border-slate-200 hover:border-blue-400 rounded-lg p-3.5 cursor-pointer group"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
            <span>Assigned Cases</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700" />
          </div>
          <div className="mt-1 text-xl font-bold text-emerald-700 font-mono tabular-nums">
            {formatNumber(k.assignedCases)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-600 font-mono tabular-nums">
            POS {formatPaise(k.assignedPosPaise, true)}
          </div>
        </button>

        {/* 5 & 6: Unassigned Cases / Unassigned POS */}
        <button
          onClick={() => onDrillToCases({ ...drillBase, assignedState: 'UNASSIGNED', ownerId: undefined })}
          className="text-left bg-white border border-slate-200 hover:border-blue-400 rounded-lg p-3.5 cursor-pointer group"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
            <span>Unassigned Cases</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700" />
          </div>
          <div className="mt-1 text-xl font-bold text-amber-700 font-mono tabular-nums">
            {formatNumber(k.unassignedCases)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-600 font-mono tabular-nums">
            POS {formatPaise(k.unassignedPosPaise, true)}
          </div>
        </button>

        {/* 7 & 8: Paid Cases / Paid POS */}
        <button
          onClick={() => onDrillToCases({ ...drillBase, paidState: 'PAID' })}
          className="text-left bg-white border border-slate-200 hover:border-blue-400 rounded-lg p-3.5 cursor-pointer group"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
            <span>Paid Cases</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700" />
          </div>
          <div className="mt-1 text-xl font-bold text-emerald-700 font-mono tabular-nums">
            {formatNumber(k.paidCases)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-600 font-mono tabular-nums">
            POS {formatPaise(k.paidPosPaise, true)}
          </div>
        </button>

        {/* 9 & 10: Unpaid Cases / Unpaid POS */}
        <button
          onClick={() => onDrillToCases({ ...drillBase, paidState: 'UNPAID' })}
          className="text-left bg-white border border-slate-200 hover:border-blue-400 rounded-lg p-3.5 cursor-pointer group"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
            <span>Unpaid Cases</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700" />
          </div>
          <div className="mt-1 text-xl font-bold text-slate-900 font-mono tabular-nums">
            {formatNumber(k.unpaidCases)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-600 font-mono tabular-nums">
            POS {formatPaise(k.unpaidPosPaise, true)}
          </div>
        </button>

        {/* 11: Pending Settlement Review */}
        <button
          onClick={() => onDrillToCases({ ...drillBase, paidState: 'PENDING_SETTLEMENT' })}
          className="text-left bg-white border border-slate-200 hover:border-blue-400 rounded-lg p-3.5 cursor-pointer group"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
            <span>Pending Settlement</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700" />
          </div>
          <div className="mt-1 text-xl font-bold text-blue-700 font-mono tabular-nums">
            {formatNumber(k.pendingSettlementReviewCases)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-600 font-mono tabular-nums">
            POS {formatPaise(k.pendingSettlementReviewPosPaise, true)}
          </div>
        </button>

        {/* 12: Ready to Assign */}
        <button
          onClick={() => onNavigate('releases')}
          className="text-left bg-white border border-slate-200 hover:border-blue-400 rounded-lg p-3.5 cursor-pointer group"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
            <span>Ready to Assign</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700" />
          </div>
          <div className="mt-1 text-xl font-bold text-blue-700 font-mono tabular-nums">
            {formatNumber(k.readyToAssignCases)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-600 font-mono tabular-nums">
            POS {formatPaise(k.readyToAssignPosPaise, true)}
          </div>
        </button>

        {/* 13: Release Requests */}
        <button
          onClick={() => onNavigate('releases')}
          className="text-left bg-white border border-slate-200 hover:border-blue-400 rounded-lg p-3.5 cursor-pointer group"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
            <span>Release Requests</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700" />
          </div>
          <div className="mt-1 text-xl font-bold text-amber-700 font-mono tabular-nums">
            {formatNumber(k.releaseRequestsCount)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">Pending approval</div>
        </button>

        {/* 14: Rollback Cases */}
        <button
          onClick={() => onNavigate('rollback')}
          className="text-left bg-white border border-slate-200 hover:border-blue-400 rounded-lg p-3.5 cursor-pointer group"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
            <span>Rollback Cases</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700" />
          </div>
          <div className="mt-1 text-xl font-bold text-slate-900 font-mono tabular-nums">
            {formatNumber(k.rollbackCases)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-600 font-mono tabular-nums">
            POS {formatPaise(k.rollbackPosPaise, true)}
          </div>
        </button>

        {/* 15: Total DAC Collection */}
        <button
          onClick={() => onNavigate('payments')}
          className="text-left bg-white border border-slate-200 hover:border-blue-400 rounded-lg p-3.5 cursor-pointer group"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
            <span>Total DAC Collection</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700" />
          </div>
          <div className="mt-1 text-xl font-bold text-emerald-700 font-mono tabular-nums">
            {formatPaise(k.totalDacPaise, true)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">Paid DAC only</div>
        </button>

        {/* 16: Total ECS */}
        <button
          onClick={() => onNavigate('payments')}
          className="text-left bg-white border border-slate-200 hover:border-blue-400 rounded-lg p-3.5 cursor-pointer group"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
            <span>Total ECS</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700" />
          </div>
          <div className="mt-1 text-xl font-bold text-slate-900 font-mono tabular-nums">
            {formatPaise(k.totalEcsPaise, true)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">Excluded from DAC</div>
        </button>

        {/* 17: Total Special */}
        <button
          onClick={() => onNavigate('payments')}
          className="text-left bg-white border border-slate-200 hover:border-blue-400 rounded-lg p-3.5 cursor-pointer group"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
            <span>Total Special</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700" />
          </div>
          <div className="mt-1 text-xl font-bold text-slate-900 font-mono tabular-nums">
            {formatPaise(k.totalSpecialPaise, true)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">
            {k.pendingPaymentDecisionsCount > 0
              ? `${k.pendingPaymentDecisionsCount} pending review`
              : 'Excluded from DAC'}
          </div>
        </button>
      </div>

      {/* Hierarchical Drill-Down Ledger Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Hierarchical Portfolio Breakdown ({mgmtData!.hierarchyLevel.replace('_', ' ')})
            </h2>
            <p className="text-xs text-slate-500">
              Unique case POS &amp; Paid/Unpaid reconciliation — click any row to drill deeper or open Case Register.
            </p>
          </div>
          <button
            onClick={() => onDrillToCases(drillBase)}
            className="px-3 py-1.5 text-xs font-medium text-blue-700 border border-blue-200 hover:bg-blue-50 rounded-md whitespace-nowrap cursor-pointer self-start"
          >
            Open Agreement Register
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
              <tr>
                <th className="text-left font-medium px-4 py-2.5">Segment</th>
                <th className="text-right font-medium px-4 py-2.5">Total Cases</th>
                <th className="text-right font-medium px-4 py-2.5">Total POS</th>
                <th className="text-right font-medium px-4 py-2.5">Paid Cases</th>
                <th className="text-right font-medium px-4 py-2.5">Paid POS</th>
                <th className="text-right font-medium px-4 py-2.5">Unpaid Cases</th>
                <th className="text-right font-medium px-4 py-2.5">Unpaid POS</th>
                <th className="text-right font-medium px-4 py-2.5">Pending Review</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {mgmtData!.breakdownRows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-xs text-slate-500">
                    No cases match the active hierarchy filters.
                  </td>
                </tr>
              ) : (
                mgmtData!.breakdownRows.map((row) => (
                  <tr
                    key={row.label}
                    onClick={() => {
                      const lvl = mgmtData!.hierarchyLevel;
                      if (lvl === 'ALLOCATION_STATE') {
                        handleAssignedStateChange(row.label === 'Assigned' ? 'ASSIGNED' : 'UNASSIGNED');
                      } else if (lvl === 'BUCKET') {
                        if (row.label !== 'Unspecified') handleBucketChange(row.label);
                      } else if (lvl === 'CITY') {
                        if (row.label !== 'Unspecified') handleCityChange(row.label);
                      } else if (lvl === 'EXECUTIVE' && row.executiveId) {
                        setExecutiveId(String(row.executiveId));
                      } else {
                        onDrillToCases({
                          ...drillBase,
                          paidState: row.label === 'Paid' ? 'PAID' : 'UNPAID',
                        });
                      }
                    }}
                    className="hover:bg-blue-50/40 cursor-pointer"
                  >
                    <td className="px-4 py-2.5 font-medium text-blue-800">{row.label}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-900">
                      {formatNumber(row.totalCases)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium text-slate-900">
                      {formatPaise(row.totalPosPaise)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-emerald-700">
                      {formatNumber(row.paidCases)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-emerald-700">
                      {formatPaise(row.paidPosPaise)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-700">
                      {formatNumber(row.unpaidCases)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-700">
                      {formatPaise(row.unpaidPosPaise)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-amber-700">
                      {formatNumber(row.pendingReviewCases)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Recent Allocation Batches */}
      {mgmtData!.recentBatches.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Recent Smart Distribution Batches</h2>
            <button
              onClick={() => onNavigate('allocation')}
              className="text-xs font-medium text-blue-700 hover:text-blue-800 flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <GitBranch className="w-3.5 h-3.5" />
              <span>Open Allocation Engine</span>
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                <tr>
                  <th className="text-left font-medium px-4 py-2.5">Batch</th>
                  <th className="text-left font-medium px-4 py-2.5">Client</th>
                  <th className="text-left font-medium px-4 py-2.5">Algorithm</th>
                  <th className="text-right font-medium px-4 py-2.5">Cases</th>
                  <th className="text-right font-medium px-4 py-2.5">Total POS</th>
                  <th className="text-left font-medium px-4 py-2.5">Operator</th>
                  <th className="text-left font-medium px-4 py-2.5">Committed (IST)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {mgmtData!.recentBatches.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5 font-mono text-slate-700">#{b.id}</td>
                    <td className="px-4 py-2.5 text-slate-900">{b.client_name}</td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-700">{b.method}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-900">
                      {formatNumber(b.total_cases)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-900">
                      {formatPaise(b.total_pos_paise)}
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">{b.operator_name}</td>
                    <td className="px-4 py-2.5 text-xs text-slate-600 font-mono">
                      {formatIstDateTime(b.created_at)}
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
