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
import flagsmith, { FlagSource } from '@flagsmith/flagsmith';
import BayesianChart from '../components/BayesianChart.jsx';
import {
  fetchExperimentSummary,
  runExperimentBatchSimulation,
  normalizeExperimentMetrics,
  simulateExperiment,
} from '../api.js';

let flagsmithInitPromise = null;
let flagsmithInitKey = null;

function generateSessionId() {
  return `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

const SESSION_KEY = 'flagpilot-experiment-session';
const CONVERSION_KEY = 'flagpilot-experiment-conversion';
const CONTROL = 'control_static_docs';
const VARIANT = 'variant_interactive_runner';

function readSessionValue(key) {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSessionValue(key, value) {
  try {
    window.sessionStorage.setItem(key, value);
  } catch {
    // The drill also works when browser storage is disabled.
  }
}

function initialSessionId() {
  const id = readSessionValue(SESSION_KEY) || generateSessionId();
  writeSessionValue(SESSION_KEY, id);
  return id;
}

function resolveFeatureState(enabled, rawValue) {
  if (!enabled) return false;
  if (rawValue !== null && rawValue !== undefined && rawValue !== '') {
    return rawValue;
  }
  return true;
}

function evaluateRunnerFlags(currentMode, currentTraits) {
  const rateLimiterFallback = currentTraits.plan === 'pro';
  const onboardingEnabled = flagsmith.hasFeature('onboarding_experience_mode', { fallback: true });
  const aiDiffEnabled = flagsmith.hasFeature('ai_diff_preview', { fallback: true });
  const aiDiffValue = flagsmith.getValue('ai_diff_preview', { fallback: null }) ?? null;
  const checkoutRetryEnabled = flagsmith.hasFeature('checkout_instant_retry', { fallback: true });
  const checkoutRetryValue = flagsmith.getValue('checkout_instant_retry', { fallback: null }) ?? null;
  const rateLimiterEnabled = flagsmith.hasFeature('rate_limiter_v2', { fallback: rateLimiterFallback });
  const rateLimiterValue = flagsmith.getValue('rate_limiter_v2', { fallback: null }) ?? null;

  return {
    onboarding_experience_mode: onboardingEnabled
      ? currentMode || 'variant_interactive_runner'
      : 'control_static_docs',
    ai_diff_preview: resolveFeatureState(aiDiffEnabled, aiDiffValue),
    checkout_instant_retry: resolveFeatureState(checkoutRetryEnabled, checkoutRetryValue),
    rate_limiter_v2: resolveFeatureState(rateLimiterEnabled, rateLimiterValue),
  };
}

export default function ExperimentSandbox({ health, connected, onProposeGraduation }) {
  const [sessionId, setSessionId] = useState(initialSessionId);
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
  const [isPreviewOverride, setIsPreviewOverride] = useState(false);
  const [trackingError, setTrackingError] = useState(null);
  const [conversionQueued, setConversionQueued] = useState(false);
  const [evaluationPending, setEvaluationPending] = useState(false);
  const evaluationPendingRef = useRef(false);
  const conversionFiredRef = useRef(false);
  const copyTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Initialize Flagsmith SDK v12.6.0 cleanly once health provides devEnvKey & reachable URL
  useEffect(() => {
    let cancelled = false;

    if (!health?.devEnvKey || !health?.flagsmithUrl || health?.status === 'unreachable') {
      setFlagsmithReady(false);
      return () => {
        cancelled = true;
      };
    }

    const configKey = `${health.devEnvKey}@${health.flagsmithUrl}`;
    if (flagsmith.initialised && flagsmithInitKey === configKey) {
      setFlagsmithReady(true);
      return () => {
        cancelled = true;
      };
    }

    if (!flagsmithInitPromise || flagsmithInitKey !== configKey) {
      flagsmithInitKey = configKey;
      flagsmithInitPromise = flagsmith
        .init({
          environmentID: health.devEnvKey,
          api: `${health.flagsmithUrl}/api/v1/`,
          enableEvents: true,
          eventProcessorConfig: {
            eventsApiUrl: `${health.flagsmithUrl}/api/`,
          },
          preventFetch: false,
        })
        .catch((err) => {
          flagsmithInitPromise = null;
          flagsmithInitKey = null;
          throw err;
        });
    }

    flagsmithInitPromise
      .then(() => {
        if (!cancelled) setFlagsmithReady(true);
      })
      .catch(() => {
        if (!cancelled) setFlagsmithReady(false);
      });

    return () => {
      cancelled = true;
    };
  }, [health?.devEnvKey, health?.flagsmithUrl, health?.status]);

  // Fetch initial experiment summary from backend if available, else show preview banner state
  useEffect(() => {
    let mounted = true;
    fetchExperimentSummary()
      .then((res) => {
        if (!mounted) return;
        const normalized = normalizeExperimentMetrics(res?.metrics, res?.source || 'live');
        if (normalized) {
          setSimData(normalized);
          return;
        }
        const preview = simulateExperiment('early');
        if (res?.metrics?.warehouseRefreshing) {
          setSimData({
            ...preview,
            source: 'simulated_preview',
            warehouseRefreshing: true,
            note: res.metrics.note || 'Flagsmith warehouse is refreshing — showing Bayesian preview.',
          });
        } else {
          setSimData(preview);
        }
      })
      .catch(() => {
        if (mounted) setSimData(simulateExperiment('early'));
      });
    return () => {
      mounted = false;
    };
  }, []);

  // Strict exposure hygiene: identify FIRST, then evaluate onboarding_experience_mode ONLY on click
  const startExposure = useCallback(async () => {
    if (evaluationPendingRef.current) return;
    evaluationPendingRef.current = true;
    setEvaluationPending(true);
    setEvalStart(Date.now());
    setEvalDone(false);
    setElapsedMs(null);
    setLiveEvalResult(null);
    setIsPreviewOverride(false);
    setTrackingError(null);
    setConversionQueued(false);
    conversionFiredRef.current = readSessionValue(CONVERSION_KEY) === sessionId;

    try {
      if (flagsmithReady) {
        try {
          await flagsmith.identify(sessionId, {
            plan: traits.plan,
            beta: String(traits.beta),
          }, true);
          if (flagsmith.loadingState.source !== FlagSource.SERVER || flagsmith.loadingState.error) {
            throw new Error('Flagsmith did not return server flags');
          }
          const assignedFlag = flagsmith.getAllFlags()?.onboarding_experience_mode;
          const knownValue = assignedFlag?.value === CONTROL || assignedFlag?.value === VARIANT;
          const expFlag = knownValue
            ? flagsmith.getExperimentFlag('onboarding_experience_mode') ?? null
            : null;
          const resolvedMode = expFlag?.enabled && expFlag.value === VARIANT ? VARIANT : CONTROL;
          setFlagMode(resolvedMode);
          setExposureInfo({
            source: 'flagsmith-sdk',
            inExperiment: Boolean(expFlag?.enabled && expFlag.experiment?.inExperiment),
          });
          setLiveEvalResult(evaluateRunnerFlags(resolvedMode, traits));
          setExposed(true);
          return;
        } catch {
          // Fall back to an unmeasured preview.
        }
      }

      setFlagMode(sessionId.charCodeAt(sessionId.length - 1) % 2 === 0 ? VARIANT : CONTROL);
      setExposureInfo({ source: 'local-fallback', inExperiment: false });
      setExposed(true);
    } finally {
      evaluationPendingRef.current = false;
      setEvaluationPending(false);
    }
  }, [flagsmithReady, sessionId, traits]);

  const handleResetSession = useCallback(() => {
    const id = generateSessionId();
    writeSessionValue(SESSION_KEY, id);
    setSessionId(id);
    setExposed(false);
    setFlagMode(null);
    setExposureInfo(null);
    setEvalStart(null);
    setElapsedMs(null);
    setEvalDone(false);
    setLiveEvalResult(null);
    setIsPreviewOverride(false);
    setTrackingError(null);
    setConversionQueued(false);
    conversionFiredRef.current = false;
  }, []);

  const handleCopy = useCallback((text) => {
    if (!navigator.clipboard?.writeText) return;
    navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopied(true);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => {});
  }, []);

  const handleEvaluation = useCallback(async (runWithTraits) => {
    if (evalDone || evaluationPendingRef.current) return;
    evaluationPendingRef.current = true;
    setEvaluationPending(true);
    setTrackingError(null);
    const canTrack = flagsmithReady && exposureInfo?.inExperiment && !isPreviewOverride;

    try {
      const sdkTraits = { plan: traits.plan, beta: String(traits.beta) };
      if (runWithTraits && flagsmithReady && exposureInfo?.source === 'flagsmith-sdk') {
        await flagsmith.identify(sessionId, sdkTraits, true);
        if (flagsmith.loadingState.source !== FlagSource.SERVER || flagsmith.loadingState.error) {
          throw new Error('Flagsmith did not return flags for the selected traits');
        }
      }

      const duration = Date.now() - (evalStart ?? Date.now());
      if (runWithTraits) setLiveEvalResult(evaluateRunnerFlags(flagMode, traits));
      setElapsedMs(duration);
      setEvalDone(true);

      if (canTrack && !conversionFiredRef.current) {
        flagsmith.trackEvent('first_eval_success', {
          identifier: sessionId,
          value: duration,
          traits: sdkTraits,
          metadata: { arm: flagMode },
        });
        conversionFiredRef.current = true;
        writeSessionValue(CONVERSION_KEY, sessionId);
        setConversionQueued(true);
        await flagsmith.flushEvents();
      } else {
        setConversionQueued(Boolean(canTrack && conversionFiredRef.current));
      }
    } catch (err) {
      setTrackingError(err.message || 'The evaluation could not be completed');
    } finally {
      evaluationPendingRef.current = false;
      setEvaluationPending(false);
    }
  }, [evalDone, evalStart, exposureInfo, flagMode, flagsmithReady, isPreviewOverride, sessionId, traits]);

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

  const activeCapabilities = liveEvalResult || evaluateRunnerFlags(flagMode || 'variant_interactive_runner', traits);

  const sdkStatusText = flagsmithReady
    ? 'Self-hosted Flagsmith SDK live'
    : connected && health?.configured === false
    ? 'Flagsmith setup pending (preview)'
    : 'Offline preview mode';

  const sdkSnippet = `import flagsmith from '@flagsmith/flagsmith';

await flagsmith.init({
  environmentID: '${health?.devEnvKey || '<dev-environment-key>'}',
  api: '${health?.flagsmithUrl || 'http://localhost:8200'}/api/v1/',
  enableEvents: true,
  eventProcessorConfig: {
    eventsApiUrl: '${health?.flagsmithUrl || 'http://localhost:8200'}/api/',
  },
});

await flagsmith.identify('${sessionId}', {}, true);
if (flagsmith.hasFeature('onboarding_experience_mode', { fallback: true })) {
  const flag = flagsmith.getExperimentFlag('onboarding_experience_mode') ?? null;
  console.log('Variant:', flag?.value);
}
await flagsmith.flushEvents();`;

  return (
    <div className="space-y-6 max-w-5xl">
      {/* Session & SDK Status Strip */}
      <div className="card p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <span className="text-xs text-[#94A3B8]">Developer session identity</span>
          <p className="font-mono text-sm tabular-nums text-[#F8FAFC] break-all">{sessionId}</p>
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
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                flagsmithReady ? 'bg-[#16A34A]' : 'bg-[#D97706]'
              }`}
              aria-hidden="true"
            />
            {sdkStatusText}
          </span>

          {exposed && (
            <button
              type="button"
              onClick={handleResetSession}
              disabled={evaluationPending}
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
        <div className="card p-5 sm:p-6 flex flex-col items-center justify-center gap-4 min-h-[220px] text-center">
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
            disabled={evaluationPending}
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
              <span className="font-mono font-medium text-[#16A34A] break-all">{flagMode}</span>
              <span className="text-[rgba(148,163,184,0.3)]" aria-hidden="true">|</span>
              <span>Channel:</span>
              <span className="font-mono text-[#CBD5E1]">{exposureInfo?.source}</span>
            </div>

            {/* Arm preview switcher for manual testing */}
            <div className="flex items-center gap-1.5 text-xs">
              <span className="text-[#94A3B8]">Preview arm:</span>
              <button
                type="button"
                aria-pressed={flagMode === CONTROL}
                disabled={evaluationPending}
                onClick={() => {
                  setFlagMode('control_static_docs');
                  setIsPreviewOverride(true);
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
                aria-pressed={flagMode === VARIANT}
                disabled={evaluationPending}
                onClick={() => {
                  setFlagMode('variant_interactive_runner');
                  setIsPreviewOverride(true);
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

          {isPreviewOverride && (
            <div className="px-3.5 py-2 rounded-lg bg-[#D97706]/10 border border-[#D97706]/20 text-xs text-[#D97706] flex items-center justify-between">
              <span>Preview mode — conversion telemetry paused</span>
              <span className="text-[11px] text-[#94A3B8]">Manual arm override active</span>
            </div>
          )}

          {trackingError && (
            <div className="px-3.5 py-2 rounded-lg bg-[#DC2626]/10 border border-[#DC2626]/20 text-xs text-[#DC2626] font-mono">
              {trackingError}
            </div>
          )}

          {/* Control Arm: Static Docs Copy-Paste Guide */}
          {flagMode === 'control_static_docs' && (
            <div className="card p-4 sm:p-5 space-y-4">
              <div className="flex items-center gap-2">
                <BookOpen size={16} strokeWidth={1.5} className="text-[#94A3B8] shrink-0" />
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
                  onClick={() => handleEvaluation(false)}
                  disabled={evaluationPending}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-[#1A1E2F] text-xs font-medium text-[#F8FAFC] border border-[rgba(148,163,184,0.14)] hover:bg-[#1A1E2F]/80 transition-colors"
                >
                  <Check size={14} strokeWidth={1.5} />
                  Mark manual verification complete
                </button>
              ) : (
                <div className="p-3 rounded-lg bg-[#16A34A]/10 text-xs text-[#16A34A] flex items-center gap-2 font-mono tabular-nums">
                  <Check size={14} strokeWidth={1.5} className="shrink-0" />
                  {conversionQueued
                    ? `first_eval_success queued (${elapsedMs}ms)`
                    : `Verification complete (${elapsedMs}ms) · no experiment event`}
                </div>
              )}
            </div>
          )}

          {/* Variant Arm: Preloaded Interactive Flagsmith Runner */}
          {flagMode === 'variant_interactive_runner' && (
            <div className="card p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Zap size={16} strokeWidth={1.5} className="text-[#16A34A] shrink-0" />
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
                    aria-pressed={traits.plan === 'pro'}
                    disabled={evaluationPending}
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
                    aria-pressed={traits.beta}
                    disabled={evaluationPending}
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

              {/* Flagsmith-driven Runner Capability Toggles */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                {[
                  {
                    key: 'ai_diff_preview',
                    label: 'AI diff preview',
                    active: Boolean(activeCapabilities.ai_diff_preview),
                  },
                  {
                    key: 'checkout_instant_retry',
                    label: 'Checkout instant retry',
                    active: Boolean(activeCapabilities.checkout_instant_retry),
                  },
                  {
                    key: 'rate_limiter_v2',
                    label: 'Rate limiter v2',
                    active: Boolean(activeCapabilities.rate_limiter_v2),
                  },
                ].map((cap) => (
                  <div
                    key={cap.key}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#1A1E2F] border border-[rgba(148,163,184,0.14)]"
                  >
                    <span className="font-mono text-[#CBD5E1] truncate">{cap.key}</span>
                    <span
                      className={`font-mono tabular-nums shrink-0 ${
                        cap.active ? 'text-[#16A34A]' : 'text-[#94A3B8]'
                      }`}
                    >
                      {cap.active ? 'enabled' : 'disabled'}
                    </span>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => handleEvaluation(true)}
                  disabled={evaluationPending || evalDone}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#16A34A] text-[#020617] text-sm font-semibold hover:bg-[#22C55E] transition-colors"
                >
                  <Play size={16} strokeWidth={1.5} />
                  {exposureInfo?.inExperiment && !isPreviewOverride
                    ? 'Evaluate flags and track conversion'
                    : 'Evaluate flags'}
                </button>
              </div>

              {evalDone && (
                <div className="space-y-3">
                  <div className="p-3 rounded-lg bg-[#16A34A]/10 text-xs text-[#16A34A] flex items-center gap-2 font-mono tabular-nums">
                    <Check size={14} strokeWidth={1.5} className="shrink-0" />
                    <span>
                      {conversionQueued
                        ? `first_eval_success queued (${elapsedMs}ms)`
                        : `Evaluation complete (${elapsedMs}ms) · no experiment event`}
                    </span>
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
              className={`px-3 py-1.5 rounded-md text-xs font-medium bg-[#1A1E2F] border transition-colors ${
                simData?.phase === 'early'
                  ? 'text-[#F8FAFC] border-[rgba(148,163,184,0.32)]'
                  : 'text-[#CBD5E1] border-[rgba(148,163,184,0.14)] hover:bg-[#1A1E2F]/80'
              }`}
            >
              Simulate Early Sample (N=40)
            </button>
            <button
              type="button"
              disabled={simLoading}
              onClick={() => handleSimulate('converged')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium bg-[#1A1E2F] border transition-colors ${
                simData?.phase === 'converged'
                  ? 'text-[#16A34A] border-[#16A34A]/40'
                  : 'text-[#CBD5E1] border-[rgba(148,163,184,0.14)] hover:bg-[#1A1E2F]/80'
              }`}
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
                      detail: {
                        view: 'approvals',
                        payload: { workflow: 'graduate_experiment', metrics: simData },
                      },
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
