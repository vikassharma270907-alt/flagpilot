export function resolveApiBase(configuredUrl = '') {
  const base = configuredUrl.trim().replace(/\/+$/, '');
  if (!base) return '/api';
  return base.endsWith('/api') ? base : `${base}/api`;
}

const API_BASE = resolveApiBase(import.meta.env?.VITE_API_URL);
const API_TOKEN =
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_FLAGPILOT_TOKEN
    ? import.meta.env.VITE_FLAGPILOT_TOKEN
    : null;

async function request(path, options = {}) {
  const url = `${API_BASE}${path}`;
  const headers = { 'Content-Type': 'application/json', ...options.headers };
  if (API_TOKEN && !headers['Authorization'] && !headers['X-FlagPilot-Token']) {
    headers['X-FlagPilot-Token'] = API_TOKEN;
  }
  const res = await fetch(url, {
    ...options,
    headers,
  });
  const text = await res.text().catch(() => '');
  let parsed = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  if (!res.ok) {
    const message =
      (parsed && typeof parsed === 'object' && (parsed.error || parsed.message)) ||
      (typeof parsed === 'string' && parsed) ||
      res.statusText;
    throw new Error(`API ${res.status}: ${message}`);
  }
  return parsed;
}

export async function fetchHealth() {
  return request('/health');
}

export async function fetchFlagsMatrix() {
  const data = await request('/flags/matrix');
  return normalizeFlagsMatrix(data);
}

