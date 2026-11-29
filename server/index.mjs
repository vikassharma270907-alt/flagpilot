// server/index.mjs — FlagPilot Studio Express Backend
// ZERO hardcoded secrets, strict boundary validation, human-gated mutations only.
import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import dotenv from 'dotenv';

import * as defaultFlagsmithClient from './flagsmith-client.mjs';
import * as defaultDriftScanner from './drift-scanner.mjs';
import { createApprovalEngine } from './approval-engine.mjs';
import { createAgentAnalyzer } from './agent-analyzer.mjs';

dotenv.config({ quiet: true });

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE_ROOT = path.resolve(__dirname, '..');

// Deterministic batch simulator matching Track 01/03 distribution (~31% control vs ~48% variant)
function runLocalSimulationBatch(phase = 'converged', seedInput = 2026) {
  const nTotal = phase === 'early' ? 40 : 400;
  const controlTotal = Math.floor(nTotal / 2);
  const variantTotal = nTotal - controlTotal;

  // Deterministic pseudo-random seeded counts so early crosses zero and converged >= 0.95 winProb
  const seedOffset = Math.abs(Number(seedInput) || 0) % 3;
  const controlRate = 0.30 + seedOffset * 0.005;
  const variantRate = phase === 'early' ? 0.40 : 0.48 + seedOffset * 0.005;

  const controlConversions = Math.round(controlTotal * controlRate);
  const variantConversions = Math.round(variantTotal * variantRate);

  const metrics = defaultFlagsmithClient.computeBayesianPosterior({
    controlConversions,
    controlTotal,
    variantConversions,
    variantTotal,
  });

  return {
    phase,
    totalSamples: nTotal,
    source: 'simulated_preview',
    ...metrics,
    winProb: metrics.winProbability,
  };
}

// Redact environment keys from commands to prevent leaking secrets via API responses
function redactEnvKeys(text, cfg) {
  if (!text || typeof text !== 'string') return text;
  let result = text;
  if (cfg.prodEnvKey) {
    result = result.replaceAll(cfg.prodEnvKey, '<PROD_ENV_KEY>');
  }
  if (cfg.devEnvKey) {
    result = result.replaceAll(cfg.devEnvKey, '<DEV_ENV_KEY>');
  }
  return result;
}

function redactProposal(proposal, cfg) {
  if (!proposal) return proposal;
  return {
    ...proposal,
    command: redactEnvKeys(proposal.command, cfg),
    rollbackCommand: redactEnvKeys(proposal.rollbackCommand, cfg),
    analysis: proposal.analysis
      ? {
          ...proposal.analysis,
          // Redact commands inside analysis too
          ...(proposal.analysis.githubIssueMarkdown
            ? { githubIssueMarkdown: redactEnvKeys(proposal.analysis.githubIssueMarkdown, cfg) }
            : {}),
        }
      : proposal.analysis,
    metadata: proposal.metadata
      ? {
          ...proposal.metadata,
          ...(proposal.metadata.githubIssueMarkdown
            ? { githubIssueMarkdown: redactEnvKeys(proposal.metadata.githubIssueMarkdown, cfg) }
            : {}),
        }
      : proposal.metadata,
  };
}

function resolveSkillspectorInvocation(skillDir) {
  const realSkillDir = fs.existsSync(skillDir) ? fs.realpathSync(skillDir) : skillDir;
  const scanArgs = ['scan', realSkillDir, '--no-llm', '--format', 'json'];

  if (process.env.SKILLSPECTOR_PATH && fs.existsSync(process.env.SKILLSPECTOR_PATH)) {
    return { cmd: process.env.SKILLSPECTOR_PATH, args: scanArgs };
  }

  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    const uvPython = path.join(appData, 'uv', 'tools', 'skillspector', 'Scripts', 'python.exe');
    if (fs.existsSync(uvPython)) {
      return { cmd: uvPython, args: ['-m', 'skillspector.cli', ...scanArgs] };
    }
    const uvExe = path.join(appData, 'uv', 'tools', 'skillspector', 'Scripts', 'skillspector.exe');
    if (fs.existsSync(uvExe)) {
      return { cmd: uvExe, args: scanArgs };
    }
    const ps1 = path.join(os.homedir(), '.gemini', 'antigravity', 'bin', 'skillspector.ps1');
    if (fs.existsSync(ps1)) {
      return {
        cmd: 'powershell.exe',
        args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, ...scanArgs],
      };
    }
  }

  const ext = process.platform === 'win32' ? '.exe' : '';
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = path.join(dir, `skillspector${ext}`);
    if (fs.existsSync(candidate)) {
      return { cmd: candidate, args: scanArgs };
    }
  }

  return null;
}

