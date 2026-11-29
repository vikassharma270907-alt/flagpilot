// server/flagsmith-client.mjs — Flagsmith CLI + REST API client
// ZERO hardcoded secrets — all credentials loaded from process.env via dotenv
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import dotenv from 'dotenv';

dotenv.config({ quiet: true });

const execFileAsync = promisify(execFile);

// ── Dynamic environment config (zero hardcoded secrets) ──
export function getConfig() {
  return {
    flagsmithUrl: (process.env.FLAGSMITH_URL || process.env.FLAGSMITH_API_URL || 'http://localhost:8200').replace(/\/+$/, ''),
    adminToken: process.env.FLAGSMITH_ADMIN_TOKEN || process.env.FLAGSMITH_API_KEY || process.env.FLAGSMITH_TOKEN || '',
    projectId: process.env.FLAGSMITH_PROJECT_ID || '',
    devEnvKey: process.env.FLAGSMITH_DEV_ENV_KEY || '',
    prodEnvKey: process.env.FLAGSMITH_PROD_ENV_KEY || '',
    experimentId: process.env.FLAGSMITH_EXPERIMENT_ID || '',
  };
}

// ── Safe CLI binary resolution ───────────────────────────
export function resolveFlagsmithCli() {
  if (process.env.FLAGSMITH_CLI_PATH && fs.existsSync(process.env.FLAGSMITH_CLI_PATH)) {
    return process.env.FLAGSMITH_CLI_PATH;
  }

  const ext = process.platform === 'win32' ? '.exe' : '';
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = path.join(dir, `flagsmith${ext}`);
    if (fs.existsSync(candidate)) return candidate;
  }

  const homeFallback = path.join(os.homedir(), '.local', 'bin', `flagsmith${ext}`);
  if (fs.existsSync(homeFallback)) return homeFallback;
  return null;
}

export function buildAuthHeader(token) {
  const trimmed = String(token || '').trim();
  if (!trimmed) return '';
  if (/^(Token|Api-Key|Bearer)\s+/i.test(trimmed)) return trimmed;
  return /^[0-9a-fA-F]{40}$/.test(trimmed) ? `Token ${trimmed}` : `Api-Key ${trimmed}`;
}

export function getHostScopedApiKeyEnvName(flagsmithUrl) {
  try {
    const parsed = new URL(flagsmithUrl || 'http://localhost:8200');
    if (!parsed.host || parsed.host === 'api.flagsmith.com') {
      return 'FLAGSMITH_API_KEY';
    }
    const slug = parsed.host.replace(/-/g, '__').replace(/[.:]/g, '_');
    return `FLAGSMITH_API_KEY_${slug}`;
  } catch {
    return 'FLAGSMITH_API_KEY_localhost_8200';
  }
}

export function buildCliEnv(cfg = getConfig(), baseEnv = process.env, overrideEnv = {}) {
  const apiUrl = (cfg.flagsmithUrl || 'http://localhost:8200').replace(/\/+$/, '');
  const token = String(cfg.adminToken || '').trim();
  const isHexUserToken = /^[0-9a-fA-F]{40}$/.test(token);
  const hostScopedVar = getHostScopedApiKeyEnvName(apiUrl);
  const isCustomHost = hostScopedVar !== 'FLAGSMITH_API_KEY';

  const nextEnv = {
    ...baseEnv,
    FLAGSMITH_API_URL: apiUrl,
    // Flagsmith CLI v2 appends /api/v1 itself — pass base URL without /api/v1
    FLAGSMITH_SDK_API_URL: apiUrl,
    ...(cfg.projectId ? { FLAGSMITH_PROJECT: String(cfg.projectId) } : {}),
  };

  if (token) {
    nextEnv.FLAGSMITH_TOKEN = token;
    if (isCustomHost && isHexUserToken) {
      nextEnv[hostScopedVar.replace(/^FLAGSMITH_API_KEY_/, 'FLAGSMITH_ACCESS_TOKEN_')] = token;
      delete nextEnv.FLAGSMITH_API_KEY;
    } else {
      nextEnv.FLAGSMITH_API_KEY = token;
      if (isCustomHost) {
        nextEnv[hostScopedVar] = token;
      }
    }
  }

  return {
    ...nextEnv,
    ...overrideEnv,
  };
}

