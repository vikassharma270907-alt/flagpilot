#!/usr/bin/env node
// scripts/simulate-traffic.mjs — Deterministic seeded persona traffic simulator
// Evaluates Flagsmith SDK /api/v1/identities/, posts $flag_exposure & first_eval_success
// events to /api/v1/events/, and triggers Flagsmith experiment exposures/results refresh.

import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

// ---------------------------------------------------------------------------
// Seeded PRNG (xoshiro128** — deterministic, zero dependencies)
// ---------------------------------------------------------------------------
function xoshiro128ss(seed) {
  let s = [
    (seed | 1) >>> 0,
    ((seed >> 8) ^ 0x9e3779b9) >>> 0,
    ((seed >> 16) ^ 0x6c62272e) >>> 0,
    ((seed >> 24) ^ 0x1b873593) >>> 0,
  ];
  function rotl(x, k) {
    return ((x << k) | (x >>> (32 - k))) >>> 0;
  }
  return function next01() {
    const result = (Math.imul(rotl(Math.imul(s[1], 5) >>> 0, 7), 9) >>> 0) / 0x100000000;
    const t = (s[1] << 9) >>> 0;
    s[2] ^= s[0];
    s[3] ^= s[1];
    s[1] ^= s[2];
    s[0] ^= s[3];
    s[2] ^= t;
    s[3] = rotl(s[3], 11);
    return result;
  };
}

// ---------------------------------------------------------------------------
// Conversion & latency parameters per persona × variant
// Mean across uniform persona mix: ~31% control vs ~48% interactive variant
// ---------------------------------------------------------------------------
const CONVERSION_RATES = {
  control_static_docs: {
    beginner: 0.28,
    senior: 0.36,
    mobile_browser: 0.29,
  },
  variant_interactive_runner: {
    beginner: 0.47,
    senior: 0.53,
    mobile_browser: 0.44,
  },
};

const LATENCY_BASE = {
  control_static_docs: { mean: 4200, stddev: 1600 },
  variant_interactive_runner: { mean: 2100, stddev: 800 },
};

const PERSONA_TYPES = ['beginner', 'senior', 'mobile_browser'];

// ---------------------------------------------------------------------------
// Pure exported simulation & Bayesian functions
// ---------------------------------------------------------------------------

/**
 * Build a deterministic persona cohort.
 * @param {'early'|'converged'} phase
 * @param {number} seed
 * @returns {Array<{ type: string, id: string }>}
 */
export function buildPersonaCohort(phase, seed) {
  const count = phase === 'early' ? 40 : 400;
  const rng = xoshiro128ss(seed);
  const cohort = [];
  for (let i = 0; i < count; i++) {
    const typeIdx = Math.floor(rng() * PERSONA_TYPES.length);
    cohort.push({
      type: PERSONA_TYPES[typeIdx],
      id: `persona_${phase}_${seed}_${i}`,
    });
  }
  return cohort;
}

/**
 * Deterministic outcome sampling for a single evaluation.
 * @param {string} personaType - beginner | senior | mobile_browser
 * @param {string} variant - control_static_docs | variant_interactive_runner
 * @param {number} rand - uniform random number in [0, 1)
 * @returns {{ converted: boolean, latencyMs: number }}
 */
export function sampleOutcome(personaType, variant, rand) {
  const rate = CONVERSION_RATES[variant]?.[personaType] ?? 0.31;
  const converted = rand < rate;

  const lat = LATENCY_BASE[variant] || { mean: 3000, stddev: 1200 };
  const latUnit = (rand * 7919) % 1;
  const jitter = (latUnit - 0.5) * 2 * lat.stddev;
  const latencyMs = Math.max(200, Math.round(lat.mean + jitter));

  return { converted, latencyMs };
}

