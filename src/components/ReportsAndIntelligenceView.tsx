import React, { useEffect, useState } from 'react';
import { BarChart3, Download, Sparkles, ArrowUpRight, RefreshCw } from 'lucide-react';
import { apiFetch, downloadWithAuth } from '../lib/api';
import { formatIstDateTime, formatNumber, formatPaise } from '../lib/format';
import type { CaseFilterState } from '../types';
import type { NavSection } from './LayoutShell';

interface ReportsAndIntelligenceViewProps {
  selectedClientId: number | null;
  onNavigate: (nav: NavSection) => void;
  onDrillToCases: (filter: CaseFilterState) => void;
}

interface ReportDef {
  key: string;
  title: string;
  category: string;
  description: string;
}

interface ReportColumn {
  key: string;
  label: string;
  type: 'text' | 'number' | 'money' | 'date';
}

interface InsightItem {
  id: string;
  category: 'Verified Fact' | 'Calculated Indicator' | 'Suggested Action' | 'Incomplete Data';
  title: string;
  summary: string;
  metricValue: string;
  agreementIds: string[];
  actionTarget?: string;
}

export const ReportsAndIntelligenceView: React.FC<ReportsAndIntelligenceViewProps> = ({
  selectedClientId,
  onNavigate,
  onDrillToCases,
}) => {
  const [subTab, setSubTab] = useState<'reports' | 'intelligence'>('reports');
  const [catalog, setCatalog] = useState<ReportDef[]>([]);
  const [selectedKey, setSelectedKey] = useState('city_allocation');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  const [activeReport, setActiveReport] = useState<{
    report: ReportDef;
    columns: ReportColumn[];
    rows: Array<Record<string, unknown> & { agreementIds?: string[] }>;
  } | null>(null);

  const [insights, setInsights] = useState<InsightItem[]>([]);
  const [expandedInsight, setExpandedInsight] = useState<string | null>(null);
  const [expandedAggs, setExpandedAggs] = useState<string[] | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ reports: ReportDef[] }>('/api/v1/reports/catalog')
      .then((res) => setCatalog(res.reports))
      .catch(() => {});
  }, []);

  const loadReport = async (key = selectedKey) => {
    setLoading(true);
    setError(null);
    setExpandedAggs(null);
    try {
      const p = new URLSearchParams();
      if (selectedClientId) p.set('clientId', String(selectedClientId));
      if (startDate) p.set('startDate', startDate);
      if (endDate) p.set('endDate', endDate);
      const data = await apiFetch<{
        report: ReportDef;
        columns: ReportColumn[];
        rows: Array<Record<string, unknown> & { agreementIds?: string[] }>;
      }>(`/api/v1/reports/${key}?${p.toString()}`);
      setActiveReport(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to execute report.');
    } finally {
      setLoading(false);
    }
  };

  const loadIntelligence = async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = selectedClientId ? `?clientId=${selectedClientId}` : '';
      const data = await apiFetch<{ insights: InsightItem[] }>(`/api/v1/reports/intelligence${qs}`);
      setInsights(data.insights);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to compute portfolio intelligence.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (subTab === 'reports') loadReport(selectedKey);
    else loadIntelligence();
  }, [subTab, selectedKey, selectedClientId, startDate, endDate]);

  const exportCsvUrl = () => {
    const p = new URLSearchParams();
    if (selectedClientId) p.set('clientId', String(selectedClientId));
    if (startDate) p.set('startDate', startDate);
    if (endDate) p.set('endDate', endDate);
    return `/api/v1/reports/${selectedKey}/export.csv?${p.toString()}`;
  };

  const renderCell = (col: ReportColumn, val: unknown) => {
    if (col.type === 'money') return formatPaise(Number(val || 0));
    if (col.type === 'number') return formatNumber(Number(val || 0));
    if (col.type === 'date') {
      const s = String(val || '');
      if (!s || s === 'OPEN' || s === '—') return s || '—';
      return formatIstDateTime(s);
    }
    return String(val ?? '—');
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg w-fit">
          <button
            onClick={() => setSubTab('reports')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
              subTab === 'reports' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5" />
            <span>22 Collection Reports</span>
          </button>
          <button
            onClick={() => setSubTab('intelligence')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
              subTab === 'intelligence'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Portfolio Intelligence &amp; Analytics</span>
          </button>
        </div>

        <button
          onClick={() => (subTab === 'reports' ? loadReport(selectedKey) : loadIntelligence())}
          className="text-xs text-slate-600 hover:text-slate-900 flex items-center gap-1 cursor-pointer self-start sm:self-auto"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Recompute</span>
        </button>
      </div>

      {error && (
        <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg">{error}</div>
      )}

      {/* ==================== 22 COLLECTION REPORTS ==================== */}
      {subTab === 'reports' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg p-3 space-y-2 max-h-[680px] overflow-y-auto">
            <div className="px-2 py-1 text-xs font-semibold text-slate-500 uppercase tracking-wide">
              Collection Report Catalog (22)
            </div>
            {catalog.map((item) => {
              const active = item.key === selectedKey;
              return (
                <button
                  key={item.key}
                  onClick={() => setSelectedKey(item.key)}
                  className={`w-full text-left px-3 py-2 rounded-md text-xs transition-colors cursor-pointer ${
                    active
                      ? 'bg-blue-700 text-white font-semibold'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <div>{item.title}</div>
                  <div className={`text-[11px] mt-0.5 ${active ? 'text-blue-100' : 'text-slate-500'}`}>
                    {item.category}
                  </div>
                </button>
              );
            })}
          </div>

          <div className="lg:col-span-8 space-y-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    {activeReport?.report.title || 'Loading Report...'}
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">{activeReport?.report.description}</p>
                </div>
                <button
                  onClick={() => downloadWithAuth(exportCsvUrl(), `mahavtaar_${selectedKey}.csv`)}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-md flex items-center gap-1.5 cursor-pointer whitespace-nowrap self-start shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export CSV</span>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-100 items-end">
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 mb-1">Start Date</label>
                  <input
                    type="date"
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 mb-1">End Date</label>
                  <input
                    type="date"
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <button
                    onClick={() => {
                      setStartDate('');
                      setEndDate('');
                    }}
                    className="px-3 py-1.5 text-xs text-slate-600 border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
                  >
                    Clear Dates
                  </button>
                </div>
              </div>
            </div>

            {expandedAggs && expandedAggs.length > 0 && (
              <div className="bg-blue-50 border border-blue-200 rounded-lg p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-blue-900">
                    Supporting Agreement IDs ({expandedAggs.length} shown) — click any ID or open all in Register
                  </span>
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => onDrillToCases({ agreementIds: expandedAggs })}
                      className="px-2.5 py-1 bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium rounded cursor-pointer whitespace-nowrap shrink-0"
                    >
                      Open All Matching Cases in Register
                    </button>
                    <button
                      onClick={() => setExpandedAggs(null)}
                      className="text-blue-700 hover:underline cursor-pointer"
                    >
                      Hide
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {expandedAggs.map((aid) => (
                    <button
                      key={aid}
                      onClick={() => onDrillToCases({ search: aid })}
                      className="px-2 py-1 bg-white border border-blue-200 hover:border-blue-500 text-blue-800 font-mono text-[11px] rounded cursor-pointer"
                    >
                      {aid}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      {activeReport?.columns.map((c) => (
                        <th
                          key={c.key}
                          className={`font-medium px-3 py-2.5 whitespace-nowrap ${
                            c.type === 'money' || c.type === 'number' ? 'text-right' : 'text-left'
                          }`}
                        >
                          {c.label}
                        </th>
                      ))}
                      <th className="text-right font-medium px-3 py-2.5 whitespace-nowrap">Drill-Down</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {loading ? (
                      <tr>
                        <td
                          colSpan={(activeReport?.columns.length || 4) + 1}
                          className="px-4 py-10 text-center text-xs text-slate-500"
                        >
                          Running database aggregation...
                        </td>
                      </tr>
                    ) : !activeReport || activeReport.rows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={(activeReport?.columns.length || 4) + 1}
                          className="px-4 py-10 text-center text-xs text-slate-500"
                        >
                          No records match the selected client and date filters.
                        </td>
                      </tr>
                    ) : (
                      activeReport.rows.map((r, idx) => (
                        <tr key={idx} className="hover:bg-slate-50">
                          {activeReport.columns.map((c) => (
                            <td
                              key={c.key}
                              className={`px-3 py-2 text-xs whitespace-nowrap ${
                                c.type === 'money' || c.type === 'number'
                                  ? 'text-right font-mono tabular-nums text-slate-900'
                                  : c.type === 'date'
                                    ? 'font-mono tabular-nums text-slate-600'
                                    : 'font-medium text-slate-800'
                              }`}
                            >
                              {renderCell(c, r[c.key])}
                            </td>
                          ))}
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {r.agreementIds && r.agreementIds.length > 0 ? (
                              <div className="inline-flex items-center gap-2">
                                <button
                                  onClick={() => setExpandedAggs(r.agreementIds || [])}
                                  className="text-xs font-medium text-blue-700 hover:underline cursor-pointer"
                                >
                                  {r.agreementIds.length} ID(s)
                                </button>
                                <button
                                  onClick={() => onDrillToCases({ agreementIds: r.agreementIds })}
                                  className="text-xs font-medium text-slate-700 hover:text-blue-700 border border-slate-200 px-2 py-0.5 rounded cursor-pointer"
                                >
                                  Open
                                </button>
                              </div>
                            ) : (
                              <span className="text-xs text-slate-400">—</span>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ==================== PORTFOLIO INTELLIGENCE & ANALYTICS ==================== */}
      {subTab === 'intelligence' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-lg p-4 text-xs text-slate-600">
            All analytical insights are computed directly from SQLite portfolio &amp; payment tables. Categories explicitly separate{' '}
            <strong className="text-emerald-700">Verified Facts</strong>,{' '}
            <strong className="text-blue-700">Calculated Indicators</strong>,{' '}
            <strong className="text-slate-900">Suggested Actions</strong> (Management approval required — never auto-assigned), and{' '}
            <strong className="text-amber-700">Incomplete Data</strong>.
          </div>

          {insights.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-xs text-slate-500">
              Insufficient portfolio data under this client scope to generate verified intelligence insights.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {insights.map((ins) => {
                const isOpen = expandedInsight === ins.id;
                const catClass =
                  ins.category === 'Verified Fact'
                    ? 'text-emerald-700'
                    : ins.category === 'Calculated Indicator'
                      ? 'text-blue-700'
                      : ins.category === 'Incomplete Data'
                        ? 'text-amber-700'
                        : 'text-slate-900';

                return (
                  <div key={ins.id} className="bg-white border border-slate-200 rounded-lg p-4 space-y-2.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className={`font-bold uppercase tracking-wide ${catClass}`}>
                        {ins.category}
                      </span>
                      <span className="font-mono tabular-nums font-semibold text-slate-700">
                        {ins.metricValue}
                      </span>
                    </div>

                    <h3 className="text-sm font-semibold text-slate-900">{ins.title}</h3>
                    <p className="text-xs text-slate-600 leading-relaxed">{ins.summary}</p>

                    <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-3">
                        <button
                          onClick={() => setExpandedInsight(isOpen ? null : ins.id)}
                          className="font-medium text-blue-700 hover:underline cursor-pointer"
                        >
                          {isOpen
                            ? 'Hide IDs'
                            : `View Supporting IDs (${ins.agreementIds.length})`}
                        </button>
                        {ins.agreementIds.length > 0 && (
                          <button
                            onClick={() => onDrillToCases({ agreementIds: ins.agreementIds })}
                            className="font-medium text-slate-800 hover:text-blue-700 border border-slate-200 px-2 py-0.5 rounded cursor-pointer whitespace-nowrap"
                          >
                            Open Matching Cases in Register
                          </button>
                        )}
                      </div>

                      {ins.actionTarget && (
                        <button
                          onClick={() => onNavigate(ins.actionTarget as NavSection)}
                          className="font-medium text-slate-800 hover:text-blue-700 flex items-center gap-1 cursor-pointer"
                        >
                          <span>Open Module</span>
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    {isOpen && (
                      <div className="pt-2 flex flex-wrap gap-1.5">
                        {ins.agreementIds.map((aid) => (
                          <button
                            key={aid}
                            onClick={() => onDrillToCases({ search: aid })}
                            className="px-2 py-1 bg-slate-50 border border-slate-200 hover:border-blue-400 font-mono text-[11px] text-blue-800 rounded cursor-pointer"
                          >
                            {aid}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
