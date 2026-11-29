// tests/server.test.mjs — Comprehensive tests for FlagPilot backend engine
// Uses node:test + node:assert/strict
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

async function fetchLocal(app, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: urlPath,
          method,
          headers: { 'Content-Type': 'application/json' },
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString();
            let parsed;
            try {
              parsed = JSON.parse(raw);
            } catch {
              parsed = raw;
            }
            server.close(() => resolve({ status: res.statusCode, body: parsed, headers: res.headers }));
          });
        }
      );
      req.on('error', (err) => server.close(() => reject(err)));
      if (body !== undefined) {
        req.write(typeof body === 'string' ? body : JSON.stringify(body));
      }
      req.end();
    });
  });
}

// ─────────────────────────────────────────────────────────
// 1. Drift Scanner Tests
// ─────────────────────────────────────────────────────────
describe('drift-scanner', async () => {
  const { scanForReferences, classifyDrift, scanDirectory } = await import('../server/drift-scanner.mjs');

  it('detects all Flagsmith SDK call variants and fallback presence', () => {
    const code = `
import flagsmith from 'flagsmith';
const val = flagsmith.getValue('checkout_instant_retry');
const safe = flagsmith.getValue('safe_flag', 'default_val');
if (flagsmith.hasFeature('ai_diff_preview')) { doStuff(); }
const exp = flagsmith.getExperimentFlag('onboarding_experience_mode') || 'control';
const hookExp = useExperiment('hook_exp');
const flags = useFlags(['flag_a', 'flag_b']);
flagsmith.trackExposureEvent('onboarding_experience_mode', { variant: exp });
`;
    const refs = scanForReferences(code, 'src/sample.jsx');
    const names = refs.map((r) => r.flagName);
    for (const expected of [
      'checkout_instant_retry',
      'safe_flag',
      'ai_diff_preview',
      'onboarding_experience_mode',
      'hook_exp',
      'flag_a',
      'flag_b',
    ]) {
      assert.ok(names.includes(expected), `missing flag ${expected}`);
    }

    const noFallback = refs.find((r) => r.flagName === 'checkout_instant_retry');
    assert.equal(noFallback.hasFallback, false);
    const withArgFallback = refs.find((r) => r.flagName === 'safe_flag');
    assert.equal(withArgFallback.hasFallback, true);
    const withOrFallback = refs.find((r) => r.flagName === 'onboarding_experience_mode' && r.method === 'getExperimentFlag');
    assert.equal(withOrFallback.hasFallback, true);
  });

  it('rejects path traversal with ".." and outside workspace', async () => {
    await assert.rejects(
      () => scanDirectory('../../../etc', ROOT),
      (err) => err.message.toLowerCase().includes('traversal')
    );
    await assert.rejects(
      () => scanDirectory('..\\outside', ROOT),
      (err) => err.message.toLowerCase().includes('traversal')
    );
  });

  it('classifies healthy, orphan_in_code, stale_in_flagsmith, env_drift, and missing_fallback', () => {
    const codeRefs = [
      { flagName: 'checkout_instant_retry', file: 'src/a.js', line: 10, method: 'hasFeature', hasFallback: true },
      { flagName: 'deleted_flag', file: 'src/b.js', line: 5, method: 'getValue', hasFallback: false },
      { flagName: 'ai_diff_preview', file: 'src/c.js', line: 20, method: 'getValue', hasFallback: true },
      { flagName: 'unprotected_config', file: 'src/d.js', line: 33, method: 'getValue', hasFallback: false },
    ];
    const devFlags = [
      { name: 'checkout_instant_retry', enabled: true },
      { name: 'ai_diff_preview', enabled: true },
      { name: 'unprotected_config', enabled: true },
      { name: 'stale_in_flagsmith', enabled: false },
    ];
    const prodFlags = [
      { name: 'checkout_instant_retry', enabled: true },
      { name: 'ai_diff_preview', enabled: false },
      { name: 'unprotected_config', enabled: true },
      { name: 'stale_in_flagsmith', enabled: false },
    ];

    const result = classifyDrift(codeRefs, devFlags, prodFlags);
    assert.equal(result.find((r) => r.flagName === 'checkout_instant_retry')?.status, 'healthy');
    assert.equal(result.find((r) => r.flagName === 'deleted_flag')?.status, 'orphan_in_code');
    assert.equal(result.find((r) => r.flagName === 'stale_in_flagsmith')?.status, 'stale_in_flagsmith');
    assert.equal(result.find((r) => r.flagName === 'ai_diff_preview')?.status, 'env_drift');
    assert.equal(result.find((r) => r.flagName === 'unprotected_config')?.status, 'missing_fallback');
    assert.equal(result.find((r) => r.flagName === 'unprotected_config')?.flag, 'unprotected_config');
  });

  it('scans workspace src/ directory for real SDK references', async () => {
    const refs = await scanDirectory('src/', ROOT);
    assert.ok(Array.isArray(refs));
    assert.ok(refs.some((r) => r.flagName === 'onboarding_experience_mode' && r.line > 0));
  });
});