// ---------------------------------------------------------------------------
// Fast exact Beta sampling via Marsaglia-Tsang Gamma sampler
// ---------------------------------------------------------------------------
function standardNormal(rng) {
  let u1 = rng();
  if (u1 < 1e-12) u1 = 1e-12;
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function sampleGamma(alpha, rng) {
  if (alpha < 1) {
    const u = Math.max(1e-12, rng());
    return sampleGamma(alpha + 1, rng) * Math.pow(u, 1 / alpha);
  }
  const d = alpha - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x;
    let v;
    do {
      x = standardNormal(rng);
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = rng();
    if (u < 1 - 0.0331 * x * x * x * x) return d * v;
    if (Math.log(Math.max(1e-12, u)) < 0.5 * x * x + d * (1 - v + Math.log(v))) {
      return d * v;
    }
  }
}

function sampleBeta(alpha, beta, rng) {
  const x = sampleGamma(alpha, rng);
  const y = sampleGamma(beta, rng);
  const sum = x + y;
  return sum > 0 ? x / sum : 0.5;
}

/**
 * Compute Bayesian Beta-Binomial summary for an A/B experiment (Beta(1,1) prior).
 * @param {{ controlTrials: number, controlConversions: number, variantTrials: number, variantConversions: number }} data
 * @returns {{ controlRate: number, variantRate: number, lift: number, winProbability: number, credibleInterval: [number, number] }}
 */
export function computeBayesianSummary({
  controlTrials,
  controlConversions,
  variantTrials,
  variantConversions,
}) {
  const safeControlTrials = Math.max(0, controlTrials);
  const safeVariantTrials = Math.max(0, variantTrials);
  const safeControlConv = Math.min(safeControlTrials, Math.max(0, controlConversions));
  const safeVariantConv = Math.min(safeVariantTrials, Math.max(0, variantConversions));

  const alphaC = safeControlConv + 1;
  const betaC = safeControlTrials - safeControlConv + 1;
  const alphaV = safeVariantConv + 1;
  const betaV = safeVariantTrials - safeVariantConv + 1;

  const controlRate = alphaC / (alphaC + betaC);
  const variantRate = alphaV / (alphaV + betaV);
  const lift = controlRate > 0 ? (variantRate - controlRate) / controlRate : 0;

  const MC = 10000;
  let wins = 0;
  const diffs = new Float64Array(MC);
  const rng = xoshiro128ss(12345);
  for (let i = 0; i < MC; i++) {
    const sC = sampleBeta(alphaC, betaC, rng);
    const sV = sampleBeta(alphaV, betaV, rng);
    const diff = sV - sC;
    if (diff > 0) wins++;
    diffs[i] = diff;
  }
  diffs.sort();

  const ciLow = diffs[Math.floor(MC * 0.025)];
  const ciHigh = diffs[Math.floor(MC * 0.975)];

  return {
    controlRate,
    variantRate,
    lift,
    winProbability: wins / MC,
    credibleInterval: [ciLow, ciHigh],
  };
}

/**
 * Run a full deterministic simulation locally (pure, no network calls).
 * @param {'early'|'converged'} phase
 * @param {number} seed
 */
export function runSimulation(phase, seed) {
  const cohort = buildPersonaCohort(phase, seed);
  const rng = xoshiro128ss(seed + 1000);

  let controlTrials = 0;
  let controlConversions = 0;
  let variantTrials = 0;
  let variantConversions = 0;
  const events = [];

  for (const persona of cohort) {
    const variant =
      rng() < 0.5 ? 'control_static_docs' : 'variant_interactive_runner';
    const outcome = sampleOutcome(persona.type, variant, rng());

    if (variant === 'control_static_docs') {
      controlTrials++;
      if (outcome.converted) controlConversions++;
    } else {
      variantTrials++;
      if (outcome.converted) variantConversions++;
    }

    events.push({
      identity: persona.id,
      personaType: persona.type,
      variant,
      variantKey:
        variant === 'variant_interactive_runner'
          ? 'variant_interactive_runner'
          : 'control',
      converted: outcome.converted,
      latencyMs: outcome.latencyMs,
    });
  }

  const bayesian = computeBayesianSummary({
    controlTrials,
    controlConversions,
    variantTrials,
    variantConversions,
  });

  return {
    control: { trials: controlTrials, conversions: controlConversions },
    variant: { trials: variantTrials, conversions: variantConversions },
    bayesian,
    events,
  };
}

// ---------------------------------------------------------------------------
// Live Flagsmith CLI runner
// ---------------------------------------------------------------------------
function loadDotEnv() {
  const env = { ...process.env };
  const envPath = join(ROOT, '.env');
  if (existsSync(envPath)) {
    const lines = readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const idx = trimmed.indexOf('=');
      if (idx <= 0) continue;
      const key = trimmed.slice(0, idx).trim();
      const value = trimmed.slice(idx + 1).trim();
      if (!env[key]) env[key] = value;
    }
  }
  return env;
}

