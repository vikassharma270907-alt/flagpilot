// tests/frontend-smoke.test.mjs — Smoke tests for FlagPilot Studio frontend
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('frontend file structure & design tokens', () => {
  const requiredFiles = [
    'index.html',
    'vite.config.js',
    'src/main.jsx',
    'src/App.jsx',
    'src/index.css',
    'src/api.js',
    'src/components/BayesianChart.jsx',
    'src/views/ExperimentSandbox.jsx',
    'src/views/ApprovalConsole.jsx',
    'src/views/OverviewMatrix.jsx',
    'src/views/SkillAuditView.jsx',
  ];

  for (const rel of requiredFiles) {
    it(`has ${rel}`, () => {
      assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing ${rel}`);
    });
  }

  it('loads IBM Plex Sans and JetBrains Mono in index.html', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf-8');
    assert.ok(html.includes('IBM+Plex+Sans'), 'index.html must load IBM Plex Sans');
    assert.ok(html.includes('JetBrains+Mono'), 'index.html must load JetBrains Mono');
    assert.ok(html.includes('/src/main.jsx'), 'index.html must mount /src/main.jsx');
  });

  it('defines OLED graphite palette & signature rail in src/index.css', () => {
    const css = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf-8');
    assert.ok(css.includes('#020617'), 'must use #020617 background');
    assert.ok(css.includes('#0E1223'), 'must use #0E1223 card surface');
    assert.ok(css.includes('#1A1E2F'), 'must use #1A1E2F raised surface');
    assert.ok(css.includes('#16A34A'), 'must use #16A34A accent');
    assert.ok(css.includes('.status-rail'), 'must define .status-rail signature detail');
    assert.ok(css.includes('prefers-reduced-motion'), 'must respect prefers-reduced-motion');
  });
});

describe('src/api.js Bayesian math & payload normalizers', async () => {
  const api = await import('../src/api.js');

  it('simulateExperiment("early") produces crossing credible interval and blocks graduation', () => {
    const early = api.simulateExperiment('early');
    assert.equal(early.control.n, 20);
    assert.equal(early.variant.n, 20);
    assert.equal(early.crossesZero, true, 'early sample CI must cross zero');
    assert.equal(early.readyToGraduate, false, 'early sample must not be ready to graduate');
    assert.ok(early.winProb < 0.95, `expected winProb < 0.95, got ${early.winProb}`);
  });

  it('simulateExperiment("converged") clears zero and reaches >95% win probability', () => {
    const converged = api.simulateExperiment('converged');
    assert.equal(converged.control.n, 200);
    assert.equal(converged.variant.n, 200);
    assert.equal(converged.crossesZero, false, 'converged sample CI must not cross zero');
    assert.equal(converged.readyToGraduate, true, 'converged sample must be ready to graduate');
    assert.ok(converged.winProb >= 0.95, `expected winProb >= 0.95, got ${converged.winProb}`);
  });

  it('betaCredibleInterval and bayesianWinProbability stay within [0, 1]', () => {
    const ci = api.betaCredibleInterval(63, 140);
    assert.ok(ci.lower >= 0 && ci.lower < ci.upper && ci.upper <= 1);
    const p = api.bayesianWinProbability(63, 140, 97, 106, 2000);
    assert.ok(p > 0.95 && p <= 1);
  });

  it('normalizeFlagsMatrix adapts backend { dev, prod, diff } response', () => {
    const normalized = api.normalizeFlagsMatrix({
      dev: [
        { name: 'ai_diff_preview', enabled: true, value: null },
        { name: 'checkout_instant_retry', enabled: true, value: null },
      ],
      prod: [
        { name: 'ai_diff_preview', enabled: false, value: null },
        { name: 'checkout_instant_retry', enabled: true, value: null },
      ],
      diff: [{ name: 'ai_diff_preview', devEnabled: true, prodEnabled: false }],
    });

    assert.equal(normalized.rows.length, 2);
    const aiDiff = normalized.rows.find((r) => r.name === 'ai_diff_preview');
    const checkout = normalized.rows.find((r) => r.name === 'checkout_instant_retry');
    assert.equal(aiDiff.parity, false);
    assert.equal(checkout.parity, true);
  });

  it('normalizeDriftResults maps backend { results, summary } cleanly', () => {
    const normalized = api.normalizeDriftResults({
      results: [
        { flagName: 'onboarding_experience_mode', status: 'healthy', file: 'src/views/ExperimentSandbox.jsx', line: 98 },
        { flagName: 'old_flag', status: 'stale_in_flagsmith', file: null, line: null },
      ],
    });

    assert.equal(normalized.results.length, 2);
    assert.equal(normalized.summary.healthy, 1);
    assert.equal(normalized.summary.stale_in_flagsmith, 1);
  });

  it('normalizes the bootstrap API origin and preserves an explicit API prefix', () => {
    assert.equal(api.resolveApiBase(), '/api');
    assert.equal(api.resolveApiBase('http://localhost:4300'), 'http://localhost:4300/api');
    assert.equal(api.resolveApiBase('http://localhost:4300/api/'), 'http://localhost:4300/api');
    assert.equal(api.resolveApiBase('/api'), '/api');
  });

  it('normalizeExperimentMetrics adapts backend /api/experiments/simulate-batch response', () => {
    const normalized = api.normalizeExperimentMetrics({
      phase: 'converged',
      source: 'simulated_preview',
      warehouseRefreshing: true,
      note: 'Warehouse refreshing',
      winProbability: 0.992,
      credibleInterval: { lower: 0.08, upper: 0.26 },
      control: { n: 200, conversions: 62, successes: 62, rate: 0.31, ci: { lower: 0.24, upper: 0.38 } },
      variant: { n: 200, conversions: 96, successes: 96, rate: 0.48, ci: { lower: 0.41, upper: 0.55 } },
    });
    assert.equal(normalized.control.n, 200);
    assert.equal(normalized.variant.n, 200);
    assert.equal(normalized.crossesZero, false);
    assert.equal(normalized.readyToGraduate, true);
    assert.equal(normalized.winProbability, 0.992);
    assert.equal(normalized.warehouseRefreshing, true);
    assert.equal(normalized.note, 'Warehouse refreshing');
  });

  it('normalizeSkillAudit aggregates token_audit.py array payloads', () => {
    const normalized = api.normalizeSkillAudit([
      {
        operation: 'flag_list',
        raw: { bytes: 10000, tokens_char_div4: 2500 },
        filtered: { bytes: 400, tokens_char_div4: 100 },
        reduction: { tokens_char_div4_reduction_pct: 96.0 },
      },
      {
        operation: 'experiment_results',
        raw: { bytes: 6000, tokens_char_div4: 1500 },
        filtered: { bytes: 300, tokens_char_div4: 75 },
        reduction: { tokens_char_div4_reduction_pct: 95.0 },
      },
    ]);

    assert.equal(normalized.operations.length, 2);
    assert.equal(normalized.tokenComparison.rawJson.tokens, 4000);
    assert.equal(normalized.tokenComparison.jqFiltered.tokens, 175);
    assert.ok(normalized.tokenComparison.reduction > 90);
  });

  it('computes liftPercent in computeBayesianViewModel and exports it cleanly', () => {
    const model = api.computeBayesianViewModel({
      controlTrials: 100,
      controlConversions: 20,
      variantTrials: 100,
      variantConversions: 30,
    });
    assert.equal(typeof model.liftPercent, 'number');
    assert.equal(model.liftPercent, 50.0);
  });

  it('does not spoof passed security scans when security metadata is missing', () => {
    const audit = api.normalizeSkillAudit([
      {
        operation: 'flag_list',
        raw: { bytes: 1000, tokens_char_div4: 250 },
        filtered: { bytes: 100, tokens_char_div4: 25 },
      },
    ]);
    assert.equal(audit.security.passed, false, 'unscanned security must not default to passed: true');
    assert.equal(audit.security.status, 'unavailable', 'security status must be unavailable');
  });
});

describe('Flagsmith SDK wiring & anti-slop craft checks', () => {
  const srcFiles = [
    'src/App.jsx',
    'src/components/BayesianChart.jsx',
    'src/views/ExperimentSandbox.jsx',
    'src/views/ApprovalConsole.jsx',
    'src/views/OverviewMatrix.jsx',
    'src/views/SkillAuditView.jsx',
  ];

  it('uses @flagsmith/flagsmith enableEvents, identify, getExperimentFlag, and trackEvent', () => {
    const sandbox = fs.readFileSync(path.join(ROOT, 'src/views/ExperimentSandbox.jsx'), 'utf-8');
    assert.ok(sandbox.includes('enableEvents: true'), 'must set enableEvents: true');
    assert.ok(sandbox.includes('flagsmith.identify('), 'must call flagsmith.identify before checking flag');
    assert.ok(
      sandbox.includes("flagsmith.getExperimentFlag('onboarding_experience_mode')"),
      'must call getExperimentFlag("onboarding_experience_mode")'
    );
    assert.ok(
      sandbox.includes("flagsmith.trackEvent('first_eval_success'"),
      'must track first_eval_success event'
    );
    assert.ok(sandbox.includes('control_static_docs'));
    assert.ok(sandbox.includes('variant_interactive_runner'));
  });

  it('evaluates all 4 active flags via Flagsmith SDK with fallbacks detected by drift-scanner', async () => {
    const { scanDirectory } = await import('../server/drift-scanner.mjs');
    const refs = await scanDirectory('src/', ROOT);
    const detectedNames = new Set(refs.map((r) => r.flagName));

    for (const activeFlag of [
      'onboarding_experience_mode',
      'ai_diff_preview',
      'checkout_instant_retry',
      'rate_limiter_v2',
    ]) {
      assert.ok(detectedNames.has(activeFlag), `drift-scanner must detect ${activeFlag} in src/`);
      const flagRefs = refs.filter((r) => r.flagName === activeFlag);
      assert.ok(
        flagRefs.every((r) => r.hasFallback === true),
        `all references to ${activeFlag} must include safe fallbacks`
      );
    }

    assert.ok(!detectedNames.has('stale_legacy_banner'), 'stale_legacy_banner must remain unreferenced in src/');
  });

  it('includes warehouse-refreshing banner in BayesianChart and duplicate-trigger guards in ApprovalConsole', () => {
    const chart = fs.readFileSync(path.join(ROOT, 'src/components/BayesianChart.jsx'), 'utf-8');
    assert.ok(chart.includes("source === 'live'"), 'BayesianChart must distinguish live vs preview source');
    assert.ok(chart.includes('warehouseRefreshing'), 'BayesianChart must surface warehouseRefreshing state');

    const consoleFile = fs.readFileSync(path.join(ROOT, 'src/views/ApprovalConsole.jsx'), 'utf-8');
    assert.ok(consoleFile.includes('processedPrefillRef'), 'ApprovalConsole must guard duplicate prefill effects');
    assert.ok(consoleFile.includes('decidingId'), 'ApprovalConsole must guard duplicate decision clicks');
  });

  it('configures eventsApiUrl ending cleanly with /api/ to prevent v1/events doubling', () => {
    const sandbox = fs.readFileSync(path.join(ROOT, 'src/views/ExperimentSandbox.jsx'), 'utf-8');
    assert.ok(
      sandbox.includes("eventsApiUrl: `${health.flagsmithUrl}/api/`"),
      'eventsApiUrl must end with /api/ because SDK appends v1/events'
    );
    assert.ok(
      !sandbox.includes('/api/v1/events/`'),
      'eventsApiUrl must not double-append /api/v1/events/'
    );
  });

  it('BayesianChart handles negative interval / losing variant with treatment trails control warning', () => {
    const chart = fs.readFileSync(path.join(ROOT, 'src/components/BayesianChart.jsx'), 'utf-8');
    assert.ok(
      chart.includes('Treatment trails control — do not graduate'),
      'BayesianChart must warn when treatment trails control'
    );
    assert.ok(
      chart.includes('status-rail--incident'),
      'BayesianChart must assign incident rail on negative intervals'
    );
  });

  it('ApprovalConsole has no invalid flagsmith experiment graduate commands or fake offline EXECUTED status', () => {
    const consoleFile = fs.readFileSync(path.join(ROOT, 'src/views/ApprovalConsole.jsx'), 'utf-8');
    assert.ok(
      !consoleFile.includes('flagsmith experiment graduate'),
      'must not fabricate invalid flagsmith experiment graduate commands'
    );
    assert.ok(
      !consoleFile.includes("finalStatus = 'EXECUTED'"),
      'must never set finalStatus = EXECUTED before server confirmation'
    );
  });

  it('SkillAuditView does not spoof passed scans without verified status and passed flag', () => {
    const view = fs.readFileSync(path.join(ROOT, 'src/views/SkillAuditView.jsx'), 'utf-8');
    assert.ok(
      view.includes("isVerified && sec.passed"),
      'must require both isVerified and sec.passed before showing zero risks'
    );
    assert.ok(
      view.includes('Scan unavailable / skipped'),
      'must handle unavailable or skipped scans honestly'
    );
  });

  it('contains zero AI slop tells across src/ files', () => {
    for (const rel of srcFiles) {
      const content = fs.readFileSync(path.join(ROOT, rel), 'utf-8');
      assert.ok(!content.includes('animate-pulse'), `${rel} must not use animate-pulse`);
      assert.ok(!content.includes('animate-ping'), `${rel} must not use animate-ping`);
      assert.ok(!content.includes('bg-clip-text'), `${rel} must not use gradient text`);
      assert.ok(!/\b(purple|violet|fuchsia)-\d{2,3}\b/.test(content), `${rel} must not use purple/violet colors`);
      assert.ok(!content.includes('tracking-widest'), `${rel} must not use wide-tracked uppercase labels`);
      assert.ok(!/\p{Extended_Pictographic}/u.test(content), `${rel} must not contain emoji characters`);
    }
  });
});