// ─────────────────────────────────────────────────────────
// 2. Bayesian Safety Gate & Agent Analyzer Tests
// ─────────────────────────────────────────────────────────
describe('bayesian-safety-gate-and-analyzer', async () => {
  const { computeBayesianMetrics, createAgentAnalyzer } = await import('../server/agent-analyzer.mjs');
  const { createApprovalEngine } = await import('../server/approval-engine.mjs');
  const driftScanner = await import('../server/drift-scanner.mjs');

  let tempDir;
  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flagpilot-agent-'));
  });
  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('blocks graduation math when interval crosses zero (early/noisy data)', () => {
    const result = computeBayesianMetrics({
      control: { conversions: 6, total: 20 },
      variant: { conversions: 9, total: 20 },
    });
    assert.ok(result.credibleInterval.lower <= 0, `expected lower <= 0, got ${result.credibleInterval.lower}`);
    assert.ok(result.winProbability < 0.95, `expected winProb < 0.95, got ${result.winProbability}`);
    assert.equal(result.converged, false);
  });

  it('allows graduation math when converged with strong signal', () => {
    const result = computeBayesianMetrics({
      control: { conversions: 62, total: 200 },
      variant: { conversions: 96, total: 200 },
    });
    assert.ok(result.credibleInterval.lower > 0, `expected lower > 0, got ${result.credibleInterval.lower}`);
    assert.ok(result.winProbability >= 0.95, `expected winProb >= 0.95, got ${result.winProbability}`);
    assert.equal(result.converged, true);
  });

  it('refuses to enqueue rollout when Bayesian gate blocks noisy experiment', async () => {
    let mutated = false;
    const engine = createApprovalEngine(tempDir, {
      executor: async () => {
        mutated = true;
      },
    });

    const analyzer = createAgentAnalyzer({
      flagsmithClient: {
        getExperimentSummary: async () => ({
          source: 'simulated_preview',
          metrics: computeBayesianMetrics({
            control: { conversions: 6, total: 20 },
            variant: { conversions: 8, total: 20 },
          }),
        }),
        getFlagsMatrix: async () => ({ flags: [], dev: [], prod: [], diff: [] }),
      },
      driftScanner,
      approvalEngine: engine,
      workspaceRoot: ROOT,
    });

    const outcome = await analyzer.analyze('graduate_experiment', {});
    assert.equal(outcome.blockedBySafetyGate, true);
    assert.equal(outcome.proposal, null);
    assert.equal(engine.getProposals().length, 0);
    assert.equal(mutated, false);
  });

  it('creates PENDING graduation proposal when converged without mutating Flagsmith', async () => {
    let mutated = false;
    const engine = createApprovalEngine(tempDir, {
      executor: async () => {
        mutated = true;
      },
    });

    const analyzer = createAgentAnalyzer({
      flagsmithClient: {
        getExperimentSummary: async () => ({
          source: 'live',
          metrics: computeBayesianMetrics({
            control: { conversions: 62, total: 200 },
            variant: { conversions: 96, total: 200 },
          }),
        }),
        getFlagsMatrix: async () => ({
          flags: [{ name: 'onboarding_experience_mode', dev: { enabled: true, value: 'control_static_docs' }, prod: { enabled: true, value: 'control_static_docs' }, parity: true }],
          dev: [{ name: 'onboarding_experience_mode', enabled: true }],
          prod: [{ name: 'onboarding_experience_mode', enabled: true }],
          diff: [],
        }),
      },
      driftScanner,
      approvalEngine: engine,
      workspaceRoot: ROOT,
    });

    const outcome = await analyzer.analyze('graduate_experiment', {});
    assert.equal(outcome.blockedBySafetyGate, false);
    assert.equal(outcome.proposal.status, 'PENDING');
    assert.ok(outcome.proposal.command.includes('flagsmith flag update onboarding_experience_mode'));
    assert.ok(outcome.proposal.rollbackCommand.includes('control_static_docs'));
    assert.ok(outcome.removalDiff.includes('control_static_docs'));
    assert.equal(mutated, false);
  });

  it('incident_killswitch identifies flag, blast radius, markdown, and creates PENDING proposal only', async () => {
    let mutated = false;
    const engine = createApprovalEngine(tempDir, {
      executor: async () => {
        mutated = true;
      },
    });

    const analyzer = createAgentAnalyzer({
      flagsmithClient: {
        getFlagsMatrix: async () => ({
          flags: [],
          dev: [{ name: 'checkout_instant_retry', enabled: true }],
          prod: [{ name: 'checkout_instant_retry', enabled: true }],
          diff: [],
        }),
      },
      driftScanner,
      approvalEngine: engine,
      workspaceRoot: ROOT,
    });

    const outcome = await analyzer.analyze('incident_killswitch', {
      errorTrace: 'Error in checkout_retry timeout at POST /api/checkout',
    });
    assert.equal(outcome.matchedFlag, 'checkout_instant_retry');
    assert.equal(outcome.proposal.status, 'PENDING');
    assert.ok(outcome.proposal.command.includes('flagsmith flag disable checkout_instant_retry'));
    assert.ok(outcome.proposal.rollbackCommand.includes('flagsmith flag enable checkout_instant_retry'));
    assert.ok(outcome.githubIssueMarkdown.includes('checkout_instant_retry'));
    assert.equal(mutated, false);
  });
});