async function runSkillAuditSubprocesses(workspaceRoot, { skipSkillspector = false, skillspectorTimeoutMs = 70000, _securityCache = null } = {}) {
  const tokenScript = path.join(workspaceRoot, 'skills', 'flagsmith-release-autopilot', 'scripts', 'token_audit.py');
  const skillDir = path.join(workspaceRoot, 'skills', 'flagsmith-release-autopilot');
  const pythonBin = process.platform === 'win32' ? 'python' : 'python3';

  const tokenPromise = fs.existsSync(tokenScript)
    ? execFileAsync(pythonBin, [tokenScript, '--fixture', '--json'], {
        cwd: workspaceRoot,
        timeout: 15000,
        shell: false,
      })
    : Promise.resolve({ stdout: '[]' });

  // Per-instance cache check
  const now = Date.now();
  const useCache = _securityCache && _securityCache.result && now - _securityCache.at < 300000;
  const spInvocation = !skipSkillspector && !useCache && fs.existsSync(skillDir)
    ? resolveSkillspectorInvocation(skillDir)
    : null;

  const securityPromise = spInvocation
    ? execFileAsync(spInvocation.cmd, spInvocation.args, {
        cwd: workspaceRoot,
        timeout: skillspectorTimeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        shell: false,
        env: {
          ...process.env,
          PYTHONIOENCODING: 'utf-8',
          PYTHONUNBUFFERED: '1',
        },
      })
    : Promise.resolve(null);

  const [tokenRes, securityRes] = await Promise.allSettled([tokenPromise, securityPromise]);

  let tokenOperations = [];
  let tokenSummary = null;
  let tokenError = null;
  if (tokenRes.status === 'fulfilled') {
    try {
      const parsedToken = JSON.parse(tokenRes.value.stdout);
      if (Array.isArray(parsedToken)) {
        tokenOperations = parsedToken;
      } else if (parsedToken && typeof parsedToken === 'object') {
        tokenOperations = Array.isArray(parsedToken.operations) ? parsedToken.operations : [];
        tokenSummary = parsedToken.summary || null;
      }
    } catch (err) {
      tokenError = err.message;
    }
  } else {
    tokenError = tokenRes.reason?.message || 'token_audit execution failed';
  }

  let rawTokens = tokenSummary?.raw_tokens_char_div4 ?? 0;
  let rawBytes = tokenSummary?.raw_bytes ?? 0;
  let jqTokens = tokenSummary?.filtered_tokens_char_div4 ?? 0;
  let jqBytes = tokenSummary?.filtered_bytes ?? 0;

  if (!tokenSummary) {
    for (const op of tokenOperations) {
      rawTokens += op.raw?.tokens_char_div4 || 0;
      rawBytes += op.raw?.bytes || 0;
      jqTokens += op.filtered?.tokens_char_div4 || 0;
      jqBytes += op.filtered?.bytes || 0;
    }
  }
  const reduction =
    tokenSummary?.tokens_char_div4_reduction_pct ??
    (rawTokens > 0 ? Number((((rawTokens - jqTokens) / rawTokens) * 100).toFixed(1)) : 0);

  // Security audit: honest status reporting — NEVER emit passed: true when unverified
  let security = useCache
    ? _securityCache.result
    : null;

  if (!useCache && securityRes.status === 'fulfilled' && securityRes.value?.stdout) {
    try {
      const parsed = JSON.parse(securityRes.value.stdout);
      // Validate parsed output strictly
      if (parsed && typeof parsed === 'object' && (Array.isArray(parsed.issues) || Array.isArray(parsed.findings))) {
        const findings = parsed.issues || parsed.findings || [];
        const counts = { critical: 0, high: 0, medium: 0, low: 0 };
        for (const f of findings) {
          const sev = String(f.severity || '').toLowerCase();
          if (sev in counts) counts[sev] += 1;
        }
        security = {
          scanner: 'SkillSpector',
          status: 'verified',
          ...counts,
          passed: counts.critical === 0 && counts.high === 0,
          findings: findings.slice(0, 10).map((f) => ({
            severity: String(f.severity || 'low').toLowerCase(),
            rule: f.id || f.rule || f.rule_id || 'security-check',
            message: f.pattern || f.message || f.description || '',
          })),
        };
        if (_securityCache) {
          _securityCache.result = security;
          _securityCache.at = Date.now();
        }
      } else {
        // Unparseable structure — do not claim passed
        security = {
          scanner: 'SkillSpector',
          status: 'unavailable',
          passed: false,
          findings: [],
          critical: null,
          high: null,
          medium: null,
          low: null,
        };
      }
    } catch {
      // JSON parse failure — do not claim passed
      security = {
        scanner: 'SkillSpector',
        status: 'unavailable',
        passed: false,
        findings: [],
        critical: null,
        high: null,
        medium: null,
        low: null,
      };
    }
  } else if (!useCache && securityRes.status === 'rejected') {
    // Timeout or execution error
    const errMsg = securityRes.reason?.message || '';
    const isTimeout = errMsg.includes('TIMEOUT') || errMsg.includes('timed out') || errMsg.includes('ETIMEDOUT');
    security = {
      scanner: 'SkillSpector',
      status: isTimeout ? 'timeout' : 'unavailable',
      passed: false,
      findings: [],
      critical: null,
      high: null,
      medium: null,
      low: null,
    };
  } else if (!security) {
    // Skipped (skipSkillspector=true or no invocation resolved)
    security = {
      scanner: 'SkillSpector',
      status: 'skipped',
      passed: false,
      findings: [],
      critical: null,
      high: null,
      medium: null,
      low: null,
    };
  }

  return {
    skill: 'flagsmith-release-autopilot',
    version: '1.0.0',
    tokenComparison: {
      rawJson: { tokens: rawTokens, bytes: rawBytes },
      jqFiltered: { tokens: jqTokens, bytes: jqBytes },
      reduction,
    },
    operations: tokenOperations,
    security,
    ...(tokenError ? { warning: tokenError } : {}),
  };
}