function authHeader(token) {
  if (!token) return undefined;
  return /^[0-9a-fA-F]{40}$/.test(token) ? `Token ${token}` : `Api-Key ${token}`;
}

const VALID_VARIANTS = new Set([
  'control_static_docs',
  'variant_interactive_runner',
]);

/**
 * Strictly validates a Flagsmith /api/v1/identities/ response for
 * onboarding_experience_mode. Throws with err.code on missing, disabled,
 * unenrolled, or unknown variant responses instead of defaulting to control.
 */
export function parseFlagAssignment(identityData) {
  const flags = Array.isArray(identityData?.flags) ? identityData.flags : [];
  const flag = flags.find(
    (f) => f?.feature?.name === 'onboarding_experience_mode',
  );
  if (!flag) {
    const err = new Error(
      'Feature "onboarding_experience_mode" missing from Flagsmith identity response',
    );
    err.code = 'MISSING_FLAG';
    throw err;
  }
  if (flag.enabled !== true) {
    const err = new Error(
      'Feature "onboarding_experience_mode" is disabled for this identity',
    );
    err.code = 'FLAG_DISABLED';
    throw err;
  }
  const val = flag.feature_state_value;
  if (!VALID_VARIANTS.has(val)) {
    const err = new Error(
      `Unexpected feature_state_value "${String(val)}" for onboarding_experience_mode`,
    );
    err.code = 'INVALID_VARIANT';
    throw err;
  }
  if (flag.metadata?.experiment?.in_experiment !== true) {
    const err = new Error('Flagsmith did not enroll this identity in a running experiment');
    err.code = 'UNENROLLED';
    throw err;
  }
  return {
    enrolled: true,
    variant: val,
    variantKey:
      flag.variant ||
      (val === 'variant_interactive_runner'
        ? 'variant_interactive_runner'
        : 'control'),
  };
}

/**
 * Accounts for /api/v1/events/ batch responses (both OK and non-OK HTTP status)
 * so rejected events and failed batches are never silently dropped.
 */
export function applyEventBatchResponse(
  state,
  { batchIndex, batchSize, ok, status, data, errorText },
) {
  const rejectedItems = Array.isArray(data?.rejected) ? data.rejected : [];
  const accepted = data?.accepted;
  const complete = Number.isInteger(accepted) &&
    accepted >= 0 && accepted + rejectedItems.length === batchSize;
  if (ok && complete) {
    state.acceptedTotal += accepted;
    state.rejectedTotal += rejectedItems.length;
    if (rejectedItems.length > 0) {
      state.errors.push({
        batchIndex,
        status,
        rejectedCount: rejectedItems.length,
        rejected: rejectedItems.slice(0, 5),
      });
    }
  } else {
    state.rejectedTotal += batchSize;
    const detail = {
      batchIndex,
      status,
      size: batchSize,
      error: ok ? 'Flagsmith did not account for every submitted event' : errorText || `HTTP ${status}`,
    };
    state.failedBatches.push(detail);
    state.errors.push(detail);
  }
  return state;
}

