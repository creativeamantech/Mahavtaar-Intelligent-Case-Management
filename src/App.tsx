import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, setAuthToken } from './lib/api';
import type { AuthUser, CaseFilterState, ClientRecord, MgmtFilters } from './types';
import { AuthGate } from './components/AuthGate';
import { LayoutShell, type NavSection } from './components/LayoutShell';
import { OverviewView } from './components/OverviewView';
import { CasesRegisterView } from './components/CasesRegisterView';
import { MasterImportView } from './components/MasterImportView';
import { AllocationEngineView } from './components/AllocationEngineView';
import { ReleaseAndPoolView } from './components/ReleaseAndPoolView';
import { TransfersView } from './components/TransfersView';
import { PaymentsView } from './components/PaymentsView';
import { RollbackView } from './components/RollbackView';
import { ReportsAndIntelligenceView } from './components/ReportsAndIntelligenceView';
import { ClientsAndTeamView } from './components/ClientsAndTeamView';
import { AuditHistoryView, SettingsView } from './components/AuditAndSettingsView';

const VALID_NAVS = new Set<NavSection>([
  'overview',
  'cases',
  'allocation',
  'releases',
  'payments',
  'transfers',
  'rollback',
  'reports',
  'imports',
  'clients-employees',
  'audit',
  'settings',
]);

const EMPTY_MGMT_FILTERS: MgmtFilters = {
  assignedState: '',
  bucket: '',
  city: '',
  executiveId: '',
  paidState: '',
};