async function executeProposalMutation(proposal, flagsmithClient) {
  // Block execution of preview/simulated proposals — require live warehouse data
  if (proposal.metadata?.previewOnly === true) {
    throw new Error(
      'Cannot execute proposal based on simulated/caller-provided metrics. ' +
      'Live warehouse data is required to mutate Production. ' +
      `Data source was "${proposal.metadata?.dataSource || 'unknown'}".`
    );
  }

  if (proposal.action === 'graduate_experiment') {
    // Validate required metadata fields
    const featureName = proposal.metadata?.featureName;
    const winningVariant = proposal.metadata?.winningVariant;
    const envKey = proposal.metadata?.envKey || 'prod';
    if (!featureName || typeof featureName !== 'string') {
      throw new Error('Proposal metadata.featureName is required for graduate_experiment execution');
    }
    if (!winningVariant || typeof winningVariant !== 'string') {
      throw new Error('Proposal metadata.winningVariant is required for graduate_experiment execution');
    }
    return flagsmithClient.rolloutExperiment(null, { featureName, winningVariant, envKey });
  }
  if (proposal.action === 'incident_killswitch') {
    const featureName = proposal.metadata?.featureName || proposal.analysis?.matchedFlag;
    if (!featureName || typeof featureName !== 'string') {
      throw new Error('Proposal metadata.featureName is required for incident_killswitch execution');
    }
    const envKey = proposal.metadata?.envKey || 'prod';
    const enabled = proposal.metadata?.enabled ?? false;
    return flagsmithClient.toggleFlag(envKey, featureName, enabled);
  }
  throw new Error(`Unsupported proposal action "${proposal.action}"`);
}