async function evaluateIdentity(flagsmithUrl, devEnvKey, persona) {
  const res = await fetch(`${flagsmithUrl}/api/v1/identities/`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Environment-Key': devEnvKey,
    },
    body: JSON.stringify({
      identifier: persona.id,
      transient: true,
      traits: [{ trait_key: 'persona_type', trait_value: persona.type }],
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    throw new Error(`SDK /api/v1/identities/ failed (${res.status}): ${await res.text()}`);
  }
  const data = await res.json();
  return parseFlagAssignment(data);
}

async function main() {
  const args = process.argv.slice(2);
  const phaseArg = args.find((a) => a.startsWith('--phase='));
  const phase = phaseArg ? phaseArg.split('=')[1] : 'early';
  const asJson = args.includes('--json');

  if (phase !== 'early' && phase !== 'converged') {
    console.error('Usage: simulate-traffic.mjs --phase=early|converged [--json]');
    process.exit(1);
  }

  const env = loadDotEnv();
  const flagsmithUrl = (env.FLAGSMITH_URL || env.FLAGSMITH_API_URL || 'http://localhost:8200').replace(/\/+$/, '');
  const devEnvKey = env.FLAGSMITH_DEV_ENV_KEY;
  const experimentId = env.FLAGSMITH_EXPERIMENT_ID;
  const adminToken = env.FLAGSMITH_ADMIN_TOKEN || env.FLAGSMITH_API_KEY || env.FLAGSMITH_TOKEN;

  if (!devEnvKey) {
    console.error('FLAGSMITH_DEV_ENV_KEY not set. Run `npm run bootstrap` first.');
    process.exit(1);
  }

  const seed = Date.now() & 0xffffff;
  const cohort = buildPersonaCohort(phase, seed);
  const rng = xoshiro128ss(seed + 1000);

  if (!asJson) {
    console.log(`Sending synthetic ${phase} traffic (N=${cohort.length}, seed=${seed}) against ${flagsmithUrl}...`);
  }

  let controlTrials = 0;
  let controlConversions = 0;
  let variantTrials = 0;
  let variantConversions = 0;
  const unenrolled = { count: 0, byReason: {} };
  const assignmentErrors = [];
  const eventQueue = [];

  // Evaluate identities via Flagsmith SDK in small concurrent batches
  const CONCURRENCY = 8;
  for (let i = 0; i < cohort.length; i += CONCURRENCY) {
    const slice = cohort.slice(i, i + CONCURRENCY);
    const evaluated = await Promise.all(
      slice.map(async (persona) => {
        try {
          const assignment = await evaluateIdentity(flagsmithUrl, devEnvKey, persona);
          return { persona, assignment, error: null };
        } catch (err) {
          if (err.code === 'UNENROLLED' || err.code === 'FLAG_DISABLED') {
            return { persona, assignment: null, error: err };
          }
          throw err;
        }
      }),
    );

    const nowMs = Date.now();
    for (const { persona, assignment, error } of evaluated) {
      if (error || !assignment) {
        unenrolled.count++;
        const code = error?.code || 'UNENROLLED';
        unenrolled.byReason[code] = (unenrolled.byReason[code] || 0) + 1;
        if (assignmentErrors.length < 10) {
          assignmentErrors.push({
            identifier: persona.id,
            code,
            error: error?.message || 'Identity not enrolled',
          });
        }
        continue;
      }

      const outcome = sampleOutcome(persona.type, assignment.variant, rng());
      if (assignment.variant === 'control_static_docs') {
        controlTrials++;
        if (outcome.converted) controlConversions++;
      } else {
        variantTrials++;
        if (outcome.converted) variantConversions++;
      }

      eventQueue.push({
        event: '$flag_exposure',
        feature_name: 'onboarding_experience_mode',
        identifier: persona.id,
        timestamp: nowMs - 1,
        value: assignment.variantKey,
        traits: { persona_type: persona.type },
        metadata: { traffic: 'synthetic' },
      });

      if (outcome.converted) {
        eventQueue.push({
          event: 'first_eval_success',
          identifier: persona.id,
          timestamp: nowMs,
          value: outcome.latencyMs,
          traits: { persona_type: persona.type },
          metadata: { traffic: 'synthetic' },
        });
      }
    }
  }

  // Post $flag_exposure & first_eval_success batches to /api/v1/events/
  const batchState = {
    acceptedTotal: 0,
    rejectedTotal: 0,
    failedBatches: [],
    errors: [],
  };
  const BATCH_SIZE = 50;
  for (let i = 0; i < eventQueue.length; i += BATCH_SIZE) {
    const batchIndex = Math.floor(i / BATCH_SIZE);
    const batch = eventQueue.slice(i, i + BATCH_SIZE);
    try {
      const evRes = await fetch(`${flagsmithUrl}/api/v1/events/`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Environment-Key': devEnvKey,
        },
        body: JSON.stringify({ events: batch }),
        signal: AbortSignal.timeout(15000),
      });
      if (evRes.ok) {
        const evData = await evRes.json();
        applyEventBatchResponse(batchState, {
          batchIndex,
          batchSize: batch.length,
          ok: true,
          status: evRes.status,
          data: evData,
        });
        if (Array.isArray(evData?.rejected) && evData.rejected.length > 0) {
          console.error(
            `  /api/v1/events/ batch #${batchIndex} rejected ${evData.rejected.length} events`,
          );
        }
      } else {
        const errText = await evRes.text();
        applyEventBatchResponse(batchState, {
          batchIndex,
          batchSize: batch.length,
          ok: false,
          status: evRes.status,
          errorText: errText,
        });
        console.error(
          `  /api/v1/events/ batch #${batchIndex} failed (${evRes.status}): ${errText}`,
        );
      }
    } catch (err) {
      applyEventBatchResponse(batchState, {
        batchIndex,
        batchSize: batch.length,
        ok: false,
        status: 0,
        errorText: err.message,
      });
      console.error(
        `  /api/v1/events/ batch #${batchIndex} request error: ${err.message}`,
      );
    }
  }

  // Trigger Flagsmith experiment exposures + results refresh
  const refreshStatus = { exposures: 'skipped', results: 'skipped' };
  if (experimentId && experimentId !== '0' && adminToken && eventQueue.length > 0) {
    const headers = {
      'Content-Type': 'application/json',
      Authorization: authHeader(adminToken),
    };
    const expRefresh = await fetch(
      `${flagsmithUrl}/api/v1/environments/${devEnvKey}/experiments/${experimentId}/exposures/refresh/`,
      { method: 'POST', headers, signal: AbortSignal.timeout(10000) },
    );
    refreshStatus.exposures = `${expRefresh.status}`;

    const resRefresh = await fetch(
      `${flagsmithUrl}/api/v1/environments/${devEnvKey}/experiments/${experimentId}/results/refresh/`,
      { method: 'POST', headers, signal: AbortSignal.timeout(10000) },
    );
    refreshStatus.results = `${resRefresh.status}`;
  }

  const bayesian = computeBayesianSummary({
    controlTrials,
    controlConversions,
    variantTrials,
    variantConversions,
  });

  const allErrors = [...assignmentErrors, ...batchState.errors];
  const hasFailures =
    batchState.failedBatches.length > 0 ||
    batchState.rejectedTotal > 0 ||
    (unenrolled.byReason.FLAG_DISABLED || 0) > 0 ||
    controlTrials + variantTrials === 0;

  if (hasFailures) {
    process.exitCode = 1;
  }

  const summary = {
    source: 'model_simulation_queued_to_flagsmith',
    phase,
    seed,
    totalIdentities: cohort.length,
    evaluatedIdentities: controlTrials + variantTrials,
    unenrolled,
    control: { trials: controlTrials, conversions: controlConversions },
    variant: { trials: variantTrials, conversions: variantConversions },
    bayesian,
    events: {
      queued: eventQueue.length,
      accepted: batchState.acceptedTotal,
      rejected: batchState.rejectedTotal,
      failedBatches: batchState.failedBatches.length,
    },
    failedBatches: batchState.failedBatches,
    errors: allErrors,
    refreshStatus,
  };

  if (asJson) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`\nSimulation Summary (${phase}):`);
    console.log(`  Source:   ${summary.source}`);
    console.log(`  Control:  ${controlConversions}/${controlTrials} = ${(bayesian.controlRate * 100).toFixed(1)}%`);
    console.log(`  Variant:  ${variantConversions}/${variantTrials} = ${(bayesian.variantRate * 100).toFixed(1)}%`);
    console.log(`  Lift:     ${(bayesian.lift * 100).toFixed(1)}%`);
    console.log(`  Win Prob: ${(bayesian.winProbability * 100).toFixed(1)}%`);
    console.log(`  95% CI:   [${bayesian.credibleInterval[0].toFixed(4)}, ${bayesian.credibleInterval[1].toFixed(4)}]`);
    console.log(`  Unenrolled: ${unenrolled.count}`);
    console.log(`  Events:   accepted=${batchState.acceptedTotal}, rejected=${batchState.rejectedTotal}, failedBatches=${batchState.failedBatches.length}`);
    console.log(`  Refresh:  exposures=${refreshStatus.exposures}, results=${refreshStatus.results}`);
    if (allErrors.length > 0) {
      console.error(`  Errors (${allErrors.length}):`, JSON.stringify(allErrors));
    }
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((err) => {
    console.error('Simulation failed:', err);
    process.exit(1);
  });
}
