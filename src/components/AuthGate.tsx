import React, { useState } from 'react';
import { ShieldCheck, Lock, Building2, ArrowRight, AlertCircle } from 'lucide-react';
import { apiFetch, setAuthToken } from '../lib/api';
import type { AuthUser, ClientRecord } from '../types';

interface AuthGateProps {
  needsFirstAdminSetup: boolean;
  organizationName: string | null;
  onAuthenticated: (payload: { user: AuthUser; clients: ClientRecord[] }) => void;
}

export const AuthGate: React.FC<AuthGateProps> = ({
  needsFirstAdminSetup,
  organizationName,
  onAuthenticated,
}) => {
  const [setupMode] = useState(needsFirstAdminSetup);
  const [orgName, setOrgName] = useState('Mahavtaar Enterprises');
  const [orgCode, setOrgCode] = useState('MAHAVTAAR');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [mobile, setMobile] = useState('');
  const [city, setCity] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleBootstrap = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch<{
        token: string;
        user: AuthUser;
        clients: ClientRecord[];
      }>('/api/v1/auth/bootstrap-admin', {
        method: 'POST',
        body: JSON.stringify({
          organizationName: orgName,
          organizationCode: orgCode,
          name,
          email,
          mobileNumber: mobile,
          city,
          password,
        }),
      });
      setAuthToken(res.token);
      onAuthenticated({ user: res.user, clients: res.clients });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create initial administrator.');
    } finally {
      setLoading(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await apiFetch<{
        token: string;
        user: AuthUser;
        clients: ClientRecord[];
      }>('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      setAuthToken(res.token);
      onAuthenticated({ user: res.user, clients: res.clients });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
      {/* Left institutional ledger panel */}
      <div className="lg:w-[440px] bg-slate-900 text-slate-100 p-8 lg:p-12 flex flex-col justify-between shrink-0">
        <div>
          <div className="flex items-center gap-2.5 text-slate-100 font-semibold text-lg tracking-tight">
            <Building2 className="w-5 h-5 text-blue-400 shrink-0" />
            <span>Mahavtaar Intelligent Case Manager</span>
          </div>
          <p className="mt-4 text-sm text-slate-400 leading-relaxed">
            Centralized EMI collection case portfolio, immutable half-open ownership ledger,
            and deterministic 12-algorithm distribution engine.
          </p>

          <div className="mt-10 space-y-5 border-t border-slate-800 pt-8 text-sm">
            <div>
              <div className="font-medium text-slate-200">Canonical Agreement Ledger</div>
              <div className="text-slate-400 mt-0.5 text-xs leading-relaxed">
                Unique Agreement IDs per client prevent POS double-counting and preserve attribute history.
              </div>
            </div>
            <div>
              <div className="font-medium text-slate-200">Atomic Allocation Engine</div>
              <div className="text-slate-400 mt-0.5 text-xs leading-relaxed">
                Preview exact workload &amp; POS deltas across 12 algorithms before committing inside locked transactions.
              </div>
            </div>
            <div>
              <div className="font-medium text-slate-200">Strict Role Separation</div>
              <div className="text-slate-400 mt-0.5 text-xs leading-relaxed">
                Management / Admin and Employee scopes enforced server-side on every endpoint.
              </div>
            </div>
          </div>
        </div>

        <div className="mt-10 pt-6 border-t border-slate-800 text-xs text-slate-400">
          Mahavtaar Enterprises · UTC Ledger / IST Display
        </div>
      </div>

      {/* Right auth/setup form */}
      <div className="flex-1 flex items-center justify-center p-6 sm:p-12">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 sm:p-8">
          {setupMode ? (
            <>
              <div className="flex items-center gap-2 text-blue-700 text-xs font-semibold tracking-wide uppercase">
                <ShieldCheck className="w-4 h-4" />
                <span>First-Run Setup</span>
              </div>
              <h1 className="mt-2 text-2xl font-bold text-slate-900 tracking-tight">
                Claim First Administrator
              </h1>
              <p className="mt-1.5 text-sm text-slate-600">
                No production accounts exist yet. Create your organization and primary Management account to unlock the workspace.
              </p>

              {error && (
                <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <form onSubmit={handleBootstrap} className="mt-6 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Organization Name
                    </label>
                    <input
                      type="text"
                      required
                      value={orgName}
                      onChange={(e) => setOrgName(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Org Code
                    </label>
                    <input
                      type="text"
                      required
                      value={orgCode}
                      onChange={(e) => setOrgCode(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Administrator Full Name
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Aman Sharma"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Administrator Email
                  </label>
                  <input
                    type="email"
                    required
                    placeholder="admin@mahavtaar.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Mobile Number
                    </label>
                    <input
                      type="text"
                      placeholder="Optional"
                      value={mobile}
                      onChange={(e) => setMobile(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Base City
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. Indore"
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Password (min 8 chars)
                    </label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Confirm Password
                    </label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full mt-2 py-2.5 px-4 bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-sm font-medium rounded-lg flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <span>{loading ? 'Provisioning Workspace...' : 'Create Administrator & Enter'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>
            </>
          ) : (
            <>
              <div className="flex items-center gap-2 text-slate-600 text-xs font-medium">
                <Lock className="w-4 h-4 text-blue-700" />
                <span>{organizationName || 'Mahavtaar Enterprises'}</span>
              </div>
              <h1 className="mt-2 text-2xl font-bold text-slate-900 tracking-tight">
                Sign in to Workspace
              </h1>
              <p className="mt-1.5 text-sm text-slate-600">
                Enter your assigned Management or Employee credentials.
              </p>

              {error && (
                <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <form onSubmit={handleLogin} className="mt-6 space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Email Address
                  </label>
                  <input
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Password
                  </label>
                  <input
                    type="password"
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-2.5 px-4 bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-sm font-medium rounded-lg flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <span>{loading ? 'Verifying...' : 'Sign In'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