export async function runDriftScan(body = { targetDir: 'src/' }) {
  const data = await request('/drift/scan', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return normalizeDriftResults(data);
}

export async function fetchExperimentSummary() {
  return request('/experiments/summary');
}

export async function runExperimentBatchSimulation(phase) {
  return request('/experiments/simulate-batch', {
    method: 'POST',
    body: JSON.stringify({ phase }),
  });
}

export async function runAgentAnalysis(body) {
  return request('/agent/analyze', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function fetchApprovals() {
  const data = await request('/approvals');
  return Array.isArray(data) ? data : data?.proposals || [];
}

export async function fetchAuditLog() {
  const data = await request('/approvals/audit');
  return Array.isArray(data) ? data : [];
}

export async function submitApprovalDecision(id, decision) {
  return request(`/approvals/${encodeURIComponent(id)}/decide`, {
    method: 'POST',
    body: JSON.stringify(decision),
  });
}

export async function fetchSkillAudit() {
  const data = await request('/skill/audit');
  return normalizeSkillAudit(data);
}

export async function runEvaluateSimulate({ identifier, traits = {}, envKey = 'dev' }) {
  return request('/evaluate/simulate', {
    method: 'POST',
    body: JSON.stringify({ identifier, traits, envKey }),
  });
}

// ---------------------------------------------------------------------------
// Response Normalizers (aligns with backend & offline fallback structures)
// ---------------------------------------------------------------------------

export function normalizeFlagsMatrix(data) {
  if (!data) return { rows: [], diff: [], error: null };

  if (Array.isArray(data.flags)) {
    return {
      rows: data.flags.map((f) => ({
        name: f.name,
        dev: { enabled: Boolean(f.dev?.enabled), value: f.dev?.value ?? null },
        prod: { enabled: Boolean(f.prod?.enabled), value: f.prod?.value ?? null },
        parity: f.parity ?? (Boolean(f.dev?.enabled) === Boolean(f.prod?.enabled)),
      })),
      diff: data.diff || [],
      error: data.error || null,
    };
  }

  const devList = Array.isArray(data.dev) ? data.dev : [];
  const prodList = Array.isArray(data.prod) ? data.prod : [];
  const devMap = new Map(devList.map((f) => [f.name, f]));
  const prodMap = new Map(prodList.map((f) => [f.name, f]));
  const names = new Set([...devMap.keys(), ...prodMap.keys()]);

  const rows = [];
  for (const name of names) {
    const dev = devMap.get(name) || null;
    const prod = prodMap.get(name) || null;
    const parity = Boolean(dev && prod && dev.enabled === prod.enabled);
    rows.push({
      name,
      dev: dev ? { enabled: Boolean(dev.enabled), value: dev.value ?? null } : null,
      prod: prod ? { enabled: Boolean(prod.enabled), value: prod.value ?? null } : null,
      parity,
    });
  }

  return {
    rows,
    diff: Array.isArray(data.diff) ? data.diff : [],
    error: data.error || null,
  };
}

export function normalizeDriftResults(data) {
  const rawResults = Array.isArray(data?.results) ? data.results : [];
  const results = rawResults.map((item) => ({
    flagName: item.flagName || item.flag || 'unknown',
    status: item.status || 'healthy',
    file: item.file || null,
    line: item.line ?? null,
    method: item.method || null,
    devEnabled: item.devEnabled ?? null,
    prodEnabled: item.prodEnabled ?? null,
  }));

  const summary = data?.summary || {
    healthy: results.filter((r) => r.status === 'healthy').length,
    orphan_in_code: results.filter((r) => r.status === 'orphan_in_code').length,
    stale_in_flagsmith: results.filter((r) => r.status === 'stale_in_flagsmith').length,
    env_drift: results.filter((r) => r.status === 'env_drift').length,
    missing_fallback: results.filter((r) => r.status === 'missing_fallback').length,
  };

  return { results, summary };
}

export function normalizeSkillAudit(data) {
  if (!data) return null;

  // Handle direct array output from token_audit.py --fixture --json
  if (Array.isArray(data)) {
    return buildAuditFromOperations(data, null);
  }

  // Handle backend { skill, version, tokenComparison, operations, security }
  if (data.tokenComparison) {
    const ops = Array.isArray(data.operations)
      ? buildAuditFromOperations(data.operations, data.security || null, data).operations
      : [];
    return {
      skill: data.skill || 'flagsmith-release-autopilot',
      version: data.version || '1.0.0',
      source: data.source || 'token_audit.py',
      operations: ops,
      tokenComparison: data.tokenComparison,
      security: data.security || null,
    };
  }

  if (Array.isArray(data.operations)) {
    return buildAuditFromOperations(data.operations, data.security || null, data);
  }

  return null;
}

function buildAuditFromOperations(operations, security, meta = {}) {
  let rawTokens = 0;
  let rawBytes = 0;
  let jqTokens = 0;
  let jqBytes = 0;

  const normalizedOps = operations.map((op) => {
    const rTok = op.raw?.tokens_char_div4 ?? op.raw?.tokens ?? 0;
    const rByte = op.raw?.bytes ?? 0;
    const fTok = op.filtered?.tokens_char_div4 ?? op.filtered?.tokens ?? 0;
    const fByte = op.filtered?.bytes ?? 0;
    const redPct =
      op.reduction?.tokens_char_div4_reduction_pct ??
      (rTok > 0 ? Math.round((1 - fTok / rTok) * 1000) / 10 : 0);

    rawTokens += rTok;
    rawBytes += rByte;
    jqTokens += fTok;
    jqBytes += fByte;

    return {
      operation: op.operation || op.name || 'cli_operation',
      command: op.command || '',
      jqFilter: op.jq_filter || op.jqFilter || '',
      rawTokens: rTok,
      rawBytes: rByte,
      filteredTokens: fTok,
      filteredBytes: fByte,
      reductionPct: redPct,
    };
  });

  const totalReduction =
    rawTokens > 0 ? Math.round((1 - jqTokens / rawTokens) * 1000) / 10 : 0;

  return {
    skill: meta.skill || 'flagsmith-release-autopilot',
    version: meta.version || '1.0.0',
    source: meta.source || 'token_audit.py',
    operations: normalizedOps,
    tokenComparison: {
      rawJson: { tokens: rawTokens, bytes: rawBytes },
      jqFiltered: { tokens: jqTokens, bytes: jqBytes },
      reduction: totalReduction,
    },
    security: security || {
      scanner: 'SkillSpector',
      status: 'unavailable',
      passed: false,
      findings: [],
      critical: null,
      high: null,
      medium: null,
      low: null,
    },
  };
}

// ---------------------------------------------------------------------------
// Deterministic Bayesian Beta-Binomial Math (Client Preview + Chart Model)
// ---------------------------------------------------------------------------

export function betaMean(alpha, beta) {
  return alpha / (alpha + beta);
}

export function betaCredibleInterval(alpha, beta, z = 1.96) {
  const mean = betaMean(alpha, beta);
  const variance = (alpha * beta) / ((alpha + beta) ** 2 * (alpha + beta + 1));
  const std = Math.sqrt(variance);
  return {
    lower: Math.max(0, mean - z * std),
    upper: Math.min(1, mean + z * std),
  };
}

function xoshiro128ss(seed) {
  let s = [
    seed | 1,
    (seed >> 8) ^ 0x9e3779b9,
    (seed >> 16) ^ 0x6c62272e,
    (seed >> 24) ^ 0x1b873593,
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

function gammaSample(shape, rng) {
  if (shape < 1) {
    return gammaSample(shape + 1, rng) * Math.pow(Math.max(1e-12, rng()), 1 / shape);
  }
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  while (true) {
    let x;
    let v;
    do {
      let u1 = rng();
      let u2 = rng();
      if (u1 < 1e-12) u1 = 1e-12;
      x = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = rng();
    if (u < 1 - 0.0331 * x * x * x * x) return d * v;
    if (Math.log(Math.max(1e-12, u)) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

function betaSample(alpha, beta, rng) {
  if (alpha <= 0 || beta <= 0) return 0.5;
  const a = gammaSample(alpha, rng);
  const b = gammaSample(beta, rng);
  return a / (a + b);
}

export function bayesianWinProbability(alphaA, betaA, alphaB, betaB, samples = 8000) {
  const rng = xoshiro128ss(424242);
  let wins = 0;
  for (let i = 0; i < samples; i++) {
    const a = betaSample(alphaA, betaA, rng);
    const b = betaSample(alphaB, betaB, rng);
    if (b > a) wins++;
  }
  return wins / samples;
}

export function computeBayesianViewModel({
  controlTrials,
  controlConversions,
  variantTrials,
  variantConversions,
  phase = 'custom',
  source = 'simulated_preview',
}) {
  const alphaC = 1 + controlConversions;
  const betaC = 1 + Math.max(0, controlTrials - controlConversions);
  const alphaV = 1 + variantConversions;
  const betaV = 1 + Math.max(0, variantTrials - variantConversions);

  const controlRate = controlTrials > 0 ? controlConversions / controlTrials : 0;
  const variantRate = variantTrials > 0 ? variantConversions / variantTrials : 0;
  const lift = controlRate > 0 ? ((variantRate - controlRate) / controlRate) * 100 : 0;

  const ciControl = betaCredibleInterval(alphaC, betaC);
  const ciVariant = betaCredibleInterval(alphaV, betaV);

  // Compute credible interval of absolute difference (variant - control) via MC samples
  const rng = xoshiro128ss(98765);
  const diffs = [];
  const relLifts = [];
  const MC = 6000;
  let wins = 0;
  for (let i = 0; i < MC; i++) {
    const c = betaSample(alphaC, betaC, rng);
    const v = betaSample(alphaV, betaV, rng);
    if (v > c) wins++;
    diffs.push((v - c) * 100);
    relLifts.push(c > 0 ? ((v - c) / c) * 100 : 0);
  }
  diffs.sort((a, b) => a - b);
  relLifts.sort((a, b) => a - b);

  const diffCI = {
    lower: diffs[Math.floor(MC * 0.025)],
    upper: diffs[Math.floor(MC * 0.975)],
  };
  const liftCI = {
    lower: relLifts[Math.floor(MC * 0.025)],
    upper: relLifts[Math.floor(MC * 0.975)],
  };
  const winProb = wins / MC;
  const crossesZero = diffCI.lower <= 0 && diffCI.upper >= 0;

  return {
    phase,
    source,
    control: {
      n: controlTrials,
      successes: controlConversions,
      rate: controlRate,
      ci: ciControl,
      alpha: alphaC,
      beta: betaC,
    },
    variant: {
      n: variantTrials,
      successes: variantConversions,
      rate: variantRate,
      ci: ciVariant,
      alpha: alphaV,
      beta: betaV,
    },
    lift,
    liftPercent: Number(lift.toFixed(2)),
    diffCI,
    liftCI,
    winProb,
    winProbability: Number(winProb.toFixed(4)),
    credibleInterval: {
      lower: Number((diffCI.lower / 100).toFixed(4)),
      upper: Number((diffCI.upper / 100).toFixed(4)),
    },
    crossesZero,
    readyToGraduate: !crossesZero && diffCI.lower > 0 && winProb >= 0.95,
  };
}

export function normalizeExperimentMetrics(payload, phaseFallback = 'custom') {
  if (!payload) return null;
  const ctrl = payload.control;
  const variant = payload.variant;
  const ctrlN = ctrl?.n ?? ctrl?.trials ?? ctrl?.total;
  const varN = variant?.n ?? variant?.trials ?? variant?.total;
  const ctrlConv = ctrl?.conversions ?? ctrl?.successes;
  const varConv = variant?.conversions ?? variant?.successes;

  if (
    typeof ctrlN === 'number' &&
    typeof varN === 'number' &&
    typeof ctrlConv === 'number' &&
    typeof varConv === 'number' &&
    ctrlN > 0 &&
    varN > 0
  ) {
    const model = computeBayesianViewModel({
      controlTrials: ctrlN,
      controlConversions: ctrlConv,
      variantTrials: varN,
      variantConversions: varConv,
      phase: payload.phase || phaseFallback,
      source: payload.source || 'simulated_preview',
    });
    model.warehouseRefreshing = Boolean(payload.warehouseRefreshing);
    model.note = payload.note || null;
    if (typeof payload.liftPercent === 'number') {
      model.liftPercent = payload.liftPercent;
    }
    if (typeof payload.winProbability === 'number' && payload.credibleInterval) {
      model.winProb = payload.winProbability;
      model.winProbability = payload.winProbability;
      model.credibleInterval = payload.credibleInterval;
      model.diffCI = {
        lower: payload.credibleInterval.lower * 100,
        upper: payload.credibleInterval.upper * 100,
      };
      model.crossesZero =
        payload.credibleInterval.lower <= 0 && payload.credibleInterval.upper >= 0;
      model.readyToGraduate =
        !model.crossesZero &&
        payload.credibleInterval.lower > 0 &&
        payload.winProbability >= 0.95;
    }
    return model;
  }

  return null;
}

export function simulateExperiment(phaseOrControlN = 'early', maybeVariantN) {
  if (phaseOrControlN === 'early') {
    // N=40 (20 control, 20 variant) -> ~30% vs ~45%, CI crosses zero
    return computeBayesianViewModel({
      controlTrials: 20,
      controlConversions: 6,
      variantTrials: 20,
      variantConversions: 9,
      phase: 'early',
      source: 'simulated_preview',
    });
  }
  if (phaseOrControlN === 'converged') {
    // N=400 (200 control, 200 variant) -> 31% vs 48%, >99% win probability, CI > 0
    return computeBayesianViewModel({
      controlTrials: 200,
      controlConversions: 62,
      variantTrials: 200,
      variantConversions: 96,
      phase: 'converged',
      source: 'simulated_preview',
    });
  }

  const nControl = Number(phaseOrControlN) || 20;
  const nVariant = Number(maybeVariantN) || nControl;
  const controlConversions = Math.round(nControl * 0.31);
  const variantConversions = Math.round(nVariant * 0.48);
  return computeBayesianViewModel({
    controlTrials: nControl,
    controlConversions,
    variantTrials: nVariant,
    variantConversions,
    phase: nControl + nVariant >= 200 ? 'converged' : 'early',
    source: 'simulated_preview',
  });
}