// Build CORS options: explicit localhost origins + optional custom origin
function buildCorsOptions() {
  const allowedOrigins = [
    'http://localhost:4300',
    'http://127.0.0.1:4300',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
  ];
  const customOrigin = process.env.FLAGPILOT_CORS_ORIGIN;
  if (customOrigin) {
    allowedOrigins.push(customOrigin);
  }
  return {
    origin: allowedOrigins,
    methods: ['GET', 'POST', 'OPTIONS'],
    credentials: true,
  };
}

// API Token guard middleware
function apiTokenGuard(req, res, next) {
  const configuredToken = process.env.FLAGPILOT_API_TOKEN;
  if (!configuredToken) {
    return next(); // No token configured — local dev mode, allow all
  }
  const authHeader = req.headers['authorization'] || '';
  const tokenHeader = req.headers['x-flagpilot-token'] || '';
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  const providedToken = bearerMatch ? bearerMatch[1] : tokenHeader;
  if (providedToken === configuredToken) {
    return next();
  }
  return res.status(401).json({ error: 'Unauthorized: invalid or missing API token' });
}

// Origin validation middleware for state-changing requests
function originGuard(req, res, next) {
  const origin = req.headers['origin'];
  if (!origin) {
    return next(); // No Origin header (same-origin, curl, etc.) — allow
  }
  const allowedOrigins = [
    'http://localhost:4300',
    'http://127.0.0.1:4300',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
  ];
  const customOrigin = process.env.FLAGPILOT_CORS_ORIGIN;
  if (customOrigin) allowedOrigins.push(customOrigin);
  if (allowedOrigins.includes(origin)) {
    return next();
  }
  return res.status(403).json({ error: 'Forbidden: cross-origin request rejected' });
}