// ─────────────────────────────────────────────────────────
// 3. Approval Engine Tests (Human-in-the-Loop Gate)
// ─────────────────────────────────────────────────────────
describe('approval-engine', async () => {
  const { createApprovalEngine } = await import('../server/approval-engine.mjs');

  let tempDir;
  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flagpilot-appr-'));
  });
  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('auto-creates data directory and stores PENDING proposal', () => {
    const nestedDir = path.join(tempDir, 'nested-data');
    const engine = createApprovalEngine(nestedDir);
    const proposal = engine.createProposal({
      action: 'graduate_experiment',
      command: 'flagsmith flag enable onboarding_experience_mode',
      rollbackCommand: 'flagsmith flag disable onboarding_experience_mode',
      analysis: { summary: 'Converged' },
    });
    assert.equal(proposal.status, 'PENDING');
    assert.ok(fs.existsSync(path.join(nestedDir, 'approvals.json')));
    assert.ok(fs.existsSync(path.join(nestedDir, 'audit-log.json')));
  });

  it('NEVER executes mutation without explicit approve decision', async () => {
    let mutated = false;
    const engine = createApprovalEngine(tempDir, {
      executor: async () => {
        mutated = true;
      },
    });
    const proposal = engine.createProposal({
      action: 'graduate_experiment',
      command: 'flagsmith flag enable foo',
      rollbackCommand: 'flagsmith flag disable foo',
      analysis: {},
    });

    await assert.rejects(
      () => engine.decideApproval(proposal.id, 'execute', 'admin'),
      (err) => err.message.includes('Invalid decision')
    );
    assert.equal(mutated, false);
  });

  it('executes mutation ONLY inside decideApproval(..., "approve", reviewer) when PENDING', async () => {
    let execCount = 0;
    const engine = createApprovalEngine(tempDir, {
      executor: async (prop) => {
        execCount += 1;
        return { toggled: prop.action };
      },
    });
    const proposal = engine.createProposal({
      action: 'incident_killswitch',
      command: 'flagsmith flag disable checkout_instant_retry',
      rollbackCommand: 'flagsmith flag enable checkout_instant_retry',
      analysis: {},
    });

    assert.equal(execCount, 0);
    const decided = await engine.decideApproval(proposal.id, 'approve', 'oncall-eng');
    assert.equal(decided.status, 'EXECUTED');
    assert.equal(execCount, 1);

    // Second decision must be blocked since no longer PENDING
    await assert.rejects(
      () => engine.decideApproval(proposal.id, 'approve', 'oncall-eng'),
      (err) => err.message.includes('not PENDING')
    );
    assert.equal(execCount, 1);
  });

  it('reject leaves Flagsmith untouched, records reason, and writes append-only audit log', async () => {
    let mutated = false;
    const engine = createApprovalEngine(tempDir, {
      executor: async () => {
        mutated = true;
      },
    });
    const proposal = engine.createProposal({
      action: 'incident_killswitch',
      command: 'flagsmith flag disable checkout_instant_retry',
      rollbackCommand: 'flagsmith flag enable checkout_instant_retry',
      analysis: {},
    });

    const rejected = await engine.decideApproval(proposal.id, 'reject', 'security-lead', 'Blast radius too high');
    assert.equal(rejected.status, 'REJECTED');
    assert.equal(rejected.reviewerReason, 'Blast radius too high');
    assert.equal(mutated, false);

    const audit = engine.getAuditLog();
    assert.equal(audit.length, 2);
    assert.equal(audit[0].event, 'PROPOSAL_CREATED');
    assert.equal(audit[1].event, 'PROPOSAL_REJECTED');
    assert.equal(audit[1].reason, 'Blast radius too high');
  });
});

