import React, { useState, useEffect, useCallback } from 'react';
import {
  FlaskConical,
  ShieldCheck,
  LayoutGrid,
  Brain,
  Activity,
  Wifi,
  WifiOff,
  Menu,
  X,
} from 'lucide-react';
import ExperimentSandbox from './views/ExperimentSandbox.jsx';
import ApprovalConsole from './views/ApprovalConsole.jsx';
import OverviewMatrix from './views/OverviewMatrix.jsx';
import SkillAuditView from './views/SkillAuditView.jsx';
import { fetchHealth } from './api.js';

const NAV_ITEMS = [
  { id: 'experiment', label: 'Experiment sandbox', icon: FlaskConical },
  { id: 'approvals', label: 'Approval console', icon: ShieldCheck },
  { id: 'matrix', label: 'Flag matrix & drift', icon: LayoutGrid },
  { id: 'audit', label: 'Skill & token audit', icon: Brain },
];

export default function App() {
  const [activeView, setActiveView] = useState('experiment');
  const [approvalPrefill, setApprovalPrefill] = useState(null);
  const [health, setHealth] = useState(null);
  const [connected, setConnected] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    let mounted = true;
    async function check() {
      try {
        const data = await fetchHealth();
        if (mounted) {
          setHealth(data);
          setConnected(true);
        }
      } catch {
        if (mounted) setConnected(false);
      }
    }
    check();
    const interval = setInterval(check, 15000);
    return () => {
      mounted = false;
      clearInterval(interval);
    };
  }, []);

  const clearPrefill = useCallback(() => {
    setApprovalPrefill(null);
  }, []);

  const navigateTo = useCallback((viewId, payload = null) => {
    setActiveView(viewId);
    setApprovalPrefill(
      payload
        ? {
            ...payload,
            requestId:
              payload.requestId ||
              `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          }
        : null
    );
    setMobileMenuOpen(false);
  }, []);

  useEffect(() => {
    function handleNavigateEvent(e) {
      if (typeof e.detail === 'string') {
        navigateTo(e.detail);
      } else if (e.detail?.view) {
        navigateTo(e.detail.view, e.detail.payload || null);
      }
    }
    window.addEventListener('flagpilot:navigate', handleNavigateEvent);
    return () => window.removeEventListener('flagpilot:navigate', handleNavigateEvent);
  }, [navigateTo]);

  const activeNav = NAV_ITEMS.find((n) => n.id === activeView);

  const flagsmithStatusLabel = !connected
    ? 'offline'
    : health?.status === 'ok' && health?.configured
    ? 'self-hosted ok'
    : health?.configured === false
    ? 'unconfigured'
    : health?.status || 'checking';

  const flagsmithStatusColor =
    connected && health?.status === 'ok' && health?.configured
      ? 'text-[#16A34A]'
      : connected && (health?.status === 'unreachable' || health?.configured === false)
      ? 'text-[#D97706]'
      : 'text-[#94A3B8]';

  const renderView = () => {
    switch (activeView) {
      case 'experiment':
        return (
          <ExperimentSandbox
            health={health}
            connected={connected}
            onProposeGraduation={(metrics) =>
              navigateTo('approvals', {
                workflow: 'graduate_experiment',
                metrics,
              })
            }
          />
        );
      case 'approvals':
        return (
          <ApprovalConsole
            prefill={approvalPrefill}
            onClearPrefill={clearPrefill}
          />
        );
      case 'matrix':
        return <OverviewMatrix health={health} connected={connected} />;
      case 'audit':
        return <SkillAuditView connected={connected} />;
      default:
        return null;
    }
  };

  return (
    <div className="flex min-h-screen md:h-screen bg-[#020617] text-[#F8FAFC]">
      {/* Mobile drawer backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-30 bg-[#020617]/80 md:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Left sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex flex-col w-60 shrink-0 border-r border-[rgba(148,163,184,0.14)] bg-[#0E1223] transition-transform duration-150 md:static md:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex items-center justify-between px-4 h-14 border-b border-[rgba(148,163,184,0.14)]">
          <div className="flex items-center gap-2.5">
            <Activity size={18} strokeWidth={1.5} className="text-[#16A34A]" />
            <span className="font-semibold text-sm tracking-tight text-[#F8FAFC]">
              FlagPilot Studio
            </span>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            aria-label="Close navigation"
            className="p-1.5 rounded text-[#94A3B8] hover:text-[#F8FAFC] md:hidden"
          >
            <X size={16} strokeWidth={1.5} />
          </button>
        </div>

        <nav className="flex-1 p-2 space-y-1" aria-label="Primary workspace navigation">
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
            const active = activeView === id;
            return (
              <button
                key={id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => navigateTo(id)}
                className={`flex items-center gap-2.5 w-full h-9 px-3 rounded-md text-left text-sm transition-colors ${
                  active
                    ? 'status-rail status-rail--active bg-[#1A1E2F] text-[#F8FAFC] font-medium'
                    : 'text-[#94A3B8] hover:text-[#CBD5E1] hover:bg-[#1A1E2F]/50'
                }`}
              >
                <Icon
                  size={16}
                  strokeWidth={1.5}
                  className={active ? 'text-[#16A34A] shrink-0' : 'text-[#94A3B8] shrink-0'}
                />
                <span className="truncate">{label}</span>
              </button>
            );
          })}
        </nav>

        <div className="px-4 py-3 border-t border-[rgba(148,163,184,0.14)] text-xs text-[#94A3B8] space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span>Flagsmith</span>
            <span className={`font-mono tabular-nums ${flagsmithStatusColor}`}>
              {flagsmithStatusLabel}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span>Flagsmith CLI</span>
            <span className={`font-mono tabular-nums ${health?.cliAvailable ? 'text-[#16A34A]' : 'text-[#94A3B8]'}`}>
              {health?.cliAvailable ? 'ready' : 'api-mode'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span>Release</span>
            <span className="font-mono tabular-nums">v1.0.0</span>
          </div>
        </div>
      </aside>

      {/* Main area */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Top status bar */}
        <header className="flex items-center justify-between gap-3 px-4 md:px-6 h-14 shrink-0 border-b border-[rgba(148,163,184,0.14)] bg-[#0E1223]">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation"
              aria-expanded={mobileMenuOpen}
              className="p-2 -ml-2 rounded-md text-[#94A3B8] hover:text-[#F8FAFC] md:hidden"
            >
              <Menu size={18} strokeWidth={1.5} />
            </button>
            <h1 className="text-sm font-medium text-[#F8FAFC] truncate">
              {activeNav?.label}
            </h1>
          </div>

          <div className="flex items-center gap-3 text-xs shrink-0">
            {health?.flagsmithUrl && (
              <span className="hidden sm:inline text-[#94A3B8] font-mono tabular-nums">
                {health.flagsmithUrl}
              </span>
            )}
            <span
              className={`inline-flex items-center gap-1.5 font-medium ${
                connected ? 'text-[#16A34A]' : 'text-[#D97706]'
              }`}
            >
              {connected ? (
                <Wifi size={14} strokeWidth={1.5} />
              ) : (
                <WifiOff size={14} strokeWidth={1.5} />
              )}
              <span>{connected ? 'Studio API connected' : 'Local preview'}</span>
            </span>
          </div>
        </header>

        {/* Main view content */}
        <main className="flex-1 overflow-y-auto p-4 md:p-6">
          {renderView()}
        </main>
      </div>
    </div>
  );
}
