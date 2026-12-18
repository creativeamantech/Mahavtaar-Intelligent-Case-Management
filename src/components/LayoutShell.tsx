import React, { useState } from 'react';
import {
  LayoutDashboard,
  Briefcase,
  GitBranch,
  Shuffle,
  IndianRupee,
  ArrowLeftRight,
  RotateCcw,
  BarChart3,
  Upload,
  Users,
  History,
  Settings,
  LogOut,
  Menu,
  X,
  Building2,
  Search,
} from 'lucide-react';
import type { AuthUser, ClientRecord } from '../types';

export type NavSection =
  | 'overview'
  | 'cases'
  | 'allocation'
  | 'releases'
  | 'payments'
  | 'transfers'
  | 'rollback'
  | 'reports'
  | 'imports'
  | 'clients-employees'
  | 'audit'
  | 'settings';

interface LayoutShellProps {
  user: AuthUser;
  clients: ClientRecord[];
  selectedClientId: number | null;
  onSelectClient: (clientId: number | null) => void;
  activeNav: NavSection;
  onNavigate: (nav: NavSection) => void;
  onGlobalSearch: (query: string) => void;
  onLogout: () => void;
  children: React.ReactNode;
}

export const LayoutShell: React.FC<LayoutShellProps> = ({
  user,
  clients,
  selectedClientId,
  onSelectClient,
  activeNav,
  onNavigate,
  onGlobalSearch,
  onLogout,
  children,
}) => {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [globalQuery, setGlobalQuery] = useState('');

  const isMgmt = user.role_code === 'MANAGEMENT';

  const navItems: Array<{ id: NavSection; label: string; icon: React.ReactNode }> = isMgmt
    ? [
        { id: 'overview', label: 'Dashboard', icon: <LayoutDashboard className="w-4 h-4" /> },
        { id: 'cases', label: 'Cases', icon: <Briefcase className="w-4 h-4" /> },
        { id: 'allocation', label: 'Allocation', icon: <GitBranch className="w-4 h-4" /> },
        { id: 'releases', label: 'Release & Shuffle', icon: <Shuffle className="w-4 h-4" /> },
        { id: 'payments', label: 'Payments', icon: <IndianRupee className="w-4 h-4" /> },
        { id: 'transfers', label: 'Transfers', icon: <ArrowLeftRight className="w-4 h-4" /> },
        { id: 'rollback', label: 'Rollback', icon: <RotateCcw className="w-4 h-4" /> },
        { id: 'reports', label: 'Reports & AI', icon: <BarChart3 className="w-4 h-4" /> },
        { id: 'clients-employees', label: 'Clients & Team', icon: <Users className="w-4 h-4" /> },
        { id: 'imports', label: 'Imports', icon: <Upload className="w-4 h-4" /> },
        { id: 'audit', label: 'Audit History', icon: <History className="w-4 h-4" /> },
        { id: 'settings', label: 'Settings', icon: <Settings className="w-4 h-4" /> },
      ]
    : [
        { id: 'overview', label: 'Home', icon: <LayoutDashboard className="w-4 h-4" /> },
        { id: 'cases', label: 'My Cases', icon: <Briefcase className="w-4 h-4" /> },
        { id: 'transfers', label: 'Transfers', icon: <ArrowLeftRight className="w-4 h-4" /> },
        { id: 'releases', label: 'Release Requests', icon: <Shuffle className="w-4 h-4" /> },
        { id: 'payments', label: 'Collection', icon: <IndianRupee className="w-4 h-4" /> },
        { id: 'rollback', label: 'Rollback Cases', icon: <RotateCcw className="w-4 h-4" /> },
        { id: 'settings', label: 'Profile', icon: <Settings className="w-4 h-4" /> },
      ];

  const navTitles: Record<NavSection, string> = {
    overview: isMgmt ? 'Management Portfolio Dashboard' : 'Executive Home',
    cases: isMgmt ? 'Master Case Register' : 'My Assigned Cases',
    allocation: 'Smart Distribution & Bulk Assignment',
    releases: isMgmt ? 'Case Release & Ready-to-Assign Pool' : 'My Release Requests',
    payments: isMgmt ? 'Payments, Attribution & Settlements' : 'My Collection (DAC / ECS / Special)',
    transfers: 'Case Transfers & Reassignment',
    rollback: 'Rollback Exception Register',
    reports: 'Collection Reports & Portfolio Intelligence',
    imports: 'Master Allocation Import',
    'clients-employees': 'Multi-Client & Executive Management',
    audit: 'Immutable Audit History',
    settings: isMgmt ? 'System Settings & Deployment' : 'Executive Profile',
  };

  const SidebarContent = () => (
    <div className="flex flex-col h-full bg-slate-900 text-slate-200 w-64">
      <div className="h-14 px-5 flex items-center gap-2.5 border-b border-slate-800 shrink-0">
        <Building2 className="w-5 h-5 text-blue-400 shrink-0" />
        <span className="font-semibold text-sm text-white tracking-tight truncate">
          Mahavtaar Case Mgr
        </span>
      </div>

      <div className="px-4 py-3 border-b border-slate-800/80 text-xs text-slate-400">
        <div className="truncate font-medium text-slate-200">{user.organization_name}</div>
        <div className="mt-0.5 flex items-center gap-1.5">
          <span>{isMgmt ? 'Management' : 'Employee'}</span>
          {user.is_demo && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-amber-400 font-medium">Demo Environment</span>
            </>
          )}
        </div>
      </div>

      <nav className="flex-1 px-3 py-3 space-y-0.5 overflow-y-auto">
        {navItems.map((item) => {
          const active = activeNav === item.id;
          const sectionHeader = isMgmt
            ? item.id === 'overview'
              ? 'Portfolio'
              : item.id === 'allocation'
                ? 'Operations'
                : item.id === 'payments'
                  ? 'Finance & Audit'
                  : item.id === 'clients-employees'
                    ? 'Administration'
                    : null
            : null;
          return (
            <React.Fragment key={item.id}>
              {sectionHeader && (
                <div className="px-3 pt-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  {sectionHeader}
                </div>
              )}
              <button
                onClick={() => {
                  onNavigate(item.id);
                  setMobileOpen(false);
                }}
                className={`w-full flex items-center gap-3 px-3 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-blue-700 text-white'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            </React.Fragment>
          );
        })}
      </nav>

      <div className="p-3 border-t border-slate-800">
        <div className="px-3 py-2 text-xs text-slate-400">
          <div className="font-medium text-slate-200 truncate">{user.name}</div>
          <div className="truncate">{user.email}</div>
        </div>
        <button
          onClick={onLogout}
          className="mt-1 w-full flex items-center gap-2.5 px-3 py-2 text-sm text-slate-300 hover:text-white hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
        >
          <LogOut className="w-4 h-4" />
          <span>Sign Out</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50 flex">
      <aside className="hidden lg:block shrink-0 border-r border-slate-800">
        <div className="sticky top-0 h-screen">
          <SidebarContent />
        </div>
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-900/60" onClick={() => setMobileOpen(false)} />
          <div className="relative z-10 flex">
            <SidebarContent />
            <button
              aria-label="Close navigation"
              onClick={() => setMobileOpen(false)}
              className="ml-2 mt-3 p-2 h-10 w-10 rounded-lg bg-slate-900 text-white flex items-center justify-center"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
      )}

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 h-14 bg-white border-b border-slate-200 px-4 lg:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              aria-label="Open navigation"
              onClick={() => setMobileOpen(true)}
              className="lg:hidden p-2 -ml-2 rounded-lg text-slate-700 hover:bg-slate-100"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-sm font-semibold text-slate-900 truncate">
              {navTitles[activeNav]}
            </div>
            {user.is_demo && (
              <span className="hidden sm:inline text-xs font-medium text-amber-700 whitespace-nowrap">
                · Demo Environment
              </span>
            )}
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                onGlobalSearch(globalQuery.trim());
              }}
              className="hidden sm:flex items-center relative"
            >
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none" />
              <input
                type="search"
                value={globalQuery}
                onChange={(e) => setGlobalQuery(e.target.value)}
                placeholder="Search agreement, customer, city..."
                aria-label="Global case search"
                className="pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg text-slate-800 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600 w-48 lg:w-64"
              />
            </form>

            <label htmlFor="global-client-select" className="hidden md:inline text-xs text-slate-500">
              Client Scope
            </label>
            <select
              id="global-client-select"
              value={selectedClientId ?? ''}
              onChange={(e) => onSelectClient(e.target.value ? Number(e.target.value) : null)}
              className="px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600 max-w-[210px]"
            >
              <option value="">All Authorized Clients ({clients.length})</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-6 max-w-[1440px] w-full mx-auto">{children}</main>
      </div>
    </div>
  );
};
