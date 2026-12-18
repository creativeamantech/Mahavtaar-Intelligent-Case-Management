import { useEffect, useState } from 'react';
import { apiFetch, setAuthToken } from './lib/api';
import type { AuthUser, ClientRecord } from './types';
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

export default function App() {
  const [bootStatus, setBootStatus] = useState<{
    loading: boolean;
    needsFirstAdminSetup: boolean;
    organizationName: string | null;
  }>({ loading: true, needsFirstAdminSetup: false, organizationName: null });

  const [user, setUser] = useState<AuthUser | null>(null);
  const [clients, setClients] = useState<ClientRecord[]>([]);
  const [selectedClientId, setSelectedClientId] = useState<number | null>(null);
  const [activeNav, setActiveNav] = useState<NavSection>('overview');

  const [caseInitialFilter, setCaseInitialFilter] = useState<
    | {
        assignedState?: string;
        bucket?: string;
        city?: string;
        ownerId?: string;
        paidState?: string;
        search?: string;
      }
    | undefined
  >(undefined);
  const [preselectedCaseIds, setPreselectedCaseIds] = useState<number[]>([]);
  const [preselectedClientId, setPreselectedClientId] = useState<number | null>(null);
  const [releasePreselectedIds, setReleasePreselectedIds] = useState<number[]>([]);
  const [transferPreselectedIds, setTransferPreselectedIds] = useState<number[]>([]);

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
    setActiveNav('overview');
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
          setActiveNav('overview');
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
      onLogout={handleLogout}
    >
      {activeNav === 'overview' && (
        <OverviewView
          user={user}
          selectedClientId={selectedClientId}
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

      {activeNav === 'settings' && <SettingsView user={user} clients={clients} />}
    </LayoutShell>
  );
}
