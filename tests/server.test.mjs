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
    assert.ok(outcome.proposal.command.includes('--weight variant_interactive_runner=100'));
    assert.ok(outcome.proposal.command.includes('--yes'));
    assert.ok(outcome.proposal.rollbackCommand.includes('control_static_docs'));
    assert.ok(outcome.proposal.rollbackCommand.includes('--weight variant_interactive_runner=0'));
    assert.ok(!outcome.proposal.command.includes('control='));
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
    const prodEnvKey = 'mock-secret-prod-environment';
    client.getConfig = () => ({ prodEnvKey });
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
    assert.ok(auditRes.body.some(entry => entry.command?.includes('<PROD_ENV_KEY>')));
    assert.ok(!JSON.stringify(auditRes.body).includes(prodEnvKey));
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

    const previewApproval = await fetchLocal(app, 'POST', `/api/approvals/${readyRes.body.proposal.id}/decide`, {
      decision: 'approve',
      reviewer: 'release-mgr',
    });
    assert.equal(previewApproval.status, 409);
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

  it('keeps caller-provided and cross-feature results out of live approvals', async () => {
    const client = buildMockFlagsmithClient();
    const app = createApp({ flagsmithClient: client, dataDir: tempDir, workspaceRoot: ROOT });
    for (const input of [
      { metrics: { source: 'live', winProbability: 0.99, credibleInterval: { lower: 0.08, upper: 0.25 }, liftPercent: 30 } },
      { experiment: 'some_other_flag' },
      { winningVariant: 'untested_variant' },
    ]) {
      const analysis = await fetchLocal(app, 'POST', '/api/agent/analyze', {
        workflow: 'graduate_experiment', ...input,
      });
      assert.equal(analysis.status, 200);
      assert.equal(analysis.body.proposal.metadata.previewOnly, true);
      const approval = await fetchLocal(app, 'POST', `/api/approvals/${analysis.body.proposal.id}/decide`, {
        decision: 'approve', reviewer: 'release-mgr',
      });
      assert.equal(approval.status, 409);
    }
    assert.equal(client.calls.rolledOut.length, 0);
  });

  it('requires valid current warehouse results at analysis and execution time', async () => {
    const client = buildMockFlagsmithClient();
    let lower = NaN;
    client.getExperimentSummary = async () => ({
      source: 'live',
      metrics: { source: 'live', winProbability: 0.99, credibleInterval: { lower, upper: 0.25 }, liftPercent: 30 },
    });
    const app = createApp({ flagsmithClient: client, dataDir: tempDir, workspaceRoot: ROOT });
    const analyze = () => fetchLocal(app, 'POST', '/api/agent/analyze', { workflow: 'graduate_experiment' });
    const approve = id => fetchLocal(app, 'POST', `/api/approvals/${id}/decide`, {
      decision: 'approve', reviewer: 'release-mgr',
    });

    assert.equal((await analyze()).body.blockedBySafetyGate, true);
    lower = 0.08;
    const staleProposal = (await analyze()).body.proposal;
    assert.equal(staleProposal.metadata.previewOnly, false);
    lower = -0.01;
    assert.equal((await approve(staleProposal.id)).body.status, 'FAILED');
    assert.equal(client.calls.rolledOut.length, 0);

    lower = 0.08;
    const currentProposal = (await analyze()).body.proposal;
    assert.equal((await approve(currentProposal.id)).body.status, 'EXECUTED');
    assert.equal((await approve(currentProposal.id)).status, 409);
    assert.equal(client.calls.rolledOut.length, 1);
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

// ─────────────────────────────────────────────────────────
// 5. Flagsmith Auth, CLI Env & v2.295.2 Experiment Schema Tests
// ─────────────────────────────────────────────────────────
describe('flagsmith-client-auth-and-v2-schema', async () => {
  const {
    buildAuthHeader,
    buildCliEnv,
    getHostScopedApiKeyEnvName,
    apiGet,
    parseExperimentResultsPayload,
    parseExperimentExposuresPayload,
    getExperimentSummary,
    buildRolloutCliArgs,
    buildRolloutPatchPayload,
    rolloutExperiment,
  } = await import('../server/flagsmith-client.mjs');

  it('uses Token for 40-char hex user tokens and Api-Key for Master API Keys', () => {
    const hexToken = 'a'.repeat(40);
    assert.equal(buildAuthHeader(hexToken), `Token ${hexToken}`);
    assert.equal(buildAuthHeader('org_key_prefix.secret_part_123'), 'Api-Key org_key_prefix.secret_part_123');
    assert.equal(buildAuthHeader('Api-Key already_prefixed'), 'Api-Key already_prefixed');
    assert.equal(buildAuthHeader(''), '');
  });

  it('sends Api-Key for Master API Key and Token for 40-char hex token in adminRequest', async () => {
    const seenHeaders = [];
    const server = http.createServer((req, res) => {
      seenHeaders.push(req.headers.authorization);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    const prevUrl = process.env.FLAGSMITH_URL;
    const prevTok = process.env.FLAGSMITH_ADMIN_TOKEN;
    try {
      process.env.FLAGSMITH_URL = `http://127.0.0.1:${port}`;
      process.env.FLAGSMITH_ADMIN_TOKEN = 'org_master_prefix.secret_xyz';
      await apiGet('organisations/');

      process.env.FLAGSMITH_ADMIN_TOKEN = 'b'.repeat(40);
      await apiGet('organisations/');

      assert.equal(seenHeaders[0], 'Api-Key org_master_prefix.secret_xyz');
      assert.equal(seenHeaders[1], `Token ${'b'.repeat(40)}`);
    } finally {
      server.close();
      if (prevUrl === undefined) delete process.env.FLAGSMITH_URL;
      else process.env.FLAGSMITH_URL = prevUrl;
      if (prevTok === undefined) delete process.env.FLAGSMITH_ADMIN_TOKEN;
      else process.env.FLAGSMITH_ADMIN_TOKEN = prevTok;
    }
  });

  it('computes host-scoped CLI v2 env vars matching flagsmith.exe conventions', () => {
    assert.equal(getHostScopedApiKeyEnvName('http://localhost:8200'), 'FLAGSMITH_API_KEY_localhost_8200');
    assert.equal(getHostScopedApiKeyEnvName('http://127.0.0.1:8200'), 'FLAGSMITH_API_KEY_127_0_0_1_8200');
    assert.equal(getHostScopedApiKeyEnvName('http://my-host-1.local:8200'), 'FLAGSMITH_API_KEY_my__host__1_local_8200');
    assert.equal(getHostScopedApiKeyEnvName('https://api.flagsmith.com'), 'FLAGSMITH_API_KEY');
  });

  it('populates FLAGSMITH_API_KEY, host-scoped key, FLAGSMITH_TOKEN, and FLAGSMITH_SDK_API_URL without /api/v1', () => {
    const env = buildCliEnv(
      {
        flagsmithUrl: 'http://localhost:8200',
        adminToken: 'master.secret',
        projectId: '12',
      },
      {}
    );
    assert.equal(env.FLAGSMITH_API_KEY, 'master.secret');
    assert.equal(env.FLAGSMITH_API_KEY_localhost_8200, 'master.secret');
    assert.equal(env.FLAGSMITH_TOKEN, 'master.secret');
    assert.equal(env.FLAGSMITH_API_URL, 'http://localhost:8200');
    assert.equal(env.FLAGSMITH_SDK_API_URL, 'http://localhost:8200');
    assert.equal(env.FLAGSMITH_PROJECT, '12');

    const hexToken = 'c'.repeat(40);
    const hexEnv = buildCliEnv(
      { flagsmithUrl: 'http://localhost:8200', adminToken: hexToken },
      { FLAGSMITH_API_KEY: 'stale' }
    );
    assert.equal(hexEnv.FLAGSMITH_ACCESS_TOKEN_localhost_8200, hexToken);
    assert.equal(hexEnv.FLAGSMITH_API_KEY, undefined);
  });

  it('parses real Flagsmith v2.295.2 results.payload.metrics[0] and exposures.payload.timeseries.points', () => {
    const liveResults = {
      results: {
        is_final: false,
        payload: {
          metrics: [
            {
              variants: {
                control: { n: 197, sum: 56, sum_squares: 56 },
                variant_interactive_runner: { n: 203, sum: 101, sum_squares: 101 },
              },
              inference: {
                variant_interactive_runner: {
                  lift: 0.75026,
                  ci_low: 0.292,
                  ci_high: 1.2085,
                  chance_to_win: 0.99933,
                },
              },
            },
          ],
        },
      },
    };
    const liveExposures = {
      exposures: {
        payload: {
          timeseries: {
            points: [
              { bucket: '2026-11-29T13:00:00+00:00', new_identities: { control: 197, variant_interactive_runner: 203 } },
            ],
          },
        },
      },
    };

    const parsed = parseExperimentResultsPayload(liveResults);
    assert.equal(parsed.controlTotal, 197);
    assert.equal(parsed.controlConversions, 56);
    assert.equal(parsed.variantTotal, 203);
    assert.equal(parsed.variantConversions, 101);
    assert.equal(parsed.inference.chance_to_win, 0.99933);

    const emptyWarehouse = parseExperimentResultsPayload({
      results: {
        payload: {
          metrics: [{ variants: { control: { n: 0, sum: 0 }, variant_interactive_runner: { n: 0, sum: 0 } } }],
        },
      },
    });
    assert.equal(emptyWarehouse, null);

    const exp = parseExperimentExposuresPayload(liveExposures);
    assert.equal(exp.total, 400);
    assert.equal(exp.byVariant.control, 197);
    assert.equal(exp.byVariant.variant_interactive_runner, 203);
  });

  it('builds safe rollout CLI args and REST PATCH payloads without nonexistent MV control keys', () => {
    const mvVariants = [{ id: 1, key: 'variant_interactive_runner', value: 'variant_interactive_runner' }];
    const winArgs = buildRolloutCliArgs({
      featureName: 'onboarding_experience_mode',
      winningVariant: 'variant_interactive_runner',
      targetEnvKey: 'prod_key',
      flagsmithUrl: 'http://localhost:8200',
      variants: mvVariants,
    });
    assert.ok(winArgs.includes('--weight'));
    assert.ok(winArgs.includes('variant_interactive_runner=100'));
    assert.ok(winArgs.includes('--yes'));
    assert.ok(!winArgs.some((a) => a.startsWith('control=')));
    assert.ok(!winArgs.some((a) => a.startsWith('control_static_docs=')));

    const rollbackArgs = buildRolloutCliArgs({
      featureName: 'onboarding_experience_mode',
      winningVariant: 'control_static_docs',
      targetEnvKey: 'prod_key',
      flagsmithUrl: 'http://localhost:8200',
      variants: mvVariants,
    });
    assert.ok(rollbackArgs.includes('variant_interactive_runner=0'));
    assert.ok(!rollbackArgs.some((a) => a.startsWith('control_static_docs=')));

    const patchPayload = buildRolloutPatchPayload({
      featureObj: {
        id: 5,
        name: 'onboarding_experience_mode',
        multivariate_options: [{ id: 1, key: 'variant_interactive_runner', string_value: 'variant_interactive_runner' }],
      },
      targetState: {
        id: 10,
        feature: 5,
        enabled: false,
        feature_state_value: 'control_static_docs',
        multivariate_feature_state_values: [{ id: 2, multivariate_feature_option: 1, percentage_allocation: 50 }],
      },
      winningVariant: 'variant_interactive_runner',
    });
    assert.equal(patchPayload.enabled, true);
    assert.equal(patchPayload.feature_state_value, 'variant_interactive_runner');
    assert.deepEqual(patchPayload.multivariate_feature_state_values, [
      { id: 2, multivariate_feature_option: 1, percentage_allocation: 100 },
    ]);
  });

  it('rolloutExperiment REST path patches Prod featurestate with 100% MV allocation and stops experiment', async () => {
    const origFetch = globalThis.fetch;
    const prevEnv = {
      FLAGSMITH_URL: process.env.FLAGSMITH_URL,
      FLAGSMITH_ADMIN_TOKEN: process.env.FLAGSMITH_ADMIN_TOKEN,
      FLAGSMITH_PROJECT_ID: process.env.FLAGSMITH_PROJECT_ID,
      FLAGSMITH_DEV_ENV_KEY: process.env.FLAGSMITH_DEV_ENV_KEY,
      FLAGSMITH_PROD_ENV_KEY: process.env.FLAGSMITH_PROD_ENV_KEY,
      FLAGSMITH_EXPERIMENT_ID: process.env.FLAGSMITH_EXPERIMENT_ID,
    };

    const requests = [];
    process.env.FLAGSMITH_URL = 'http://127.0.0.1:8999';
    process.env.FLAGSMITH_ADMIN_TOKEN = 'prefix.secret';
    process.env.FLAGSMITH_PROJECT_ID = '1';
    process.env.FLAGSMITH_DEV_ENV_KEY = 'dev_key';
    process.env.FLAGSMITH_PROD_ENV_KEY = 'prod_key';
    process.env.FLAGSMITH_EXPERIMENT_ID = '1';

    globalThis.fetch = async (url, init = {}) => {
      const s = String(url);
      const method = init.method || 'GET';
      const body = init.body ? JSON.parse(init.body) : null;
      requests.push({ method, url: s, body });

      if (s.includes('/environments/prod_key/featurestates/10/')) {
        return new Response(JSON.stringify({ id: 10, ...body }), { status: 200 });
      }
      if (s.includes('/environments/prod_key/featurestates/')) {
        return new Response(JSON.stringify({
          results: [{
            id: 10,
            feature: 5,
            enabled: false,
            feature_state_value: 'control_static_docs',
            multivariate_feature_state_values: [{ id: 2, multivariate_feature_option: 1, percentage_allocation: 50 }],
          }],
        }), { status: 200 });
      }
      if (s.includes('/projects/1/features/')) {
        return new Response(JSON.stringify({
          results: [{
            id: 5,
            name: 'onboarding_experience_mode',
            multivariate_options: [{ id: 1, key: 'variant_interactive_runner', string_value: 'variant_interactive_runner' }],
          }],
        }), { status: 200 });
      }
      if (s.includes('/experiments/1/stop/')) {
        return new Response(JSON.stringify({ status: 'completed' }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    try {
      const res = await rolloutExperiment('1', {
        featureName: 'onboarding_experience_mode',
        winningVariant: 'variant_interactive_runner',
        envKey: 'prod',
        useCli: false,
      });
      assert.equal(res.ok, true);
      assert.equal(res.method, 'rest');
      const patchReq = requests.find((r) => r.method === 'PATCH');
      assert.ok(patchReq);
      assert.equal(patchReq.body.enabled, true);
      assert.equal(patchReq.body.feature_state_value, 'variant_interactive_runner');
      assert.equal(patchReq.body.multivariate_feature_state_values[0].percentage_allocation, 100);
      const stopReq = requests.find((r) => r.url.includes('/environments/dev_key/experiments/1/stop/'));
      assert.ok(stopReq, 'should stop experiment on dev environment');
    } finally {
      globalThis.fetch = origFetch;
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('getExperimentSummary returns source: "live" with 99.9% win prob against mocked v2.295.2 API', async () => {
    const origFetch = globalThis.fetch;
    const prevEnv = {
      FLAGSMITH_URL: process.env.FLAGSMITH_URL,
      FLAGSMITH_ADMIN_TOKEN: process.env.FLAGSMITH_ADMIN_TOKEN,
      FLAGSMITH_PROJECT_ID: process.env.FLAGSMITH_PROJECT_ID,
      FLAGSMITH_DEV_ENV_KEY: process.env.FLAGSMITH_DEV_ENV_KEY,
      FLAGSMITH_EXPERIMENT_ID: process.env.FLAGSMITH_EXPERIMENT_ID,
    };

    process.env.FLAGSMITH_URL = 'http://localhost:8200';
    process.env.FLAGSMITH_ADMIN_TOKEN = 'test_prefix.test_secret';
    process.env.FLAGSMITH_PROJECT_ID = '1';
    process.env.FLAGSMITH_DEV_ENV_KEY = 'dev_key';
    process.env.FLAGSMITH_EXPERIMENT_ID = '1';

    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes('/exposures/')) {
        return new Response(JSON.stringify({
          exposures: {
            payload: {
              timeseries: { points: [{ new_identities: { control: 197, variant_interactive_runner: 203 } }] },
            },
          },
        }), { status: 200 });
      }
      if (s.includes('/results/')) {
        return new Response(JSON.stringify({
          results: {
            payload: {
              metrics: [{
                variants: {
                  control: { n: 197, sum: 56 },
                  variant_interactive_runner: { n: 203, sum: 101 },
                },
                inference: {
                  variant_interactive_runner: { lift: 0.7503, ci_low: 0.292, ci_high: 1.2085, chance_to_win: 0.9993 },
                },
              }],
            },
          },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ id: 1, name: 'Quickstart Sandbox vs Static Docs' }), { status: 200 });
    };

    try {
      const summary = await getExperimentSummary();
      assert.equal(summary.source, 'live');
      assert.equal(summary.metrics.source, 'live');
      assert.equal(summary.metrics.winProbability, 0.9993);
      assert.equal(summary.metrics.converged, true);
      assert.ok(summary.metrics.credibleInterval.lower > 0);
      assert.equal(summary.exposureBreakdown.total, 400);
    } finally {
      globalThis.fetch = origFetch;
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});