// ─────────────────────────────────────────────────────────
// 4. HTTP Endpoints via createApp (Mocked & End-to-End)
// ─────────────────────────────────────────────────────────
describe('http-endpoints', async () => {
  const { createApp } = await import('../server/index.mjs');

  let tempDir;
  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flagpilot-http-'));
  });
  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function buildMockFlagsmithClient() {
    const calls = { toggled: [], rolledOut: [] };
    return {
      calls,
      getHealth: async () => ({
        status: 'ok',
        flagsmithUrl: 'http://localhost:8200',
        devEnvKey: 'test-dev-key',
        prodEnvKey: 'test-prod-key',
        cliAvailable: true,
      }),
      getFlagsMatrix: async () => ({
        flags: [
          { name: 'ai_diff_preview', dev: { enabled: true, value: 'true' }, prod: { enabled: false, value: 'false' }, parity: false },
        ],
        dev: [{ name: 'ai_diff_preview', enabled: true }, { name: 'checkout_instant_retry', enabled: true }],
        prod: [{ name: 'ai_diff_preview', enabled: false }, { name: 'checkout_instant_retry', enabled: true }],
        diff: [{ name: 'ai_diff_preview', devEnabled: true, prodEnabled: false }],
      }),
      evaluateIdentity: async (identifier, traits) => ({
        identifier,
        identity: identifier,
        traits,
        flags: [{ name: 'ai_diff_preview', flag: 'ai_diff_preview', enabled: true, value: 'true' }],
        evaluations: [{ name: 'ai_diff_preview', flag: 'ai_diff_preview', enabled: true, value: 'true' }],
      }),
      getExperimentSummary: async () => ({
        experiment: { name: 'Quickstart Sandbox vs Static Docs' },
        metrics: { winProbability: 0.99, credibleInterval: { lower: 0.08, upper: 0.25 }, source: 'live' },
        source: 'live',
      }),
      toggleFlag: async (envKey, feature, enabled) => {
        calls.toggled.push({ envKey, feature, enabled });
        return { ok: true };
      },
      rolloutExperiment: async (expId, payload) => {
        calls.rolledOut.push({ expId, payload });
        return { ok: true };
      },
    };
  }

  it('serves health, matrix, drift scan (with traversal block), and evaluate simulation', async () => {
    const client = buildMockFlagsmithClient();
    const app = createApp({ flagsmithClient: client, dataDir: tempDir, workspaceRoot: ROOT });

    const health = await fetchLocal(app, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.status, 'ok');

    const matrix = await fetchLocal(app, 'GET', '/api/flags/matrix');
    assert.equal(matrix.status, 200);
    assert.ok(Array.isArray(matrix.body.flags));

    const badScan = await fetchLocal(app, 'POST', '/api/drift/scan', { targetDir: '../../etc' });
    assert.equal(badScan.status, 400);

    const goodScan = await fetchLocal(app, 'POST', '/api/drift/scan', { targetDir: 'src/' });
    assert.equal(goodScan.status, 200);
    assert.ok(Array.isArray(goodScan.body.results));

    const badEval = await fetchLocal(app, 'POST', '/api/evaluate/simulate', {});
    assert.equal(badEval.status, 400);

    const goodEval = await fetchLocal(app, 'POST', '/api/evaluate/simulate', {
      identity: 'user-123',
      traits: { plan: 'pro' },
    });
    assert.equal(goodEval.status, 200);
    assert.equal(goodEval.body.identifier, 'user-123');
  });

  it('supports experiment summary and simulate-batch (early vs converged)', async () => {
    const client = buildMockFlagsmithClient();
    const app = createApp({ flagsmithClient: client, dataDir: tempDir, workspaceRoot: ROOT });

    const summary = await fetchLocal(app, 'GET', '/api/experiments/summary');
    assert.equal(summary.status, 200);
    assert.ok(summary.body.experiment);

    const badBatch = await fetchLocal(app, 'POST', '/api/experiments/simulate-batch', { phase: 'invalid' });
    assert.equal(badBatch.status, 400);

    const early = await fetchLocal(app, 'POST', '/api/experiments/simulate-batch', { phase: 'early' });
    assert.equal(early.status, 200);
    assert.equal(early.body.totalSamples, 40);
    assert.equal(early.body.converged, false);

    const converged = await fetchLocal(app, 'POST', '/api/experiments/simulate-batch', { phase: 'converged' });
    assert.equal(converged.status, 200);
    assert.equal(converged.body.totalSamples, 400);
    assert.ok(converged.body.winProbability >= 0.95);
    assert.ok(converged.body.credibleInterval.lower > 0);
  });

  it('enforces human approval gate across /api/agent/analyze and /api/approvals/:id/decide', async () => {
    const client = buildMockFlagsmithClient();
    const app = createApp({ flagsmithClient: client, dataDir: tempDir, workspaceRoot: ROOT });

    const invalid = await fetchLocal(app, 'POST', '/api/agent/analyze', { workflow: 'unknown' });
    assert.equal(invalid.status, 400);

    // Analyze incident -> creates PENDING proposal, zero mutations
    const analyzeRes = await fetchLocal(app, 'POST', '/api/agent/analyze', {
      action: 'incident_killswitch',
      trace: 'checkout_retry timeout',
    });
    assert.equal(analyzeRes.status, 200);
    assert.equal(analyzeRes.body.proposal.status, 'PENDING');
    assert.equal(analyzeRes.body.approval.status, 'pending');
    assert.equal(client.calls.toggled.length, 0);

    const proposalId = analyzeRes.body.proposal.id;
    const listRes = await fetchLocal(app, 'GET', '/api/approvals');
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.length, 1);

    const badDecide = await fetchLocal(app, 'POST', `/api/approvals/${proposalId}/decide`, { decision: 'execute' });
    assert.equal(badDecide.status, 400);
    assert.equal(client.calls.toggled.length, 0);

    // Approve -> executes mutation inside decideApproval
    const approveRes = await fetchLocal(app, 'POST', `/api/approvals/${proposalId}/decide`, {
      decision: 'approved',
      reviewer: 'sre-lead',
    });
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.body.status, 'EXECUTED');
    assert.equal(client.calls.toggled.length, 1);
    assert.equal(client.calls.toggled[0].feature, 'checkout_instant_retry');
    assert.equal(client.calls.toggled[0].enabled, false);

    const auditRes = await fetchLocal(app, 'GET', '/api/approvals/audit');
    assert.equal(auditRes.status, 200);
    assert.ok(auditRes.body.length >= 3);
  });

  it('enforces Bayesian gate + human approval gate on graduate_experiment over HTTP', async () => {
    const client = buildMockFlagsmithClient();
    client.getExperimentSummary = async () => ({ source: 'simulated_preview', metrics: null });
    const app = createApp({ flagsmithClient: client, dataDir: tempDir, workspaceRoot: ROOT });

    // Early batch -> blocked by Bayesian gate
    await fetchLocal(app, 'POST', '/api/experiments/simulate-batch', { phase: 'early' });
    const blockedRes = await fetchLocal(app, 'POST', '/api/agent/analyze', {
      action: 'graduate_experiment',
      experiment: 'onboarding_experience_mode',
    });
    assert.equal(blockedRes.status, 200);
    assert.equal(blockedRes.body.blockedBySafetyGate, true);
    assert.equal(blockedRes.body.proposal, null);
    assert.equal(client.calls.rolledOut.length, 0);

    // Converged batch -> creates PENDING proposal, still zero Flagsmith mutations
    await fetchLocal(app, 'POST', '/api/experiments/simulate-batch', { phase: 'converged' });
    const readyRes = await fetchLocal(app, 'POST', '/api/agent/analyze', {
      action: 'graduate_experiment',
      experiment: 'onboarding_experience_mode',
    });
    assert.equal(readyRes.status, 200);
    assert.equal(readyRes.body.blockedBySafetyGate, false);
    assert.equal(readyRes.body.proposal.status, 'PENDING');
    assert.equal(client.calls.rolledOut.length, 0);

    // Rejecting first proposal leaves Flagsmith untouched
    const rejectRes = await fetchLocal(app, 'POST', `/api/approvals/${readyRes.body.proposal.id}/decide`, {
      decision: 'rejected',
      reviewer: 'release-mgr',
      reason: 'Hold until Monday deploy window',
    });
    assert.equal(rejectRes.status, 200);
    assert.equal(rejectRes.body.status, 'REJECTED');
    assert.equal(client.calls.rolledOut.length, 0);
  });

  it('serves /api/skill/audit with real token_audit.py >85% reduction metrics', async () => {
    const client = buildMockFlagsmithClient();
    const app = createApp({
      flagsmithClient: client,
      dataDir: tempDir,
      workspaceRoot: ROOT,
      skipSkillspector: true,
    });

    const auditRes = await fetchLocal(app, 'GET', '/api/skill/audit');
    assert.equal(auditRes.status, 200);
    assert.equal(auditRes.body.skill, 'flagsmith-release-autopilot');
    assert.ok(auditRes.body.tokenComparison);
    assert.ok(auditRes.body.tokenComparison.reduction > 85, `expected >85% reduction, got ${auditRes.body.tokenComparison.reduction}`);
    assert.ok(Array.isArray(auditRes.body.operations));
    assert.equal(auditRes.body.operations.length, 4);
    assert.ok(auditRes.body.security);
  });
});