describe('Vite production build', () => {
  it('builds dist/index.html and bundled assets without errors', (t) => {
    const viteBin = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
    try {
      execFileSync(process.execPath, [viteBin, 'build'], {
        cwd: ROOT,
        stdio: 'pipe',
        timeout: 60000,
      });

      const distHtmlPath = path.join(ROOT, 'dist', 'index.html');
      assert.ok(fs.existsSync(distHtmlPath), 'dist/index.html must be generated');
      const assetsDir = path.join(ROOT, 'dist', 'assets');
      assert.ok(fs.existsSync(assetsDir), 'dist/assets directory must be generated');
      const assets = fs.readdirSync(assetsDir);
      assert.ok(assets.some((f) => f.endsWith('.js')), 'must emit JS bundle');
      assert.ok(assets.some((f) => f.endsWith('.css')), 'must emit CSS bundle');
    } catch (err) {
      const errStr = (err.stderr?.toString?.() || '') + ' ' + (err.message || '');
      if (
        errStr.includes('Application Control policy') ||
        errStr.includes('ERR_DLOPEN_FAILED') ||
        errStr.includes('blocked this file')
      ) {
        t.skip(
          'Windows WDAC / Application Control policy blocked native rollup.win32-x64-msvc.node binary execution'
        );
        return;
      }
      throw err;
    }
  });
});