export function createApp(deps = {}) {
  const workspaceRoot = deps.workspaceRoot || WORKSPACE_ROOT;
  const flagsmithClient = deps.flagsmithClient || defaultFlagsmithClient;
  const driftScanner = deps.driftScanner || defaultDriftScanner;
  const dataDir = deps.dataDir || path.join(workspaceRoot, 'data');
  const cfg = flagsmithClient.getConfig ? flagsmithClient.getConfig() : defaultFlagsmithClient.getConfig();

  const approvalEngine = deps.approvalEngine || createApprovalEngine(dataDir, {
    executor: (proposal) => executeProposalMutation(proposal, flagsmithClient),
  });

  let latestSimulation = null;

  // Per-instance security scan cache (not module-global)
  const securityCache = { result: null, at: 0 };
  // In-flight dedupe promise for security scan
  let securityScanInFlight = null;

  const agentAnalyzer = deps.agentAnalyzer || createAgentAnalyzer({
    flagsmithClient,
    driftScanner,
    approvalEngine,
    getLatestSimulation: () => latestSimulation,
    workspaceRoot,
  });

  const app = express();
  app.use(cors(buildCorsOptions()));
  app.use(express.json({ limit: '64kb' }));

  // Malformed JSON error handler
  app.use((err, _req, res, next) => {
    if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
      return res.status(400).json({ error: 'Invalid JSON request body' });
    }
    return next(err);
  });

  // ── 1. Health ───────────────────────────────────────────
  app.get('/api/health', async (_req, res) => {
    try {
      const health = await flagsmithClient.getHealth();
      res.json(health);
    } catch (err) {
      res.status(500).json({ status: 'error', error: err.message });
    }
  });

  // ── 2. Flags Matrix (Dev vs Prod) ───────────────────────
  app.get('/api/flags/matrix', async (_req, res) => {
    try {
      const matrix = await flagsmithClient.getFlagsMatrix();
      res.json(matrix);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── 3. Static Drift Scanner ─────────────────────────────
  app.post('/api/drift/scan', apiTokenGuard, originGuard, async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const targetDir = body.targetDir ?? 'src/';

      if (typeof targetDir !== 'string' || !targetDir.trim()) {
        return res.status(400).json({ error: 'targetDir must be a non-empty string' });
      }
      if (targetDir.includes('..') || targetDir.includes('\0') || path.isAbsolute(targetDir)) {
        return res.status(400).json({ error: 'Invalid targetDir: path traversal is not allowed' });
      }

      const matrix = await flagsmithClient.getFlagsMatrix();
      const devFlags = matrix?.dev || [];
      const prodFlags = matrix?.prod || [];

      const scanResult = await driftScanner.scan(targetDir, devFlags, prodFlags, workspaceRoot);
      res.json(scanResult);
    } catch (err) {
      if (err.message.toLowerCase().includes('traversal')) {
        return res.status(400).json({ error: err.message });
      }
      res.status(500).json({ error: err.message });
    }
  });

  // ── 4. Identity & Trait Evaluation Simulator ────────────
  app.post('/api/evaluate/simulate', apiTokenGuard, originGuard, async (req, res) => {
    try {
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return res.status(400).json({ error: 'Request body must be a JSON object' });
      }
      const identifier = body.identifier || body.identity;
      if (typeof identifier !== 'string' || !identifier.trim()) {
        return res.status(400).json({ error: 'identifier (or identity) must be a non-empty string' });
      }
      const traits = body.traits ?? {};
      if (typeof traits !== 'object' || traits === null || Array.isArray(traits)) {
        return res.status(400).json({ error: 'traits must be a key-value object' });
      }
      const envKey = body.envKey ?? 'dev';
      if (typeof envKey !== 'string' || !envKey.trim()) {
        return res.status(400).json({ error: 'envKey must be a non-empty string' });
      }

      // Restrict to dev env unless explicitly allowed for prod simulation
      if (envKey !== 'dev' && process.env.FLAGPILOT_ALLOW_PROD_SIMULATION !== 'true') {
        return res.status(400).json({
          error: 'Identity simulation is restricted to "dev" environment. Set FLAGPILOT_ALLOW_PROD_SIMULATION=true to allow production simulation.',
        });
      }

      const result = await flagsmithClient.evaluateIdentity(identifier.trim(), traits, envKey);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── 5. Experiment Summary ───────────────────────────────
  app.get('/api/experiments/summary', async (_req, res) => {
    try {
      const summary = await flagsmithClient.getExperimentSummary();
      if (summary?.metrics?.source === 'simulated_preview' && latestSimulation) {
        return res.json({
          ...summary,
          metrics: { ...latestSimulation, source: 'simulated_preview' },
          source: 'simulated_preview',
        });
      }
      res.json(summary);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── 6. Experiment Simulation Batch ──────────────────────
  app.post('/api/experiments/simulate-batch', apiTokenGuard, originGuard, async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const phase = body.phase || 'converged';
      if (phase !== 'early' && phase !== 'converged') {
        return res.status(400).json({ error: 'phase must be "early" or "converged"' });
      }
      const sim = runLocalSimulationBatch(phase, body.seed);
      latestSimulation = { bayesian: sim, ...sim };
      res.json(sim);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── 7. Agent Analyzer (Propose Only — Never Mutates) ────
  app.post('/api/agent/analyze', apiTokenGuard, originGuard, async (req, res) => {
    try {
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return res.status(400).json({ error: 'Request body must be a JSON object' });
      }
      const workflow = body.workflow || body.action;
      if (!['graduate_experiment', 'incident_killswitch'].includes(workflow)) {
        return res.status(400).json({
          error: 'workflow (or action) must be "graduate_experiment" or "incident_killswitch"',
        });
      }

      const result = await agentAnalyzer.analyze(workflow, body);

      // Redact env keys from proposals before returning to client
      if (result.proposal) {
        result.proposal = redactProposal(result.proposal, cfg);
      }
      if (result.approval) {
        result.approval = {
          ...result.approval,
          command: redactEnvKeys(result.approval.command, cfg),
          rollbackCommand: redactEnvKeys(result.approval.rollbackCommand, cfg),
        };
      }

      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── 8. List Approvals & Audit Log ───────────────────────
  app.get('/api/approvals', apiTokenGuard, (_req, res) => {
    try {
      const proposals = approvalEngine.getProposals();
      // Redact env keys from all proposals
      const redacted = proposals.map((p) => redactProposal(p, cfg));
      res.json(redacted);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/approvals/audit', apiTokenGuard, (_req, res) => {
    try {
      const audit = approvalEngine.getAuditLog();
      res.json(audit);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── 9. Human Decision Gate (ONLY place mutations run) ───
  app.post('/api/approvals/:id/decide', apiTokenGuard, originGuard, async (req, res) => {
    try {
      const { id } = req.params;
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return res.status(400).json({ error: 'Request body must be a JSON object' });
      }

      const rawDecision = String(body.decision || '').toLowerCase();
      let normalizedDecision = null;
      if (rawDecision === 'approve' || rawDecision === 'approved') normalizedDecision = 'approve';
      if (rawDecision === 'reject' || rawDecision === 'rejected') normalizedDecision = 'reject';

      if (!normalizedDecision) {
        return res.status(400).json({ error: 'decision must be "approve" or "reject"' });
      }

      // Require valid non-empty reviewer string
      const rawReviewer = body.reviewer;
      if (rawReviewer !== undefined && rawReviewer !== null) {
        if (typeof rawReviewer !== 'string' || !rawReviewer.trim()) {
          return res.status(400).json({ error: 'reviewer must be a non-empty string when provided' });
        }
      }
      const reviewer = typeof rawReviewer === 'string' && rawReviewer.trim()
        ? rawReviewer.trim()
        : 'local-operator';
      const reason = typeof body.reason === 'string' ? body.reason : null;

      // Check if proposal is previewOnly before allowing execution
      if (normalizedDecision === 'approve') {
        const proposal = approvalEngine.getProposal(id);
        if (!proposal) {
          return res.status(404).json({ error: `Proposal "${id}" not found` });
        }
        if (proposal.metadata?.previewOnly === true) {
          return res.status(409).json({
            error: 'Cannot approve proposal based on simulated/caller-provided metrics. Live warehouse data is required to mutate Production.',
            dataSource: proposal.metadata?.dataSource || 'unknown',
          });
        }
      }

      const decided = await approvalEngine.decideApproval(id, normalizedDecision, reviewer, reason);
      // Redact env keys from response
      res.json(redactProposal(decided, cfg));
    } catch (err) {
      if (err.message.includes('not found')) {
        return res.status(404).json({ error: err.message });
      }
      if (err.message.includes('not PENDING')) {
        return res.status(409).json({ error: err.message });
      }
      if (err.message.includes('Cannot execute proposal')) {
        return res.status(409).json({ error: err.message });
      }
      res.status(400).json({ error: err.message });
    }
  });

  // ── 10. Skill Token & Security Audit ────────────────────
  app.get('/api/skill/audit', async (_req, res) => {
    try {
      if (typeof deps.skillAudit === 'function') {
        const custom = await deps.skillAudit();
        return res.json(custom);
      }
      const audit = await runSkillAuditSubprocesses(workspaceRoot, {
        skipSkillspector: Boolean(deps.skipSkillspector),
        skillspectorTimeoutMs: deps.skillspectorTimeoutMs,
        _securityCache: securityCache,
      });
      res.json(audit);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Unknown API endpoints return JSON 404 before SPA fallback
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found' });
  });

  // Static dist/ serving if frontend is built
  const distPath = path.join(workspaceRoot, 'dist');
  if (fs.existsSync(distPath)) {
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  return app;
}

// ── Entrypoint Guard (never binds port when imported in tests) ─
const isEntryPoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntryPoint) {
  const port = Number(process.env.FLAGPILOT_PORT || 4300);
  const host = process.env.HOST || '127.0.0.1';
  const app = createApp();
  app.listen(port, host, () => {
    console.log(`FlagPilot Studio API listening on http://${host}:${port}`);
  });
}