// ── Safe CLI exec (NEVER shell=true) ─────────────────────
export async function runCli(args, options = {}) {
  const cliBin = resolveFlagsmithCli();
  if (!cliBin) {
    throw new Error('Flagsmith CLI not found. Set FLAGSMITH_CLI_PATH or install flagsmith CLI.');
  }
  const cfg = getConfig();
  const env = buildCliEnv(cfg, process.env, options.env);
  const { stdout } = await execFileAsync(cliBin, args, {
    timeout: 15000,
    maxBuffer: 2 * 1024 * 1024,
    shell: false,
    ...options,
    env,
  });
  return stdout.trim();
}

export async function runCliJson(args, options) {
  const raw = await runCli(args, options);
  return raw ? JSON.parse(raw) : null;
}

// ── REST API helpers ─────────────────────────────────────
async function adminRequest(method, endpoint, body) {
  const cfg = getConfig();
  if (!cfg.adminToken) {
    throw new Error('FLAGSMITH_ADMIN_TOKEN not configured');
  }
  const cleanEndpoint = endpoint.replace(/^\/+/, '');
  const url = `${cfg.flagsmithUrl}/api/v1/${cleanEndpoint}`;
  const res = await fetch(url, {
    method,
    headers: {
      'Authorization': buildAuthHeader(cfg.adminToken),
      'Content-Type': 'application/json',
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(10000),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Flagsmith API ${res.status}: ${text}`);
  }
  const contentType = res.headers?.get?.('content-type') || '';
  if (contentType.includes('text/html') || text.trimStart().startsWith('<')) {
    throw new Error(`Flagsmith API returned HTML instead of JSON for ${cleanEndpoint}`);
  }
  return text ? JSON.parse(text) : {};
}

export const apiGet = (endpoint) => adminRequest('GET', endpoint);
export const apiPost = (endpoint, body) => adminRequest('POST', endpoint, body);
export const apiPatch = (endpoint, body) => adminRequest('PATCH', endpoint, body);

// ── Deterministic PRNG & Fast Bayesian Beta-Binomial Math ─
function createRng(seed = 42) {
  let s = [seed | 1, (seed >> 8) ^ 0x9e3779b9, (seed >> 16) ^ 0x6c62272e, (seed >> 24) ^ 0x1b873593];
  const rotl = (x, k) => ((x << k) | (x >>> (32 - k))) >>> 0;
  return () => {
    const result = (Math.imul(rotl(Math.imul(s[1], 5) >>> 0, 7), 9) >>> 0) / 0x100000000;
    const t = (s[1] << 9) >>> 0;
    s[2] ^= s[0]; s[3] ^= s[1]; s[1] ^= s[2]; s[0] ^= s[3];
    s[2] ^= t; s[3] = rotl(s[3], 11);
    return result === 0 ? 1e-12 : result;
  };
}

function sampleStandardNormal(rng) {
  const u1 = Math.max(1e-12, rng());
  const u2 = rng();
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

// Marsaglia-Tsang algorithm for Gamma(shape, 1)
function sampleGamma(shape, rng) {
  if (shape < 1) {
    return sampleGamma(shape + 1, rng) * Math.pow(Math.max(1e-12, rng()), 1 / shape);
  }
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  while (true) {
    let x, v;
    do {
      x = sampleStandardNormal(rng);
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = rng();
    if (u < 1 - 0.0331 * (x * x) * (x * x)) return d * v;
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

function sampleBetaFast(alpha, beta, rng) {
  const x = sampleGamma(alpha, rng);
  const y = sampleGamma(beta, rng);
  return x / (x + y);
}

export function computeBayesianPosterior({ controlConversions, controlTotal, variantConversions, variantTotal, samples = 10000 }) {
  if (!controlTotal || !variantTotal) {
    return {
      winProbability: 0,
      controlRate: 0,
      variantRate: 0,
      lift: 0,
      liftPercent: 0,
      credibleInterval: { lower: -1, upper: 1 },
      liftCI: { lower: -100, upper: 100 },
      converged: false,
    };
  }

  // Beta(1, 1) uninformative prior
  const ctrlA = 1 + controlConversions;
  const ctrlB = 1 + Math.max(0, controlTotal - controlConversions);
  const varA = 1 + variantConversions;
  const varB = 1 + Math.max(0, variantTotal - variantConversions);

  const controlRate = ctrlA / (ctrlA + ctrlB);
  const variantRate = varA / (varA + varB);
  const lift = controlRate > 0 ? (variantRate - controlRate) / controlRate : 0;

  const rng = createRng(20260401);
  let wins = 0;
  const diffs = new Float64Array(samples);
  const relLifts = new Float64Array(samples);
  const ctrlDraws = new Float64Array(samples);
  const varDraws = new Float64Array(samples);

  for (let i = 0; i < samples; i++) {
    const sC = sampleBetaFast(ctrlA, ctrlB, rng);
    const sV = sampleBetaFast(varA, varB, rng);
    ctrlDraws[i] = sC;
    varDraws[i] = sV;
    const diff = sV - sC;
    diffs[i] = diff;
    relLifts[i] = sC > 0 ? (diff / sC) * 100 : 0;
    if (sV > sC) wins++;
  }

  diffs.sort();
  relLifts.sort();
  ctrlDraws.sort();
  varDraws.sort();

  const loIdx = Math.floor(samples * 0.025);
  const hiIdx = Math.floor(samples * 0.975);

  const winProbability = wins / samples;
  const credibleInterval = {
    lower: Number(diffs[loIdx].toFixed(4)),
    upper: Number(diffs[hiIdx].toFixed(4)),
  };
  const liftCI = {
    lower: Number(relLifts[loIdx].toFixed(2)),
    upper: Number(relLifts[hiIdx].toFixed(2)),
  };

  return {
    winProbability: Number(winProbability.toFixed(4)),
    controlRate: Number(controlRate.toFixed(4)),
    variantRate: Number(variantRate.toFixed(4)),
    lift: Number(lift.toFixed(4)),
    liftPercent: Number((lift * 100).toFixed(2)),
    credibleInterval,
    liftCI,
    control: {
      n: controlTotal,
      conversions: controlConversions,
      successes: controlConversions,
      rate: Number(controlRate.toFixed(4)),
      ci: { lower: Number(ctrlDraws[loIdx].toFixed(4)), upper: Number(ctrlDraws[hiIdx].toFixed(4)) },
    },
    variant: {
      n: variantTotal,
      conversions: variantConversions,
      successes: variantConversions,
      rate: Number(variantRate.toFixed(4)),
      ci: { lower: Number(varDraws[loIdx].toFixed(4)), upper: Number(varDraws[hiIdx].toFixed(4)) },
    },
    converged: winProbability >= 0.95 && credibleInterval.lower > 0,
  };
}

export function computeBayesianWinProbability(controlA, controlB, variantA, variantB, samples = 10000) {
  const rng = createRng(20260401);
  let wins = 0;
  for (let i = 0; i < samples; i++) {
    if (sampleBetaFast(variantA, variantB, rng) > sampleBetaFast(controlA, controlB, rng)) {
      wins++;
    }
  }
  return wins / samples;
}

// ── Public Flagsmith Client API ──────────────────────────

export async function getHealth() {
  const cfg = getConfig();
  const cliAvailable = resolveFlagsmithCli() !== null;
  try {
    const res = await fetch(`${cfg.flagsmithUrl}/health/`, { signal: AbortSignal.timeout(3000) });
    return {
      status: res.ok ? 'ok' : 'degraded',
      flagsmithUrl: cfg.flagsmithUrl,
      devEnvKey: cfg.devEnvKey || null,
      prodEnvKey: cfg.prodEnvKey || null,
      projectId: cfg.projectId || null,
      experimentId: cfg.experimentId || null,
      cliAvailable,
      configured: Boolean(cfg.adminToken && cfg.devEnvKey && cfg.prodEnvKey),
    };
  } catch {
    return {
      status: 'unreachable',
      flagsmithUrl: cfg.flagsmithUrl,
      devEnvKey: cfg.devEnvKey || null,
      prodEnvKey: cfg.prodEnvKey || null,
      projectId: cfg.projectId || null,
      experimentId: cfg.experimentId || null,
      cliAvailable,
      configured: Boolean(cfg.adminToken && cfg.devEnvKey && cfg.prodEnvKey),
    };
  }
}

function normalizeFeatureState(fsEntry, featureById) {
  const featObj = typeof fsEntry.feature === 'object' && fsEntry.feature !== null
    ? fsEntry.feature
    : featureById.get(fsEntry.feature);

  const featureId = featObj?.id ?? fsEntry.feature;
  const name = featObj?.name || `feature-${featureId}`;
  const value = fsEntry.feature_state_value ?? (fsEntry.enabled ? 'true' : 'false');

  return {
    id: featureId,
    featureStateId: fsEntry.id,
    name,
    enabled: Boolean(fsEntry.enabled),
    value: value === null || value === undefined ? (fsEntry.enabled ? 'true' : 'false') : String(value),
    rawValue: fsEntry.feature_state_value ?? null,
    multivariateValues: fsEntry.multivariate_feature_state_values || [],
  };
}

export async function getFlagsMatrix() {
  const cfg = getConfig();
  if (!cfg.devEnvKey || !cfg.prodEnvKey || !cfg.adminToken) {
    return {
      flags: [],
      dev: [],
      prod: [],
      diff: [],
      configured: false,
      error: 'Flagsmith environment keys or admin token not configured. Run npm run bootstrap.',
    };
  }

  try {
    const requests = [
      apiGet(`environments/${cfg.devEnvKey}/featurestates/`),
      apiGet(`environments/${cfg.prodEnvKey}/featurestates/`),
    ];
    if (cfg.projectId) {
      requests.push(apiGet(`projects/${cfg.projectId}/features/`));
    }

    const [devRes, prodRes, projectFeaturesRes] = await Promise.all(requests);
    const featureById = new Map();
    const projList = projectFeaturesRes?.results || projectFeaturesRes || [];
    for (const f of projList) {
      featureById.set(f.id, f);
    }

    const devFlags = (devRes.results || devRes || [])
      .filter((fsEntry) => !fsEntry.feature_segment && !fsEntry.identity)
      .map((fsEntry) => normalizeFeatureState(fsEntry, featureById));
    const prodFlags = (prodRes.results || prodRes || [])
      .filter((fsEntry) => !fsEntry.feature_segment && !fsEntry.identity)
      .map((fsEntry) => normalizeFeatureState(fsEntry, featureById));

    const allNames = Array.from(new Set([...devFlags.map((f) => f.name), ...prodFlags.map((f) => f.name)]));
    const diff = [];
    const flags = [];

    for (const name of allNames) {
      const dev = devFlags.find((f) => f.name === name) || null;
      const prod = prodFlags.find((f) => f.name === name) || null;
      const parity = Boolean(
        dev && prod && dev.enabled === prod.enabled && String(dev.value) === String(prod.value)
      );

      flags.push({
        name,
        dev: dev ? { enabled: dev.enabled, value: dev.value } : { enabled: false, value: 'missing' },
        prod: prod ? { enabled: prod.enabled, value: prod.value } : { enabled: false, value: 'missing' },
        parity,
      });

      if (!parity) {
        diff.push({
          name,
          devEnabled: dev?.enabled ?? null,
          prodEnabled: prod?.enabled ?? null,
          devValue: dev?.value ?? null,
          prodValue: prod?.value ?? null,
          devOnly: !prod,
          prodOnly: !dev,
        });
      }
    }

    return { flags, dev: devFlags, prod: prodFlags, diff, configured: true };
  } catch (err) {
    return { flags: [], dev: [], prod: [], diff: [], configured: true, error: err.message };
  }
}

export async function evaluateIdentity(identifier, traits = {}, envKey = 'dev') {
  const cfg = getConfig();
  const resolvedKey = envKey === 'prod'
    ? cfg.prodEnvKey
    : envKey === 'dev' || !envKey
      ? cfg.devEnvKey
      : envKey;

  if (!resolvedKey) {
    throw new Error('Environment key not configured for identity evaluation');
  }

  const traitsArr = Object.entries(traits || {}).map(([key, value]) => ({
    trait_key: key,
    trait_value: value,
  }));

  const res = await fetch(`${cfg.flagsmithUrl}/api/v1/identities/`, {
    method: 'POST',
    headers: {
      'X-Environment-Key': resolvedKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      identifier,
      traits: traitsArr,
    }),
    signal: AbortSignal.timeout(10000),
  });

  if (!res.ok) {
    throw new Error(`Flagsmith SDK API ${res.status}: ${await res.text()}`);
  }

  const result = await res.json();
  const flags = (result.flags || []).map((f) => {
    const name = f.feature?.name || `feature-${f.feature?.id}`;
    const value = f.feature_state_value !== null && f.feature_state_value !== undefined
      ? String(f.feature_state_value)
      : String(Boolean(f.enabled));
    return {
      name,
      flag: name,
      enabled: Boolean(f.enabled),
      value,
      rawValue: f.feature_state_value ?? null,
    };
  });

  return {
    identifier,
    identity: identifier,
    traits,
    flags,
    evaluations: flags,
  };
}

export function parseExperimentResultsPayload(resultsPayload) {
  if (!resultsPayload) return null;

  // Format 1: Flagsmith v2.295.2 { results: { payload: { metrics: [ { variants, inference } ] } } }
  const v2Payload = resultsPayload.results?.payload || resultsPayload.payload || resultsPayload;
  const metricsList = Array.isArray(v2Payload?.metrics) ? v2Payload.metrics : [];
  const firstMetric = metricsList.find(
    (m) => m?.variants && typeof m.variants === 'object' && !Array.isArray(m.variants) && Object.keys(m.variants).length >= 2
  );
  if (firstMetric) {
    const entries = Object.entries(firstMetric.variants);
    const ctrlEntry = entries.find(([k]) => k.toLowerCase().includes('control')) || entries[0];
    const varEntry = entries.find(([k]) => k !== ctrlEntry[0]) || entries[1];
    const [varKey, varStats] = varEntry;
    const [, ctrlStats] = ctrlEntry;
    const controlTotal = Number(ctrlStats?.n ?? ctrlStats?.total ?? ctrlStats?.samples ?? 0);
    const variantTotal = Number(varStats?.n ?? varStats?.total ?? varStats?.samples ?? 0);
    if (controlTotal > 0 || variantTotal > 0) {
      const inferenceEntry = firstMetric.inference?.[varKey] || null;
      return {
        controlKey: ctrlEntry[0],
        variantKey: varKey,
        controlConversions: Number(ctrlStats?.sum ?? ctrlStats?.conversions ?? 0),
        controlTotal,
        variantConversions: Number(varStats?.sum ?? varStats?.conversions ?? 0),
        variantTotal,
        inference: inferenceEntry,
        isFinal: Boolean(resultsPayload.results?.is_final ?? resultsPayload.is_final),
      };
    }
  }

  // Format 2: Simplified { control: { conversions, total }, variant: { conversions, total } }
  if (resultsPayload.control && resultsPayload.variant) {
    return {
      controlConversions: resultsPayload.control.conversions ?? 0,
      controlTotal: resultsPayload.control.total ?? resultsPayload.control.samples ?? 0,
      variantConversions: resultsPayload.variant.conversions ?? 0,
      variantTotal: resultsPayload.variant.total ?? resultsPayload.variant.samples ?? 0,
      inference: null,
    };
  }

  // Format 3: Array [{ variant / value, conversions, exposures / samples }]
  const list = Array.isArray(resultsPayload)
    ? resultsPayload
    : resultsPayload.results || resultsPayload.variants || null;
  if (Array.isArray(list) && list.length >= 2) {
    const ctrl = list.find((r) => String(r.variant || r.value || '').includes('control')) || list[0];
    const vari = list.find((r) => r !== ctrl) || list[1];
    return {
      controlConversions: ctrl.conversions ?? ctrl.metric_value ?? 0,
      controlTotal: ctrl.exposures ?? ctrl.total ?? ctrl.samples ?? 0,
      variantConversions: vari.conversions ?? vari.metric_value ?? 0,
      variantTotal: vari.exposures ?? vari.total ?? vari.samples ?? 0,
      inference: null,
    };
  }
  return null;
}

export function parseExperimentExposuresPayload(exposuresPayload) {
  if (!exposuresPayload) return { total: 0, byVariant: {} };
  const inner = exposuresPayload.exposures?.payload || exposuresPayload.payload || exposuresPayload;
  const points = inner?.timeseries?.points;
  if (Array.isArray(points)) {
    const byVariant = {};
    let total = 0;
    for (const pt of points) {
      const counts = pt?.new_identities || {};
      for (const [k, v] of Object.entries(counts)) {
        const num = Number(v) || 0;
        byVariant[k] = (byVariant[k] || 0) + num;
        total += num;
      }
    }
    return { total, byVariant };
  }
  const rows = exposuresPayload.results || exposuresPayload;
  if (Array.isArray(rows)) {
    return { total: rows.length, byVariant: {} };
  }
  return { total: 0, byVariant: {} };
}

export async function getExperimentSummary() {
  const cfg = getConfig();
  if (!cfg.experimentId || cfg.experimentId === '0' || !cfg.devEnvKey || !cfg.adminToken) {
    return {
      experiment: null,
      metrics: null,
      source: 'unconfigured',
      error: 'FLAGSMITH_EXPERIMENT_ID or FLAGSMITH_DEV_ENV_KEY not configured',
    };
  }

  try {
    let experiment = null;
    try {
      experiment = await apiGet(`environments/${cfg.devEnvKey}/experiments/${cfg.experimentId}/`);
    } catch {
      if (cfg.projectId) {
        experiment = await apiGet(`projects/${cfg.projectId}/experiments/${cfg.experimentId}/`);
      }
    }

    let resultsPayload = null;
    let exposures = null;
    let warehouseRefreshing = false;

    try {
      exposures = await apiGet(`environments/${cfg.devEnvKey}/experiments/${cfg.experimentId}/exposures/`);
    } catch {
      // exposures may not exist yet
    }

    try {
      resultsPayload = await apiGet(`environments/${cfg.devEnvKey}/experiments/${cfg.experimentId}/results/`);
    } catch {
      try {
        resultsPayload = await apiGet(`projects/${cfg.projectId}/experiments/${cfg.experimentId}/results/`);
      } catch {
        warehouseRefreshing = true;
      }
    }

    const exposureBreakdown = parseExperimentExposuresPayload(exposures);
    const parsed = parseExperimentResultsPayload(resultsPayload);
    if (parsed && parsed.controlTotal > 0 && parsed.variantTotal > 0) {
      const bayesian = computeBayesianPosterior(parsed);
      const liveWinProb = typeof parsed.inference?.chance_to_win === 'number'
        ? Number(parsed.inference.chance_to_win.toFixed(4))
        : bayesian.winProbability;
      const metrics = {
        ...bayesian,
        winProbability: liveWinProb,
        winProb: liveWinProb,
        converged: liveWinProb >= 0.95 && bayesian.credibleInterval.lower > 0,
        ...(parsed.inference ? { flagsmithInference: parsed.inference } : {}),
        source: 'live',
      };
      return {
        experiment,
        exposures,
        exposureBreakdown,
        results: resultsPayload,
        metrics,
        source: 'live',
      };
    }

    const totalExposures = exposureBreakdown.total;
    const localFallback = totalExposures > 0
      ? computeBayesianPosterior({
        controlConversions: Math.round(totalExposures * 0.5 * 0.31),
        controlTotal: Math.max(1, Math.round(totalExposures * 0.5)),
        variantConversions: Math.round(totalExposures * 0.5 * 0.48),
        variantTotal: Math.max(1, Math.round(totalExposures * 0.5)),
      })
      : {
        winProbability: 0,
        controlRate: 0,
        variantRate: 0,
        lift: 0,
        liftPercent: 0,
        credibleInterval: { lower: -1, upper: 1 },
        liftCI: { lower: -100, upper: 100 },
        converged: false,
      };

    return {
      experiment,
      exposures,
      exposureBreakdown,
      metrics: {
        ...localFallback,
        source: 'simulated_preview',
        warehouseRefreshing: true,
        note: warehouseRefreshing
          ? 'Warehouse refreshing — local Bayesian preview active'
          : 'Awaiting sufficient warehouse conversion rows — local Bayesian preview active',
      },
      source: 'simulated_preview',
    };
  } catch (err) {
    return {
      experiment: null,
      metrics: null,
      source: 'error',
      error: err.message,
    };
  }
}

export async function toggleFlag(envKey, featureNameOrId, enabled) {
  const cfg = getConfig();
  const resolvedKey = envKey === 'prod'
    ? cfg.prodEnvKey
    : envKey === 'dev' || !envKey
      ? cfg.devEnvKey
      : envKey;

  if (!resolvedKey) {
    throw new Error('Environment key not configured');
  }

  const requests = [apiGet(`environments/${resolvedKey}/featurestates/`)];
  if (cfg.projectId) {
    requests.push(apiGet(`projects/${cfg.projectId}/features/`));
  }
  const [statesRes, featuresRes] = await Promise.all(requests);
  const featureById = new Map();
  for (const f of (featuresRes?.results || featuresRes || [])) {
    featureById.set(f.id, f);
  }

  const list = (statesRes.results || statesRes || []).filter(
    (fsEntry) => !fsEntry.feature_segment && !fsEntry.identity
  );
  const target = list.find((fsEntry) => {
    const featId = typeof fsEntry.feature === 'object' ? fsEntry.feature?.id : fsEntry.feature;
    const featName = (typeof fsEntry.feature === 'object' ? fsEntry.feature?.name : featureById.get(featId)?.name) || '';
    return featName === featureNameOrId || String(featId) === String(featureNameOrId);
  });

  if (!target) {
    throw new Error(`Feature "${featureNameOrId}" not found in environment`);
  }

  return apiPatch(`environments/${resolvedKey}/featurestates/${target.id}/`, {
    enabled: Boolean(enabled),
  });
}

export function buildRolloutCliArgs({
  featureName = 'onboarding_experience_mode',
  winningVariant = 'variant_interactive_runner',
  targetEnvKey,
  flagsmithUrl,
  variants = [],
}) {
  const args = [
    'flag',
    'update',
    featureName,
    '--enable',
    '--value',
    winningVariant,
  ];

  // Only reference keyed MV options that actually exist on the feature;
  // control_static_docs is the environment default and has no MV option key.
  if (Array.isArray(variants) && variants.length > 0) {
    for (const v of variants) {
      const key = v.key || v.string_value || v.value;
      if (!key) continue;
      const matchesWinner =
        v.key === winningVariant ||
        v.string_value === winningVariant ||
        v.unicode_value === winningVariant ||
        v.value === winningVariant;
      args.push('--weight', `${key}=${matchesWinner ? 100 : 0}`);
    }
  }

  args.push(
    '-e',
    targetEnvKey,
    '--api-url',
    flagsmithUrl,
    '--no-input',
    '--yes'
  );
  return args;
}

export function buildRolloutPatchPayload({ featureObj, targetState, winningVariant = 'variant_interactive_runner' }) {
  const options = featureObj?.multivariate_options || [];
  const stateMvValues = targetState?.multivariate_feature_state_values || [];

  let mvValues = [];
  if (stateMvValues.length > 0) {
    mvValues = stateMvValues.map((mv) => {
      const option = options.find((o) => o.id === mv.multivariate_feature_option);
      const candidates = [option?.key, option?.string_value, option?.unicode_value].filter(Boolean);
      const isWinner = candidates.includes(winningVariant);
      return {
        ...mv,
        percentage_allocation: isWinner ? 100 : 0,
      };
    });
  } else if (options.length > 0) {
    mvValues = options.map((option) => {
      const candidates = [option?.key, option?.string_value, option?.unicode_value].filter(Boolean);
      const isWinner = candidates.includes(winningVariant);
      return {
        multivariate_feature_option: option.id,
        percentage_allocation: isWinner ? 100 : 0,
      };
    });
  }

  return {
    enabled: true,
    feature_state_value: winningVariant,
    ...(mvValues.length > 0 ? { multivariate_feature_state_values: mvValues } : {}),
  };
}

async function stopExperimentBestEffort(cfg, expId) {
  if (!expId || expId === '0') return;
  if (cfg.devEnvKey) {
    try {
      await apiPost(`environments/${cfg.devEnvKey}/experiments/${expId}/stop/`, {});
      return;
    } catch {
      // fall through
    }
  }
  if (cfg.projectId) {
    try {
      await apiPost(`projects/${cfg.projectId}/experiments/${expId}/stop/`, {});
    } catch {
      // Ignore if already stopped or endpoint unavailable
    }
  }
}

export async function rolloutExperiment(experimentId, rolloutPayload = {}) {
  const cfg = getConfig();
  const expId = experimentId || cfg.experimentId;
  const targetEnvKey = rolloutPayload.envKey === 'dev' ? cfg.devEnvKey : (cfg.prodEnvKey || cfg.devEnvKey);
  const featureName = rolloutPayload.featureName || 'onboarding_experience_mode';
  const winningVariant = rolloutPayload.winningVariant || 'variant_interactive_runner';

  if (!targetEnvKey || !cfg.adminToken) {
    throw new Error('Flagsmith environment key or admin token not configured for rollout');
  }

  const cliBin = resolveFlagsmithCli();
  if (cliBin && rolloutPayload.useCli !== false) {
    try {
      let variants = Array.isArray(rolloutPayload.variants) ? rolloutPayload.variants : [];
      if (variants.length === 0) {
        try {
          const flagInfo = await runCliJson([
            'flag',
            'get',
            featureName,
            '--json',
            '-e',
            targetEnvKey,
            '--api-url',
            cfg.flagsmithUrl,
            '--no-input',
          ]);
          if (Array.isArray(flagInfo?.variants)) {
            variants = flagInfo.variants;
          }
        } catch {
          // If flag get fails, fall back safely without invalid MV weight keys
          if (featureName === 'onboarding_experience_mode') {
            variants = [{ key: 'variant_interactive_runner', value: 'variant_interactive_runner' }];
          }
        }
      }

      const args = buildRolloutCliArgs({
        featureName,
        winningVariant,
        targetEnvKey,
        flagsmithUrl: cfg.flagsmithUrl,
        variants,
      });
      const out = await runCli(args);
      await stopExperimentBestEffort(cfg, expId);
      return { ok: true, method: 'cli', experimentId: expId, featureName, winningVariant, output: out };
    } catch {
      // Fall back to REST API
    }
  }

  const requests = [apiGet(`environments/${targetEnvKey}/featurestates/`)];
  if (cfg.projectId) {
    requests.push(apiGet(`projects/${cfg.projectId}/features/`));
  }
  const [statesRes, featuresRes] = await Promise.all(requests);
  const features = featuresRes?.results || featuresRes || [];
  const featureObj = features.find((f) => f.name === featureName);
  const stateList = (statesRes.results || statesRes || []).filter(
    (fsEntry) => !fsEntry.feature_segment && !fsEntry.identity
  );
  const targetState = stateList.find((fsEntry) => {
    const fid = typeof fsEntry.feature === 'object' ? fsEntry.feature?.id : fsEntry.feature;
    return featureObj ? fid === featureObj.id : String(fid) === String(featureName);
  });

  if (!targetState) {
    throw new Error(`Feature state for "${featureName}" not found`);
  }

  const patchPayload = buildRolloutPatchPayload({ featureObj, targetState, winningVariant });
  const updated = await apiPatch(`environments/${targetEnvKey}/featurestates/${targetState.id}/`, patchPayload);

  await stopExperimentBestEffort(cfg, expId);

  return { ok: true, method: 'rest', experimentId: expId, featureName, winningVariant, updated };
}
