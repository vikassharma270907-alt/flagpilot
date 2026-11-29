import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  LayoutGrid,
  RefreshCw,
  Search,
  CheckCircle,
  AlertCircle,
  XCircle,
  FileCode,
  User,
} from 'lucide-react';
import {
  fetchFlagsMatrix,
  runDriftScan,
  runEvaluateSimulate,
  normalizeFlagsMatrix,
  normalizeDriftResults,
} from '../api.js';

const STATUS_CONFIG = {
  healthy: { icon: CheckCircle, color: 'text-[#16A34A]', bg: 'bg-[#16A34A]/10' },
  orphan_in_code: { icon: AlertCircle, color: 'text-[#D97706]', bg: 'bg-[#D97706]/10' },
  stale_in_flagsmith: { icon: AlertCircle, color: 'text-[#D97706]', bg: 'bg-[#D97706]/10' },
  env_drift: { icon: XCircle, color: 'text-[#F87171]', bg: 'bg-[#DC2626]/10' },
  missing_fallback: { icon: XCircle, color: 'text-[#F87171]', bg: 'bg-[#DC2626]/10' },
};

export default function OverviewMatrix({ health, connected }) {
  const [matrix, setMatrix] = useState(null);
  const [matrixSource, setMatrixSource] = useState('live');
  const [matrixNotice, setMatrixNotice] = useState(null);
  const [driftData, setDriftData] = useState(null);
  const [driftSource, setDriftSource] = useState('live');
  const [driftError, setDriftError] = useState(null);
  const [scanTarget, setScanTarget] = useState('src/');
  const [simResult, setSimResult] = useState(null);
  const [simSource, setSimSource] = useState('live');
  const [simIdentifier, setSimIdentifier] = useState('dev-user-42');
  const [simTraits, setSimTraits] = useState('plan=pro,beta=true');
  const [simEnv, setSimEnv] = useState('dev');
  const [loading, setLoading] = useState({ matrix: false, drift: false, sim: false });
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadMatrix = useCallback(async () => {
    setLoading((l) => ({ ...l, matrix: true }));
    setMatrixNotice(null);
    try {
      const data = await fetchFlagsMatrix();
      if (!mountedRef.current) return;
      if (data.rows.length > 0) {
        setMatrix(data);
        setMatrixSource('live');
        setMatrixNotice(data.error || null);
        return;
      }
      if (data.error) {
        setMatrixNotice(data.error);
      }
    } catch (err) {
      if (mountedRef.current) {
        setMatrixNotice(
          `Showing offline preview data — backend API unavailable (${err.message || 'connection error'})`
        );
      }
    } finally {
      if (mountedRef.current) {
        setLoading((l) => ({ ...l, matrix: false }));
      }
    }

    if (!mountedRef.current) return;
    setMatrixSource('preview');
    if (!matrixNotice) {
      setMatrixNotice('Showing offline preview data — backend API unavailable');
    }
    setMatrix(
      normalizeFlagsMatrix({
        dev: [
          { name: 'onboarding_experience_mode', enabled: true, value: 'control_static_docs' },
          { name: 'ai_diff_preview', enabled: true, value: null },
          { name: 'checkout_instant_retry', enabled: true, value: null },
          { name: 'rate_limiter_v2', enabled: true, value: null },
          { name: 'stale_legacy_banner', enabled: false, value: null },
        ],
        prod: [
          { name: 'onboarding_experience_mode', enabled: true, value: 'control_static_docs' },
          { name: 'ai_diff_preview', enabled: false, value: null },
          { name: 'checkout_instant_retry', enabled: true, value: null },
          { name: 'rate_limiter_v2', enabled: false, value: null },
          { name: 'stale_legacy_banner', enabled: true, value: null },
        ],
      })
    );
  }, []);

  const loadDrift = useCallback(async () => {
    setLoading((l) => ({ ...l, drift: true }));
    setDriftError(null);
    try {
      const data = await runDriftScan({ targetDir: scanTarget.trim() || 'src/' });
      if (!mountedRef.current) return;
      setDriftData(data);
      setDriftSource('live');
    } catch (err) {
      if (!mountedRef.current) return;
      if (err.message?.includes('API 400')) {
        setDriftError(err.message);
        return;
      }
      setDriftSource('preview');
      setDriftData(
        normalizeDriftResults({
          results: [
            {
              flagName: 'onboarding_experience_mode',
              status: 'healthy',
              file: 'src/views/ExperimentSandbox.jsx',
              line: 39,
            },
            {
              flagName: 'ai_diff_preview',
              status: 'env_drift',
              file: 'src/views/ExperimentSandbox.jsx',
              line: 40,
            },
            {
              flagName: 'checkout_instant_retry',
              status: 'healthy',
              file: 'src/views/ExperimentSandbox.jsx',
              line: 42,
            },
            {
              flagName: 'rate_limiter_v2',
              status: 'env_drift',
              file: 'src/views/ExperimentSandbox.jsx',
              line: 44,
            },
            {
              flagName: 'stale_legacy_banner',
              status: 'stale_in_flagsmith',
              file: null,
              line: null,
            },
          ],
        })
      );
    } finally {
      if (mountedRef.current) {
        setLoading((l) => ({ ...l, drift: false }));
      }
    }
  }, [scanTarget]);

  const handleSimulate = useCallback(async () => {
    setLoading((l) => ({ ...l, sim: true }));
    const traitObj = {};
    simTraits.split(',').forEach((pair) => {
      const [k, v] = pair.split('=').map((s) => s.trim());
      if (k) traitObj[k] = v ?? '';
    });

    try {
      const data = await runEvaluateSimulate({
        identifier: simIdentifier.trim() || 'dev-user-42',
        traits: traitObj,
        envKey: simEnv,
      });
      if (!mountedRef.current) return;
      setSimResult(data);
      setSimSource('live');
    } catch {
      if (!mountedRef.current) return;
      setSimSource('preview');
      setSimResult({
        identifier: simIdentifier.trim() || 'dev-user-42',
        traits: traitObj,
        flags: [
          {
            name: 'onboarding_experience_mode',
            enabled: true,
            value: traitObj.plan === 'pro' ? 'variant_interactive_runner' : 'control_static_docs',
          },
          { name: 'ai_diff_preview', enabled: simEnv === 'dev', value: null },
          { name: 'checkout_instant_retry', enabled: true, value: null },
          { name: 'rate_limiter_v2', enabled: simEnv === 'dev', value: null },
        ],
      });
    } finally {
      if (mountedRef.current) {
        setLoading((l) => ({ ...l, sim: false }));
      }
    }
  }, [simIdentifier, simTraits, simEnv]);

  useEffect(() => {
    loadMatrix();
  }, [loadMatrix]);

  return (
    <div className="space-y-6 max-w-5xl">
      {/* Dev vs Prod Flag Parity Matrix */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <LayoutGrid size={16} strokeWidth={1.5} className="text-[#94A3B8]" />
            <h2 className="text-sm font-medium text-[#CBD5E1]">Dev vs Prod flag parity</h2>
            <span
              className={`text-xs font-mono px-2 py-0.5 rounded ${
                matrixSource === 'live' && connected && health?.status === 'ok'
                  ? 'bg-[#16A34A]/10 text-[#16A34A]'
                  : 'bg-[#D97706]/10 text-[#D97706]'
              }`}
            >
              {matrixSource === 'live' && connected && health?.status === 'ok'
                ? 'self-hosted live'
                : 'preview fallback'}
            </span>
          </div>
          <button
            type="button"
            onClick={loadMatrix}
            disabled={loading.matrix}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs text-[#CBD5E1] bg-[#1A1E2F] border border-[rgba(148,163,184,0.14)] hover:bg-[#1A1E2F]/80 transition-colors"
          >
            <RefreshCw size={13} strokeWidth={1.5} />
            {loading.matrix ? 'Refreshing...' : 'Refresh matrix'}
          </button>
        </div>

        {matrixNotice && (
          <div className="px-3 py-2 rounded-lg bg-[#D97706]/10 text-xs text-[#D97706]" role="status">
            {matrixNotice}
          </div>
        )}

        {matrix && (
          <div className="card overflow-x-auto">
            <table className="w-full table-fixed text-xs">
              <colgroup>
                <col className="w-[32%]" />
                <col />
                <col />
                <col className="w-12 sm:w-16" />
              </colgroup>
              <thead>
                <tr className="border-b border-[rgba(148,163,184,0.14)]">
                  <th scope="col" className="text-left px-2 sm:px-3 py-2.5 text-[#94A3B8] font-medium">Flag</th>
                  <th scope="col" className="text-left px-2 sm:px-3 py-2.5 text-[#94A3B8] font-medium wrap-anywhere">Development</th>
                  <th scope="col" className="text-left px-2 sm:px-3 py-2.5 text-[#94A3B8] font-medium wrap-anywhere">Production</th>
                  <th scope="col" className="text-center px-1 py-2.5 text-[#94A3B8] font-medium">Parity</th>
                </tr>
              </thead>
              <tbody>
                {matrix.rows.map((flag) => (
                  <tr
                    key={flag.name}
                    className="border-b border-[rgba(148,163,184,0.14)] last:border-b-0"
                  >
                    <td className="px-2 sm:px-3 py-2.5 font-mono text-[#F8FAFC] wrap-anywhere">{flag.name}</td>
                    <td className="px-2 sm:px-3 py-2.5">
                      {flag.dev ? (
                        <span
                          className={`flex items-center gap-1.5 font-mono tabular-nums ${
                            flag.dev.enabled ? 'text-[#16A34A]' : 'text-[#94A3B8]'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                              flag.dev.enabled ? 'bg-[#16A34A]' : 'bg-[#94A3B8]'
                            }`}
                            aria-hidden="true"
                          />
                          <span className="min-w-0 wrap-anywhere">{flag.dev.value ?? String(flag.dev.enabled)}</span>
                        </span>
                      ) : (
                        <span className="text-[#94A3B8]">missing</span>
                      )}
                    </td>
                    <td className="px-2 sm:px-3 py-2.5">
                      {flag.prod ? (
                        <span
                          className={`flex items-center gap-1.5 font-mono tabular-nums ${
                            flag.prod.enabled ? 'text-[#16A34A]' : 'text-[#94A3B8]'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                              flag.prod.enabled ? 'bg-[#16A34A]' : 'bg-[#94A3B8]'
                            }`}
                            aria-hidden="true"
                          />
                          <span className="min-w-0 wrap-anywhere">{flag.prod.value ?? String(flag.prod.enabled)}</span>
                        </span>
                      ) : (
                        <span className="text-[#94A3B8]">missing</span>
                      )}
                    </td>
                    <td className="px-1 py-2.5 text-center">
                      {flag.parity ? (
                        <CheckCircle
                          size={14}
                          strokeWidth={1.5}
                          className="text-[#16A34A] mx-auto"
                          aria-label="In parity"
                        />
                      ) : (
                        <AlertCircle
                          size={14}
                          strokeWidth={1.5}
                          className="text-[#D97706] mx-auto"
                          aria-label="Environment drift"
                        />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Code-to-Flagsmith Drift Scanner */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <FileCode size={16} strokeWidth={1.5} className="text-[#94A3B8]" />
            <h2 className="text-sm font-medium text-[#CBD5E1]">
              Code-to-Flagsmith drift scanner
            </h2>
            {driftData && (
              <span
                className={`text-xs font-mono px-2 py-0.5 rounded ${
                  driftSource === 'live'
                    ? 'bg-[#16A34A]/10 text-[#16A34A]'
                    : 'bg-[#D97706]/10 text-[#D97706]'
                }`}
              >
                {driftSource === 'live' ? 'AST scan live' : 'preview fallback'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <input
              type="text"
              value={scanTarget}
              onChange={(e) => setScanTarget(e.target.value)}
              aria-label="Target directory to scan"
              className="w-28 px-2.5 py-1.5 rounded-md bg-[#1A1E2F] border border-[rgba(148,163,184,0.14)] text-xs font-mono text-[#F8FAFC]"
            />
            <button
              type="button"
              onClick={loadDrift}
              disabled={loading.drift}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium text-[#CBD5E1] bg-[#1A1E2F] border border-[rgba(148,163,184,0.14)] hover:bg-[#1A1E2F]/80 transition-colors"
            >
              <Search size={13} strokeWidth={1.5} />
              {loading.drift ? 'Scanning...' : 'Run drift scan'}
            </button>
          </div>
        </div>

        {driftError && (
          <div className="px-3 py-2 rounded-lg bg-[#DC2626]/10 text-xs text-[#F87171]" role="alert">
            {driftError}
          </div>
        )}

        {driftData && (
          <div className="space-y-3">
            {/* Summary counters */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {Object.entries(driftData.summary).map(([key, count]) => (
                <div key={key} className="card px-3 py-2.5">
                  <span className="block text-xs text-[#94A3B8]">
                    {key.replace(/_/g, ' ')}
                  </span>
                  <span className="block text-base font-mono font-semibold tabular-nums text-[#F8FAFC] mt-0.5">
                    {count}
                  </span>
                </div>
              ))}
            </div>

            <div className="card overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-[rgba(148,163,184,0.14)]">
                    <th className="text-left px-4 py-2.5 text-[#94A3B8] font-medium">Flag</th>
                    <th className="text-left px-4 py-2.5 text-[#94A3B8] font-medium">Classification</th>
                    <th className="text-left px-4 py-2.5 text-[#94A3B8] font-medium">Call site</th>
                  </tr>
                </thead>
                <tbody>
                  {driftData.results.map((item, i) => {
                    const cfg = STATUS_CONFIG[item.status] || STATUS_CONFIG.healthy;
                    const Icon = cfg.icon;
                    return (
                      <tr
                        key={`${item.flagName}-${i}`}
                        className="border-b border-[rgba(148,163,184,0.14)] last:border-b-0"
                      >
                        <td className="px-4 py-2.5 font-mono text-[#F8FAFC]">{item.flagName}</td>
                        <td className="px-4 py-2.5">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded font-mono ${cfg.bg} ${cfg.color}`}
                          >
                            <Icon size={12} strokeWidth={1.5} />
                            {item.status}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-[#94A3B8]">
                          {item.file ? `${item.file}:${item.line}` : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* Identity & Trait Evaluation Simulator */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <User size={16} strokeWidth={1.5} className="text-[#94A3B8]" />
          <h2 className="text-sm font-medium text-[#CBD5E1]">
            Identity and trait evaluation simulator
          </h2>
        </div>

        <div className="card p-4 sm:p-5 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label htmlFor="sim-identity" className="block text-xs text-[#94A3B8] mb-1">
                Identity
              </label>
              <input
                id="sim-identity"
                type="text"
                value={simIdentifier}
                onChange={(e) => setSimIdentifier(e.target.value)}
                className="w-full px-3 py-1.5 rounded-md bg-[#1A1E2F] border border-[rgba(148,163,184,0.14)] text-xs font-mono text-[#F8FAFC]"
              />
            </div>

            <div>
              <label htmlFor="sim-traits" className="block text-xs text-[#94A3B8] mb-1">
                Traits (key=value,key=value)
              </label>
              <input
                id="sim-traits"
                type="text"
                value={simTraits}
                onChange={(e) => setSimTraits(e.target.value)}
                className="w-full px-3 py-1.5 rounded-md bg-[#1A1E2F] border border-[rgba(148,163,184,0.14)] text-xs font-mono text-[#F8FAFC]"
              />
            </div>

            <div>
              <label htmlFor="sim-env" className="block text-xs text-[#94A3B8] mb-1">
                Environment
              </label>
              <select
                id="sim-env"
                value={simEnv}
                onChange={(e) => setSimEnv(e.target.value)}
                className="w-full px-3 py-1.5 rounded-md bg-[#1A1E2F] border border-[rgba(148,163,184,0.14)] text-xs font-mono text-[#F8FAFC]"
              >
                <option value="dev">Development (Transient)</option>
                <option value="prod" disabled>Production (Disabled — Dev only)</option>
              </select>
            </div>
          </div>

          <button
            type="button"
            onClick={handleSimulate}
            disabled={loading.sim}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-xs font-semibold bg-[#16A34A] text-[#020617] hover:bg-[#22C55E] transition-colors disabled:opacity-50"
          >
            <Search size={14} strokeWidth={1.5} />
            {loading.sim ? 'Evaluating...' : 'Evaluate identity flags'}
          </button>

          {simResult && (
            <div className="space-y-2 pt-1">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#94A3B8]">
                <span>
                  Evaluated flags for{' '}
                  <span className="font-mono text-[#F8FAFC]">{simResult.identifier}</span>
                </span>
                <span className="font-mono text-[#CBD5E1]">
                  {simSource === 'live' ? 'Self-hosted Flagsmith SDK API' : 'Offline preview'}
                </span>
              </div>
              <div className="space-y-1.5">
                {(simResult.flags || []).map((ev, i) => (
                  <div
                    key={`${ev.name}-${i}`}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#1A1E2F] border border-[rgba(148,163,184,0.14)] text-xs"
                  >
                    <span className="font-mono text-[#F8FAFC] break-all">{ev.name}</span>
                    <div className="flex items-center gap-3 font-mono tabular-nums">
                      <span className="text-[#CBD5E1]">
                        {ev.value ?? String(ev.enabled)}
                      </span>
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          ev.enabled ? 'bg-[#16A34A]' : 'bg-[#94A3B8]'
                        }`}
                        aria-hidden="true"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