function parseHashState(): {
  nav: NavSection;
  clientId: number | null;
  mgmtFilters: MgmtFilters;
  caseSearch?: string;
} {
  const raw = window.location.hash.replace(/^#/, '');
  if (!raw) {
    return { nav: 'overview', clientId: null, mgmtFilters: { ...EMPTY_MGMT_FILTERS } };
  }
  const params = new URLSearchParams(raw);
  const rawNav = params.get('nav') as NavSection | null;
  const nav = rawNav && VALID_NAVS.has(rawNav) ? rawNav : 'overview';
  const rawClient = params.get('client');
  const parsedClient = rawClient && /^\d+$/.test(rawClient) ? Number(rawClient) : null;
  const mgmtFilters: MgmtFilters = {
    assignedState: params.get('assigned') || '',
    bucket: params.get('bucket') || '',
    city: params.get('city') || '',
    executiveId: params.get('exec') || '',
    paidState: params.get('paid') || '',
  };
  const caseSearch = params.get('q') || undefined;
  return { nav, clientId: parsedClient, mgmtFilters, caseSearch };
}

export default function App() {
  const initialHash = parseHashState();
  const [bootStatus, setBootStatus] = useState<{
    loading: boolean;
    needsFirstAdminSetup: boolean;
    organizationName: string | null;
  }>({ loading: true, needsFirstAdminSetup: false, organizationName: null });

  const [user, setUser] = useState<AuthUser | null>(null);
  const [clients, setClients] = useState<ClientRecord[]>([]);
  const [selectedClientId, setSelectedClientId] = useState<number | null>(initialHash.clientId);
  const [activeNav, setActiveNav] = useState<NavSection>(initialHash.nav);
  const [mgmtFilters, setMgmtFilters] = useState<MgmtFilters>(initialHash.mgmtFilters);

  const [caseInitialFilter, setCaseInitialFilter] = useState<CaseFilterState | undefined>(
    initialHash.caseSearch ? { search: initialHash.caseSearch } : undefined
  );
  const [preselectedCaseIds, setPreselectedCaseIds] = useState<number[]>([]);
  const [preselectedClientId, setPreselectedClientId] = useState<number | null>(null);
  const [releasePreselectedIds, setReleasePreselectedIds] = useState<number[]>([]);
  const [transferPreselectedIds, setTransferPreselectedIds] = useState<number[]>([]);

  const suppressNextHashWriteRef = useRef(false);

  const syncHashFromState = useCallback(
    (
      nav: NavSection,
      clientId: number | null,
      filters: MgmtFilters,
      search?: string
    ) => {
      if (suppressNextHashWriteRef.current) {
        suppressNextHashWriteRef.current = false;
        return;
      }
      const p = new URLSearchParams();
      if (nav !== 'overview') p.set('nav', nav);
      if (clientId) p.set('client', String(clientId));
      if (filters.assignedState) p.set('assigned', filters.assignedState);
      if (filters.bucket) p.set('bucket', filters.bucket);
      if (filters.city) p.set('city', filters.city);
      if (filters.executiveId) p.set('exec', filters.executiveId);
      if (filters.paidState) p.set('paid', filters.paidState);
      if (nav === 'cases' && search) p.set('q', search);
      const nextHash = p.toString() ? `#${p.toString()}` : '';
      if (window.location.hash !== nextHash) {
        window.history.replaceState(null, '', nextHash || window.location.pathname + window.location.search);
      }
    },
    []
  );

  useEffect(() => {
    if (!user) return;
    syncHashFromState(activeNav, selectedClientId, mgmtFilters, caseInitialFilter?.search);
  }, [user, activeNav, selectedClientId, mgmtFilters, caseInitialFilter?.search, syncHashFromState]);

  useEffect(() => {
    const onHashChange = () => {
      const parsed = parseHashState();
      suppressNextHashWriteRef.current = true;
      setActiveNav(parsed.nav);
      setSelectedClientId(parsed.clientId);
      setMgmtFilters(parsed.mgmtFilters);
      if (parsed.caseSearch) {
        setCaseInitialFilter((prev) => ({ ...(prev || {}), search: parsed.caseSearch }));
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const checkStatus = async () => {
    try {
      const st = await apiFetch<{
        needsFirstAdminSetup: boolean;
        organizationName: string | null;
      }>('/api/v1/auth/status');
      setBootStatus({
        loading: false,
        needsFirstAdminSetup: st.needsFirstAdminSetup,
        organizationName: st.organizationName,
      });
    } catch {
      setBootStatus({ loading: false, needsFirstAdminSetup: false, organizationName: null });
    }
  };

  useEffect(() => {
    checkStatus();
  }, []);

  const refreshMe = async () => {
    const res = await apiFetch<{ user: AuthUser; clients: ClientRecord[] }>('/api/v1/auth/me');
    setUser(res.user);
    setClients(res.clients);
  };

  const handleLogout = async () => {
    try {
      await apiFetch('/api/v1/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setAuthToken(null);
    setUser(null);
    setClients([]);
    setSelectedClientId(null);
    setMgmtFilters({ ...EMPTY_MGMT_FILTERS });
    setCaseInitialFilter(undefined);
    setActiveNav('overview');
    if (window.location.hash) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    checkStatus();
  };

  if (bootStatus.loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-600">
        Initializing Mahavtaar Intelligent Case Manager...
      </div>
    );
  }

  if (!user) {
    return (
      <AuthGate
        needsFirstAdminSetup={bootStatus.needsFirstAdminSetup}
        organizationName={bootStatus.organizationName}
        onAuthenticated={({ user: authedUser, clients: authedClients }) => {
          setUser(authedUser);
          setClients(authedClients);
          const parsed = parseHashState();
          setActiveNav(parsed.nav);
          if (parsed.clientId && authedClients.some((c) => c.id === parsed.clientId)) {
            setSelectedClientId(parsed.clientId);
          } else {
            setSelectedClientId(null);
          }
          setMgmtFilters(parsed.mgmtFilters);
        }}
      />
    );
  }

  return (
    <LayoutShell
      user={user}
      clients={clients}
      selectedClientId={selectedClientId}
      onSelectClient={(cid) => setSelectedClientId(cid)}
      activeNav={activeNav}
      onNavigate={(nav) => {
        if (nav !== 'cases') setCaseInitialFilter(undefined);
        setActiveNav(nav);
      }}
      onGlobalSearch={(query) => {
        setCaseInitialFilter(query ? { search: query } : {});
        setActiveNav('cases');
      }}
      onLogout={handleLogout}
    >
      {activeNav === 'overview' && (
        <OverviewView
          user={user}
          selectedClientId={selectedClientId}
          mgmtFilters={mgmtFilters}
          onMgmtFiltersChange={setMgmtFilters}
          onNavigate={setActiveNav}
          onDrillToCases={(filter) => {
            setCaseInitialFilter(filter);
            setActiveNav('cases');
          }}
          onRefreshOrgState={refreshMe}
        />
      )}

      {activeNav === 'cases' && (
        <CasesRegisterView
          user={user}
          selectedClientId={selectedClientId}
          initialFilter={caseInitialFilter}
          onClearInitialFilter={() => setCaseInitialFilter(undefined)}
          onSendToAllocation={(caseIds, cid) => {
            setPreselectedCaseIds(caseIds);
            setPreselectedClientId(cid);
            setActiveNav('allocation');
          }}
          onSendToRelease={(caseIds) => {
            setReleasePreselectedIds(caseIds);
            setActiveNav('releases');
          }}
          onSendToTransfer={(caseIds) => {
            setTransferPreselectedIds(caseIds);
            setActiveNav('transfers');
          }}
        />
      )}

      {activeNav === 'allocation' && user.role_code === 'MANAGEMENT' && (
        <AllocationEngineView
          clients={clients}
          selectedClientId={selectedClientId}
          preselectedCaseIds={preselectedCaseIds}
          preselectedClientId={preselectedClientId}
          onClearPreselection={() => {
            setPreselectedCaseIds([]);
            setPreselectedClientId(null);
          }}
          onAllocationCommitted={() => {}}
        />
      )}

      {activeNav === 'releases' && (
        <ReleaseAndPoolView
          user={user}
          clients={clients}
          selectedClientId={selectedClientId}
          preselectedCaseIds={releasePreselectedIds}
          onClearPreselection={() => setReleasePreselectedIds([])}
          onSendToAllocation={(caseIds, cid) => {
            setPreselectedCaseIds(caseIds);
            setPreselectedClientId(cid);
            setActiveNav('allocation');
          }}
        />
      )}

      {activeNav === 'transfers' && (
        <TransfersView
          user={user}
          selectedClientId={selectedClientId}
          preselectedCaseIds={transferPreselectedIds}
          onClearPreselection={() => setTransferPreselectedIds([])}
        />
      )}

      {activeNav === 'payments' && (
        <PaymentsView user={user} clients={clients} selectedClientId={selectedClientId} />
      )}

      {activeNav === 'rollback' && (
        <RollbackView user={user} selectedClientId={selectedClientId} />
      )}

      {activeNav === 'reports' && user.role_code === 'MANAGEMENT' && (
        <ReportsAndIntelligenceView
          selectedClientId={selectedClientId}
          onNavigate={setActiveNav}
          onDrillToCases={(filter) => {
            setCaseInitialFilter(filter);
            setActiveNav('cases');
          }}
        />
      )}

      {activeNav === 'imports' && user.role_code === 'MANAGEMENT' && (
        <MasterImportView
          clients={clients}
          selectedClientId={selectedClientId}
          onImportComplete={() => {}}
        />
      )}

      {activeNav === 'clients-employees' && user.role_code === 'MANAGEMENT' && (
        <ClientsAndTeamView onRefreshClients={refreshMe} />
      )}

      {activeNav === 'audit' && user.role_code === 'MANAGEMENT' && <AuditHistoryView />}

      {activeNav === 'settings' && <SettingsView user={user} clients={clients} onRefreshOrgState={refreshMe} />}
    </LayoutShell>
  );
}
