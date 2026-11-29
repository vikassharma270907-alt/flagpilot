import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Play,
  Copy,
  Check,
  ArrowRight,
  BarChart3,
  Zap,
  BookOpen,
  ToggleLeft,
  ToggleRight,
  FlaskConical,
  RotateCcw,
} from 'lucide-react';
import flagsmith from '@flagsmith/flagsmith';
import BayesianChart from '../components/BayesianChart.jsx';
import {
  fetchExperimentSummary,
  runExperimentBatchSimulation,
  normalizeExperimentMetrics,
  simulateExperiment,
} from '../api.js';

function generateSessionId() {
  return `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export default function ExperimentSandbox({ health, onProposeGraduation }) {
  const [sessionId, setSessionId] = useState(() => generateSessionId());
  const [flagsmithReady, setFlagsmithReady] = useState(false);
  const [flagMode, setFlagMode] = useState(null);
  const [exposed, setExposed] = useState(false);
  const [exposureInfo, setExposureInfo] = useState(null);
  const [copied, setCopied] = useState(false);
  const [evalStart, setEvalStart] = useState(null);
  const [elapsedMs, setElapsedMs] = useState(null);
  const [evalDone, setEvalDone] = useState(false);
  const [simData, setSimData] = useState(null);
  const [traits, setTraits] = useState({ plan: 'pro', beta: true });
  const [liveEvalResult, setLiveEvalResult] = useState(null);
  const [simLoading, setSimLoading] = useState(false);
  const initRef = useRef(false);

  // Initialize Flagsmith SDK v12.6.0 with enableEvents: true (NO experiment check until user clicks!)
  useEffect(() => {
    if (!health?.devEnvKey || !health?.flagsmithUrl || initRef.current) return;
    initRef.current = true;

    flagsmith
      .init({
        environmentID: health.devEnvKey,
        api: `${health.flagsmithUrl}/api/v1/`,
        enableEvents: true,
        eventProcessorConfig: {
          eventsApiUrl: `${health.flagsmithUrl}/api/v1/events/`,
        },
        preventFetch: false,
      })
      .then(() => {
        setFlagsmithReady(true);
      })
      .catch(() => {
        setFlagsmithReady(false);
      });
  }, [health]);

  // Fetch initial experiment summary from backend if available
  useEffect(() => {
    let mounted = true;
    fetchExperimentSummary()
      .then((res) => {
        if (!mounted) return;
        const normalized = normalizeExperimentMetrics(res?.metrics, 'live');
        if (normalized) {
          setSimData(normalized);
        }
      })
      .catch(() => {
        // Backend or warehouse not ready yet — user can trigger simulation buttons
      });
    return () => {
      mounted = false;
    };
  }, []);

  // Strict exposure hygiene: identify FIRST, then check onboarding_experience_mode ONLY on click
  const startExposure = useCallback(async () => {
    setEvalStart(Date.now());
    setEvalDone(false);
    setElapsedMs(null);
    setLiveEvalResult(null);

    if (flagsmithReady) {
      try {
        await flagsmith.identify(sessionId, {
          plan: traits.plan,
          beta: String(traits.beta),
        });
        const enabled = flagsmith.hasFeature('onboarding_experience_mode');
        const expFlag = flagsmith.getExperimentFlag('onboarding_experience_mode');
        const resolvedMode =
          expFlag?.value || expFlag?.variant || 'control_static_docs';
        setFlagMode(resolvedMode);
        setExposureInfo({
          source: 'flagsmith-sdk',
          enabled,
          inExperiment: Boolean(expFlag?.experiment?.inExperiment),
          experimentName: expFlag?.experiment?.name || 'Quickstart Sandbox vs Static Docs',
        });
        setExposed(true);
        return;
      } catch {
        // Fall through to local fallback
      }
    }

    const fallbackMode =
      sessionId.charCodeAt(sessionId.length - 1) % 2 === 0
        ? 'variant_interactive_runner'
        : 'control_static_docs';
    setFlagMode(fallbackMode);
    setExposureInfo({
      source: 'local-fallback',
      enabled: true,
      inExperiment: true,
      experimentName: 'Quickstart Sandbox vs Static Docs',
    });
    setExposed(true);
  }, [flagsmithReady, sessionId, traits]);

  const handleResetSession = useCallback(() => {
    setSessionId(generateSessionId());
    setExposed(false);
    setFlagMode(null);
    setExposureInfo(null);
    setEvalStart(null);
    setElapsedMs(null);
    setEvalDone(false);
    setLiveEvalResult(null);
  }, []);

  const handleCopy = useCallback((text) => {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }, []);

  const fireConversionEvent = useCallback(
    async (ms) => {
      if (flagsmithReady) {
        try {
          await flagsmith.setTraits({
            plan: traits.plan,
            beta: String(traits.beta),
          });
          flagsmith.trackEvent('first_eval_success', {
            value: ms,
            traits: {
              plan: traits.plan,
              beta: String(traits.beta),
            },
            metadata: {
              arm: flagMode || 'unknown',
            },
          });
          await flagsmith.flushEvents();
        } catch {
          // Non-fatal in offline preview
        }
      }
    },
    [flagsmithReady, traits, flagMode]
  );

  const handleRunInteractiveEval = useCallback(async () => {
    const start = evalStart || Date.now();
    const duration = Math.max(12, Date.now() - start);

    let evaluated = {
      onboarding_experience_mode: flagMode || 'variant_interactive_runner',
      ai_diff_preview: true,
      checkout_instant_retry: true,
      rate_limiter_v2: traits.plan === 'pro',
    };

    if (flagsmithReady) {
      try {
        await flagsmith.setTraits({
          plan: traits.plan,
          beta: String(traits.beta),
        });
        const allFlags = flagsmith.getAllFlags();
        if (allFlags && Object.keys(allFlags).length > 0) {
          evaluated = Object.fromEntries(
            Object.entries(allFlags).map(([k, v]) => [k, v.value ?? v.enabled])
          );
        }
      } catch {
        // Keep simulated evaluation values
      }
    }

    await fireConversionEvent(duration);
    setLiveEvalResult(evaluated);
    setElapsedMs(duration);
    setEvalDone(true);
  }, [evalStart, flagMode, flagsmithReady, traits, fireConversionEvent]);

  const handleControlVerify = useCallback(async () => {
    const start = evalStart || Date.now();
    const duration = Math.max(45, Date.now() - start);
    await fireConversionEvent(duration);
    setElapsedMs(duration);
    setEvalDone(true);
  }, [evalStart, fireConversionEvent]);

  const handleSimulate = useCallback(async (phase) => {
    setSimLoading(true);
    try {
      const batch = await runExperimentBatchSimulation(phase);
      const normalized = normalizeExperimentMetrics(batch, phase);
      if (normalized) {
        setSimData(normalized);
        return;
      }
    } catch {
      // Fall back to deterministic local simulation if server offline
    } finally {
      setSimLoading(false);
    }

    setSimData(simulateExperiment(phase));
  }, []);

  const sdkSnippet = `import flagsmith from '@flagsmith/flagsmith';

await flagsmith.init({
  environmentID: '${health?.devEnvKey || '<dev-environment-key>'}',
  api: '${health?.flagsmithUrl || 'http://localhost:8200'}/api/v1/',
  enableEvents: true,
});

await flagsmith.identify('${sessionId}');
if (flagsmith.hasFeature('onboarding_experience_mode')) {
  const flag = flagsmith.getExperimentFlag('onboarding_experience_mode');
  console.log('Variant:', flag?.value);
}`;

  return (
    <div className="space-y-6 max-w-5xl">
      {/* Session & SDK Status Strip */}
      <div className="card p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <span className="text-xs text-[#94A3B8]">Developer session identity</span>
          <p className="font-mono text-sm tabular-nums text-[#F8FAFC]">{sessionId}</p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <span
            className={`inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-md ${
              flagsmithReady
                ? 'bg-[#16A34A]/10 text-[#16A34A]'
                : 'bg-[#D97706]/10 text-[#D97706]'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                flagsmithReady ? 'bg-[#16A34A]' : 'bg-[#D97706]'
              }`}
            />
            {flagsmithReady ? 'Flagsmith SDK live' : 'Offline preview mode'}
          </span>

          {exposed && (
            <button
              type="button"
              onClick={handleResetSession}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs text-[#CBD5E1] bg-[#1A1E2F] border border-[rgba(148,163,184,0.14)] hover:bg-[#1A1E2F]/80 transition-colors"
            >
              <RotateCcw size={13} strokeWidth={1.5} />
              New session
            </button>
          )}
        </div>
      </div>

      {/* Exposure Gate & Competing Onboarding Experiences */}
      {!exposed ? (
        <div className="card p-6 flex flex-col items-center justify-center gap-4 min-h-[220px] text-center">
          <div className="w-11 h-11 rounded-lg bg-[#1A1E2F] border border-[rgba(148,163,184,0.14)] flex items-center justify-center">
            <FlaskConical size={20} strokeWidth={1.5} className="text-[#16A34A]" />
          </div>
          <div className="space-y-1 max-w-md">
            <h2 className="text-base font-medium text-[#F8FAFC]">
              Onboarding quickstart A/B sandbox
            </h2>
            <p className="text-sm text-[#94A3B8]">
              Strict exposure hygiene: <kbd>flagsmith.identify</kbd> and{' '}
              <kbd>getExperimentFlag</kbd> remain deferred until you start the evaluation.
            </p>
          </div>
          <button
            type="button"
            onClick={startExposure}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#16A34A] text-[#020617] text-sm font-semibold hover:bg-[#22C55E] transition-colors"
          >
            <Play size={16} strokeWidth={1.5} />
            Start quickstart evaluation
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Active Exposure Header */}
          <div className="card p-4 status-rail status-rail--active pl-5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#94A3B8]">
              <span>Experiment arm:</span>
              <span className="font-mono font-medium text-[#16A34A]">{flagMode}</span>
              <span className="text-[rgba(148,163,184,0.3)]">|</span>
              <span>Channel:</span>
              <span className="font-mono text-[#CBD5E1]">{exposureInfo?.source}</span>
            </div>

            {/* Arm preview switcher for manual testing */}
            <div className="flex items-center gap-1.5 text-xs">
              <span className="text-[#94A3B8]">Preview arm:</span>
              <button
                type="button"
                onClick={() => {
                  setFlagMode('control_static_docs');
                  setEvalDone(false);
                }}
                className={`px-2 py-1 rounded font-mono transition-colors ${
                  flagMode === 'control_static_docs'
                    ? 'bg-[#1A1E2F] text-[#F8FAFC] border border-[rgba(148,163,184,0.28)]'
                    : 'text-[#94A3B8] hover:text-[#CBD5E1]'
                }`}
              >
                control
              </button>
              <button
                type="button"
                onClick={() => {
                  setFlagMode('variant_interactive_runner');
                  setEvalDone(false);
                }}
                className={`px-2 py-1 rounded font-mono transition-colors ${
                  flagMode === 'variant_interactive_runner'
                    ? 'bg-[#1A1E2F] text-[#16A34A] border border-[#16A34A]/40'
                    : 'text-[#94A3B8] hover:text-[#CBD5E1]'
                }`}
              >
                variant
              </button>
            </div>
          </div>

          {/* Control Arm: Static Docs Copy-Paste Guide */}
          {flagMode === 'control_static_docs' && (
            <div className="card p-5 space-y-4">
              <div className="flex items-center gap-2">
                <BookOpen size={16} strokeWidth={1.5} className="text-[#94A3B8]" />
                <h3 className="text-sm font-medium text-[#F8FAFC]">
                  Control: Static SDK quickstart documentation
                </h3>
              </div>

              <div className="bg-[#1A1E2F] border border-[rgba(148,163,184,0.14)] rounded-lg p-4 relative">
                <pre className="text-xs font-mono text-[#CBD5E1] overflow-x-auto whitespace-pre pr-8">
                  {sdkSnippet}
                </pre>
                <button
                  type="button"
                  onClick={() => handleCopy(sdkSnippet)}
                  aria-label="Copy SDK snippet"
                  className="absolute top-3 right-3 p-1.5 rounded-md hover:bg-[rgba(148,163,184,0.14)] text-[#94A3B8] transition-colors"
                >
                  {copied ? (
                    <Check size={14} strokeWidth={1.5} className="text-[#16A34A]" />
                  ) : (
                    <Copy size={14} strokeWidth={1.5} />
                  )}
                </button>
              </div>

              <p className="text-xs text-[#94A3B8]">
                Copy the snippet into your application, execute <kbd>node index.mjs</kbd>, and
                confirm the first evaluation completes.
              </p>

              {!evalDone ? (
                <button
                  type="button"
                  onClick={handleControlVerify}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-[#1A1E2F] text-xs font-medium text-[#F8FAFC] border border-[rgba(148,163,184,0.14)] hover:bg-[#1A1E2F]/80 transition-colors"
                >
                  <Check size={14} strokeWidth={1.5} />
                  Mark manual verification complete
                </button>
              ) : (
                <div className="p-3 rounded-lg bg-[#16A34A]/10 text-xs text-[#16A34A] flex items-center gap-2 font-mono tabular-nums">
                  <Check size={14} strokeWidth={1.5} />
                  first_eval_success recorded ({elapsedMs}ms)
                </div>
              )}
            </div>
          )}

          {/* Variant Arm: Preloaded Interactive Flagsmith Runner */}
          {flagMode === 'variant_interactive_runner' && (
            <div className="card p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Zap size={16} strokeWidth={1.5} className="text-[#16A34A]" />
                  <h3 className="text-sm font-medium text-[#F8FAFC]">
                    Variant: Preloaded interactive Flagsmith runner
                  </h3>
                </div>
                <span className="text-xs font-mono text-[#94A3B8]">1-click evaluation</span>
              </div>

              {/* Trait Toggles */}
              <div className="flex flex-wrap items-center gap-6 p-3.5 rounded-lg bg-[#1A1E2F] border border-[rgba(148,163,184,0.14)] text-sm">
                <div className="flex items-center gap-2.5">
                  <span className="text-[#94A3B8] text-xs font-mono">plan</span>
                  <button
                    type="button"
                    onClick={() =>
                      setTraits((t) => ({ ...t, plan: t.plan === 'free' ? 'pro' : 'free' }))
                    }
                    className="inline-flex items-center gap-1.5 text-xs font-mono"
                  >
                    {traits.plan === 'pro' ? (
                      <ToggleRight size={18} strokeWidth={1.5} className="text-[#16A34A]" />
                    ) : (
                      <ToggleLeft size={18} strokeWidth={1.5} className="text-[#94A3B8]" />
                    )}
                    <span className={traits.plan === 'pro' ? 'text-[#16A34A]' : 'text-[#CBD5E1]'}>
                      {traits.plan}
                    </span>
                  </button>
                </div>

                <div className="flex items-center gap-2.5">
                  <span className="text-[#94A3B8] text-xs font-mono">beta</span>
                  <button
                    type="button"
                    onClick={() => setTraits((t) => ({ ...t, beta: !t.beta }))}
                    className="inline-flex items-center gap-1.5 text-xs font-mono"
                  >
                    {traits.beta ? (
                      <ToggleRight size={18} strokeWidth={1.5} className="text-[#16A34A]" />
                    ) : (
                      <ToggleLeft size={18} strokeWidth={1.5} className="text-[#94A3B8]" />
                    )}
                    <span className={traits.beta ? 'text-[#16A34A]' : 'text-[#CBD5E1]'}>
                      {String(traits.beta)}
                    </span>
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={handleRunInteractiveEval}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#16A34A] text-[#020617] text-sm font-semibold hover:bg-[#22C55E] transition-colors"
                >
                  <Play size={16} strokeWidth={1.5} />
                  Evaluate flags and track conversion
                </button>
              </div>

              {evalDone && (
                <div className="space-y-3">
                  <div className="p-3 rounded-lg bg-[#16A34A]/10 text-xs text-[#16A34A] flex items-center gap-2 font-mono tabular-nums">
                    <Check size={14} strokeWidth={1.5} />
                    Event first_eval_success emitted in {elapsedMs}ms (plan={traits.plan}, beta=
                    {String(traits.beta)})
                  </div>
                  {liveEvalResult && (
                    <pre className="p-3 rounded-lg bg-[#1A1E2F] border border-[rgba(148,163,184,0.14)] text-xs font-mono text-[#CBD5E1] overflow-x-auto">
                      {JSON.stringify(liveEvalResult, null, 2)}
                    </pre>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Bayesian Simulation & Credible Interval Analysis */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <BarChart3 size={16} strokeWidth={1.5} className="text-[#94A3B8]" />
            <h2 className="text-sm font-medium text-[#CBD5E1]">Bayesian experiment analysis</h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={simLoading}
              onClick={() => handleSimulate('early')}
              className="px-3 py-1.5 rounded-md text-xs font-medium bg-[#1A1E2F] text-[#CBD5E1] border border-[rgba(148,163,184,0.14)] hover:bg-[#1A1E2F]/80 transition-colors"
            >
              Simulate Early Sample (N=40)
            </button>
            <button
              type="button"
              disabled={simLoading}
              onClick={() => handleSimulate('converged')}
              className="px-3 py-1.5 rounded-md text-xs font-medium bg-[#1A1E2F] text-[#CBD5E1] border border-[rgba(148,163,184,0.14)] hover:bg-[#1A1E2F]/80 transition-colors"
            >
              Simulate Converged Run (N=400)
            </button>
            <button
              type="button"
              onClick={() => {
                if (onProposeGraduation) {
                  onProposeGraduation(simData);
                } else {
                  window.dispatchEvent(
                    new CustomEvent('flagpilot:navigate', {
                      detail: { view: 'approvals', payload: { workflow: 'graduate_experiment', metrics: simData } },
                    })
                  );
                }
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-[#16A34A] text-[#020617] hover:bg-[#22C55E] transition-colors"
            >
              Propose Experiment Graduation
              <ArrowRight size={14} strokeWidth={1.5} />
            </button>
          </div>
        </div>

        <BayesianChart data={simData} />
      </section>
    </div>
  );
}
