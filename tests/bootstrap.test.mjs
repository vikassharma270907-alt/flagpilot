// tests/bootstrap.test.mjs — TDD tests for infra-bootstrapper deliverables
// Covers: docker-compose port isolation, Flagsmith v2.295.2 warehouse/experiment
// payload schemas, seeded persona sampling, and Bayesian Beta-Binomial math.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import dotenv from 'dotenv';

// ---------------------------------------------------------------------------
// 1. Docker Compose – port isolation & Flagsmith v2.295.2 config
// ---------------------------------------------------------------------------
describe('docker-compose.yml port isolation', () => {
  let yaml;

  it('loads docker-compose.yml as text', async () => {
    yaml = await readFile(
      join(import.meta.dirname, '..', 'docker-compose.yml'),
      'utf8',
    );
    assert.ok(yaml.length > 100, 'docker-compose.yml should be non-trivial');
  });

  it('uses compose project name "flagpilot"', () => {
    assert.ok(yaml.includes('name: flagpilot'), 'compose name must be flagpilot');
  });

  it('maps flagsmith service to ${FLAGSMITH_PORT:-8200}:8000', () => {
    assert.ok(
      yaml.includes('${FLAGSMITH_PORT:-8200}:8000'),
      'flagsmith port mapping must use 8200 default',
    );
  });

  it('maps task-processor to ${FLAGSMITH_TASK_PORT:-8201}:8000', () => {
    assert.ok(
      yaml.includes('${FLAGSMITH_TASK_PORT:-8201}:8000'),
      'task-processor port mapping must use 8201 default',
    );
  });

  it('binds published ports to 127.0.0.1 loopback only', () => {
    assert.ok(
      yaml.includes('127.0.0.1:${FLAGSMITH_PORT:-8200}:8000'),
      'flagsmith port must bind to 127.0.0.1',
    );
    assert.ok(
      yaml.includes('127.0.0.1:${FLAGSMITH_TASK_PORT:-8201}:8000'),
      'task-processor port must bind to 127.0.0.1',
    );
    assert.ok(
      !yaml.includes("DJANGO_ALLOWED_HOSTS: '*'"),
      'DJANGO_ALLOWED_HOSTS must not be hardcoded to wildcard *',
    );
    assert.ok(
      !(/POSTGRES_PASSWORD:\s*password\s*$/m.test(yaml)),
      'POSTGRES_PASSWORD must not be bare hardcoded "password"',
    );
  });

  it('never exposes raw port 8000 or 8001 on the host', () => {
    const dangerousBinds = /^\s*-\s*['"]?(8000|8001):/m;
    assert.ok(
      !dangerousBinds.test(yaml),
      'must not bind host ports 8000 or 8001 directly',
    );
  });

  it('contains postgres:15.5-alpine and pg_isready healthcheck', () => {
    assert.ok(yaml.includes('postgres:15.5-alpine'), 'must use postgres:15.5-alpine');
    assert.ok(yaml.includes('pg_isready -d flagsmith -U postgres'), 'postgres must have pg_isready healthcheck');
  });

  it('contains migrate-db and run-task-processor services', () => {
    assert.ok(yaml.includes('migrate-db:'), 'must define migrate-db service');
    assert.ok(yaml.includes('["migrate"]'), 'migrate-db must run migrate command');
    assert.ok(yaml.includes('["run-task-processor"]'), 'task processor must run run-task-processor');
  });

  it('contains flagsmith healthcheck against http://localhost:8000/health/ using python', () => {
    assert.ok(
      yaml.includes('http://localhost:8000/health/'),
      'flagsmith service must healthcheck http://localhost:8000/health/',
    );
    assert.ok(
      yaml.includes('python -c'),
      'flagsmith container lacks wget/curl so healthcheck must use python',
    );
  });

  it('enables required Flagsmith experimentation and auth env vars', () => {
    for (const key of [
      'DATABASE_URL',
      'USE_POSTGRES_FOR_ANALYTICS',
      'EXPERIMENTATION_ENABLED',
      'TASK_RUN_METHOD',
      'ENVIRONMENT',
      'DJANGO_ALLOWED_HOSTS',
      'FLAGSMITH_DOMAIN',
      'DJANGO_SECRET_KEY',
      'WAREHOUSE_CREDENTIALS_SECRET',
      'ALLOW_REGISTRATION_WITHOUT_INVITE',
      'ENABLE_ADMIN_ACCESS_USER_PASS',
    ]) {
      assert.ok(yaml.includes(key), `docker-compose.yml must set ${key}`);
    }
  });
});

// ---------------------------------------------------------------------------
// 2. bootstrap.mjs – pure builder exports & Flagsmith v2.295.2 schema
// ---------------------------------------------------------------------------
describe('bootstrap.mjs pure helpers', () => {
  let builders;

  it('imports pure helpers from bootstrap.mjs', async () => {
    builders = await import('../scripts/bootstrap.mjs');
    assert.ok(builders, 'module must export');
  });

  it('buildComposeConfig returns expected FlagPilot topology', () => {
    const cfg = builders.buildComposeConfig();
    assert.equal(cfg.flagsmithUrl, 'http://localhost:8200');
    assert.equal(cfg.orgName, 'FlagPilot');
    assert.equal(cfg.projectName, 'FlagPilot Demo');
    assert.ok(cfg.firstName && cfg.lastName, 'must define firstName and lastName');
    assert.ok(
      !cfg.password.toLowerCase().includes(cfg.firstName.toLowerCase()) &&
        !cfg.password.toLowerCase().includes(cfg.lastName.toLowerCase()) &&
        !cfg.password.toLowerCase().includes('flagpilot'),
      'password must be distinct from email and name to satisfy Django UserAttributeSimilarityValidator',
    );
    assert.deepStrictEqual(cfg.environments, ['Development', 'Production']);
    assert.equal(cfg.mvFeature.name, 'onboarding_experience_mode');
    assert.equal(cfg.metric.name, 'first_eval_success');
    assert.equal(cfg.metric.type, 'occurrence');
    assert.equal(cfg.metric.direction, 'up');

    const flagNames = cfg.featureFlags.map((f) => f.name);
    assert.ok(flagNames.includes('ai_diff_preview'));
    assert.ok(flagNames.includes('checkout_instant_retry'));
    assert.ok(flagNames.includes('rate_limiter_v2'));
    assert.ok(flagNames.includes('stale_legacy_banner'));

    // Ensure Dev vs Prod differentiation exists for drift detection
    const drifted = cfg.featureFlags.filter((f) => f.devEnabled !== f.prodEnabled);
    assert.ok(drifted.length >= 2, 'at least 2 flags must differ between Dev and Prod');
  });

  it('buildWarehousePayload matches Flagsmith v2.295.2 self-hosted postgres spec', () => {
    const payload = builders.buildWarehousePayload('dev_env_key_123');
    assert.equal(payload.warehouse_type, 'postgres');
    assert.deepStrictEqual(payload.config, { source: 'flagsmith_database' });
    assert.equal(
      payload.credentials,
      undefined,
      'Flagsmith database warehouse takes NO credentials in v2.295.2',
    );
    assert.ok(payload.name, 'payload must include a name');
  });

  it('buildExperimentPayload matches Flagsmith v2.295.2 ExperimentSerializer schema', () => {
    const payload = builders.buildExperimentPayload({
      featureId: 42,
      envId: 7,
      goalMetricId: 99,
      mvOptionId: 105,
    });
    assert.equal(payload.name, 'Quickstart Sandbox vs Static Docs');
    assert.equal(payload.feature, 42);
    assert.ok(payload.hypothesis && payload.hypothesis.length > 10);
    assert.deepStrictEqual(payload.metrics, [
      { metric: 99, expected_direction: 'increase' },
    ]);
    assert.equal(payload.experiment_rollout.enabled, true);
    assert.equal(payload.experiment_rollout.rollout_percentage, 100);
    assert.deepStrictEqual(payload.experiment_rollout.feature_state_value, {
      type: 'string',
      value: 'control_static_docs',
    });
    assert.deepStrictEqual(payload.experiment_rollout.multivariate_feature_state_values, [
      { multivariate_feature_option: 105, percentage_allocation: 50 },
    ]);
  });

  it('formatEnvFile emits complete .env matching .env.example + CLI vars', () => {
    const env = builders.formatEnvFile({
      flagsmithUrl: 'http://localhost:8200',
      token: 'tok_abc',
      orgId: 1,
      projectId: 2,
      devEnvKey: 'dev_key',
      prodEnvKey: 'prod_key',
      devEnvId: 11,
      prodEnvId: 12,
      experimentId: 10,
    });
    for (const key of [
      'FLAGSMITH_URL=http://localhost:8200',
      'FLAGSMITH_API_URL=http://localhost:8200',
      'FLAGSMITH_SDK_API_URL=http://localhost:8200',
      'FLAGSMITH_ADMIN_TOKEN=tok_abc',
      'FLAGSMITH_API_KEY=tok_abc',
      'FLAGSMITH_TOKEN=tok_abc',
      'FLAGSMITH_API_KEY_localhost_8200=tok_abc',
      'FLAGSMITH_ORG_ID=1',
      'FLAGSMITH_PROJECT_ID=2',
      'FLAGSMITH_DEV_ENV_KEY=dev_key',
      'FLAGSMITH_PROD_ENV_KEY=prod_key',
      'FLAGSMITH_DEV_ENV_ID=11',
      'FLAGSMITH_PROD_ENV_ID=12',
      'FLAGSMITH_EXPERIMENT_ID=10',
      'FLAGPILOT_PORT=4300',
    ]) {
      assert.ok(env.includes(key), `.env output must contain ${key}`);
    }
    assert.ok(
      !env.includes('FLAGSMITH_SDK_API_URL=http://localhost:8200/api/v1'),
      'FLAGSMITH_SDK_API_URL must omit /api/v1 because Flagsmith CLI v2 appends it automatically',
    );
  });

  it('toHostSlug matches Flagsmith CLI v2 host scoping and formatEnvFile handles cloud vs hex tokens', () => {
    assert.equal(builders.toHostSlug('http://localhost:8200'), 'localhost_8200');
    assert.equal(builders.toHostSlug('http://127.0.0.1:8200'), '127_0_0_1_8200');
    assert.equal(builders.toHostSlug('https://my-host-1.local:8200'), 'my__host__1_local_8200');

    const cloudEnv = builders.formatEnvFile({
      flagsmithUrl: 'https://api.flagsmith.com',
      token: 'prefix.secret',
      orgId: 1,
      projectId: 2,
      devEnvKey: 'dev_k',
      prodEnvKey: 'prod_k',
    });
    assert.ok(!cloudEnv.includes('FLAGSMITH_API_KEY_api_flagsmith_com'));

    const hexToken = 'd'.repeat(40);
    const hexEnv = builders.formatEnvFile({
      flagsmithUrl: 'http://localhost:8200',
      token: hexToken,
      orgId: 1,
      projectId: 2,
      devEnvKey: 'dev_k',
      prodEnvKey: 'prod_k',
    });
    assert.ok(hexEnv.includes(`FLAGSMITH_ACCESS_TOKEN_localhost_8200=${hexToken}`));
    assert.ok(!hexEnv.includes(`FLAGSMITH_API_KEY_localhost_8200=${hexToken}`));
  });

  it('replaces bootstrap output without discarding Docker settings or saved admin credentials', () => {
    const before = [
      '# Existing Compose settings',
      'POSTGRES_PASSWORD="db#password" # keep the volume credentials',
      'DJANGO_SECRET_KEY=test-django-key',
      'WAREHOUSE_CREDENTIALS_SECRET=test-warehouse-key',
      'FLAGSMITH_PORT=8300',
      'FLAGSMITH_ADMIN_EMAIL=admin@example.test',
      'FLAGSMITH_ADMIN_PASSWORD=test-saved-admin-password',
      'CUSTOM_NOTE="first line',
      'FLAGSMITH_ADMIN_TOKEN=keep this literal line',
      'last line"',
      'export FLAGSMITH_ADMIN_TOKEN="old-token"',
      'FLAGSMITH_ADMIN_TOKEN=older-token',
      'FLAGSMITH_ACCESS_TOKEN_localhost_8300=old-cli-credential',
      '',
    ].join('\r\n');
    const settings = dotenv.parse(before);
    const config = builders.buildComposeConfig(settings);
    assert.equal(config.passwordFromEnv, true);
    assert.equal(config.password, 'test-saved-admin-password');
    assert.equal(config.flagsmithUrl, 'http://localhost:8300');

    const generated = builders.formatEnvFile({
      flagsmithUrl: config.flagsmithUrl,
      token: 'new-token',
      orgId: 1,
      projectId: 2,
      devEnvKey: 'dev_key',
      prodEnvKey: 'prod_key',
    }, settings);
    const obsolete = ['FLAGSMITH_ACCESS_TOKEN_localhost_8300'];
    const merged = builders.mergeEnvFile(before, generated, obsolete);
    const actual = dotenv.parse(merged);
    assert.equal(actual.POSTGRES_PASSWORD, 'db#password');
    assert.equal(actual.DJANGO_SECRET_KEY, settings.DJANGO_SECRET_KEY);
    assert.equal(actual.WAREHOUSE_CREDENTIALS_SECRET, settings.WAREHOUSE_CREDENTIALS_SECRET);
    assert.equal(actual.FLAGSMITH_ADMIN_PASSWORD, settings.FLAGSMITH_ADMIN_PASSWORD);
    assert.equal(actual.CUSTOM_NOTE, settings.CUSTOM_NOTE);
    assert.equal(actual.FLAGSMITH_PORT, '8300');
    assert.equal(actual.FLAGSMITH_ADMIN_TOKEN, 'new-token');
    assert.equal(actual.FLAGSMITH_API_KEY_localhost_8300, 'new-token');
    assert.equal(actual.FLAGSMITH_ACCESS_TOKEN_localhost_8300, undefined);
    assert.ok(merged.includes('# Existing Compose settings\r\n'));
    assert.ok(merged.includes('# keep the volume credentials\r\n'));
    assert.ok(!merged.includes('old-token') && !merged.includes('older-token'));
    assert.equal(builders.mergeEnvFile(merged, generated, obsolete), merged);
  });

  it('shouldApplyFlagStates skips existing features unless --reset-flags is set', () => {
    assert.equal(builders.shouldApplyFlagStates({ existed: false, resetFlags: false }), true);
    assert.equal(builders.shouldApplyFlagStates({ existed: true, resetFlags: false }), false);
    assert.equal(builders.shouldApplyFlagStates({ existed: true, resetFlags: true }), true);
    assert.deepStrictEqual(builders.parseBootstrapArgs([]), { resetFlags: false });
    assert.deepStrictEqual(builders.parseBootstrapArgs(['--reset-flags']), { resetFlags: true });
  });

  it('buildComposeConfig generates non-static random passwords when FLAGSMITH_ADMIN_PASSWORD is unset', () => {
    const prev = process.env.FLAGSMITH_ADMIN_PASSWORD;
    delete process.env.FLAGSMITH_ADMIN_PASSWORD;
    try {
      const a = builders.buildComposeConfig();
      const b = builders.buildComposeConfig();
      assert.equal(a.passwordFromEnv, false);
      assert.ok(a.password.length >= 20, 'generated password should be >= 20 chars');
      assert.notEqual(a.password, b.password, 'generated passwords must be random per invocation');
    } finally {
      if (prev !== undefined) process.env.FLAGSMITH_ADMIN_PASSWORD = prev;
    }
  });
});

// ---------------------------------------------------------------------------
// 3. simulate-traffic.mjs – deterministic seeded functions
// ---------------------------------------------------------------------------
describe('simulate-traffic.mjs pure helpers', () => {
  let sim;

  it('imports pure helpers from simulate-traffic.mjs', async () => {
    sim = await import('../scripts/simulate-traffic.mjs');
    assert.ok(sim, 'module must export');
  });

  it('buildPersonaCohort returns 40 for early phase and 400 for converged phase', () => {
    const early = sim.buildPersonaCohort('early', 42);
    const converged = sim.buildPersonaCohort('converged', 42);
    assert.equal(early.length, 40);
    assert.equal(converged.length, 400);
  });

  it('buildPersonaCohort only uses valid persona types', () => {
    const cohort = sim.buildPersonaCohort('early', 123);
    const validTypes = new Set(['beginner', 'senior', 'mobile_browser']);
    for (const p of cohort) {
      assert.ok(validTypes.has(p.type), `persona type "${p.type}" must be valid`);
    }
  });

  it('buildPersonaCohort is deterministic with same seed and differs across seeds', () => {
    const a = sim.buildPersonaCohort('early', 999);
    const b = sim.buildPersonaCohort('early', 999);
    const c = sim.buildPersonaCohort('early', 1000);
    assert.deepStrictEqual(a, b);
    assert.notDeepStrictEqual(
      a.map((p) => p.type),
      c.map((p) => p.type),
    );
  });

  it('sampleOutcome returns converted boolean and positive latencyMs', () => {
    const result = sim.sampleOutcome('beginner', 'control_static_docs', 0.5);
    assert.equal(typeof result.converted, 'boolean');
    assert.equal(typeof result.latencyMs, 'number');
    assert.ok(result.latencyMs > 0, 'latency must be positive');
  });

  it('sampleOutcome approximates ~31% control vs ~48% variant across personas', () => {
    const personas = ['beginner', 'senior', 'mobile_browser'];
    let controlConv = 0;
    let variantConv = 0;
    const N = 6000;
    for (let i = 0; i < N; i++) {
      const persona = personas[i % personas.length];
      const u = (i + 0.5) / N;
      if (sim.sampleOutcome(persona, 'control_static_docs', u).converted) controlConv++;
      if (sim.sampleOutcome(persona, 'variant_interactive_runner', u).converted) variantConv++;
    }
    const controlRate = controlConv / N;
    const variantRate = variantConv / N;
    assert.ok(
      Math.abs(controlRate - 0.31) < 0.03,
      `control rate ${controlRate} should be ~0.31`,
    );
    assert.ok(
      Math.abs(variantRate - 0.48) < 0.03,
      `variant rate ${variantRate} should be ~0.48`,
    );
  });

  it('early phase (N=40) runSimulation credible interval crosses 0 and stays inconclusive', () => {
    const early = sim.runSimulation('early', 42);
    assert.equal(early.events.length, 40);
    const [ciLow, ciHigh] = early.bayesian.credibleInterval;
    assert.ok(ciLow <= 0, `early CI low (${ciLow}) must cross 0`);
    assert.ok(ciHigh > 0, `early CI high (${ciHigh}) should be > 0`);
    assert.ok(
      early.bayesian.winProbability < 0.95,
      `early win probability (${early.bayesian.winProbability}) should be < 0.95`,
    );
  });

  it('converged phase (N=400) runSimulation achieves >95% win probability and CI > 0', () => {
    const converged = sim.runSimulation('converged', 42);
    assert.equal(converged.events.length, 400);
    assert.ok(
      converged.bayesian.winProbability > 0.95,
      `converged win probability (${converged.bayesian.winProbability}) must be > 0.95`,
    );
    assert.ok(
      converged.bayesian.credibleInterval[0] > 0,
      `converged CI low (${converged.bayesian.credibleInterval[0]}) must be > 0`,
    );
  });

  it('runSimulation is deterministic with same seed', () => {
    const a = sim.runSimulation('early', 777);
    const b = sim.runSimulation('early', 777);
    assert.deepStrictEqual(a, b);
  });

  it('parseFlagAssignment accepts valid enrolled control and variant responses', () => {
    const ctrl = sim.parseFlagAssignment({
      flags: [
        {
          feature: { name: 'onboarding_experience_mode' },
          enabled: true,
          feature_state_value: 'control_static_docs',
          variant: 'control',
          metadata: { experiment: { id: 1, in_experiment: true } },
        },
      ],
    });
    assert.deepStrictEqual(ctrl, {
      enrolled: true,
      variant: 'control_static_docs',
      variantKey: 'control',
    });

    const variant = sim.parseFlagAssignment({
      flags: [
        {
          feature: { name: 'onboarding_experience_mode' },
          enabled: true,
          feature_state_value: 'variant_interactive_runner',
          variant: 'variant_interactive_runner',
          metadata: { experiment: { id: 1, in_experiment: true } },
        },
      ],
    });
    assert.deepStrictEqual(variant, {
      enrolled: true,
      variant: 'variant_interactive_runner',
      variantKey: 'variant_interactive_runner',
    });
  });

  it('parseFlagAssignment rejects missing, disabled, unenrolled, or unknown flag states', () => {
    assert.throws(
      () => sim.parseFlagAssignment({ flags: [] }),
      (err) => err.code === 'MISSING_FLAG',
    );

    assert.throws(
      () =>
        sim.parseFlagAssignment({
          flags: [
            {
              feature: { name: 'onboarding_experience_mode' },
              enabled: false,
              feature_state_value: 'control_static_docs',
            },
          ],
        }),
      (err) => err.code === 'FLAG_DISABLED',
    );

    assert.throws(
      () =>
        sim.parseFlagAssignment({
          flags: [
            {
              feature: { name: 'onboarding_experience_mode' },
              enabled: true,
              feature_state_value: 'control_static_docs',
              metadata: { experiment: { id: 1, in_experiment: false } },
            },
          ],
        }),
      (err) => err.code === 'UNENROLLED',
    );

    assert.throws(
      () =>
        sim.parseFlagAssignment({
          flags: [
            {
              feature: { name: 'onboarding_experience_mode' },
              enabled: true,
              feature_state_value: 'unexpected_value',
            },
          ],
        }),
      (err) => err.code === 'INVALID_VARIANT',
    );
  });

  it('applyEventBatchResponse tracks non-OK HTTP batches and rejected events accurately', () => {
    const state = {
      acceptedTotal: 0,
      rejectedTotal: 0,
      failedBatches: [],
      errors: [],
    };
    sim.applyEventBatchResponse(state, {
      batchIndex: 0,
      batchSize: 50,
      ok: true,
      status: 200,
      data: { accepted: 48, rejected: [{ id: 1 }, { id: 2 }] },
    });
    sim.applyEventBatchResponse(state, {
      batchIndex: 1,
      batchSize: 25,
      ok: false,
      status: 502,
      errorText: 'Bad Gateway',
    });
    assert.equal(state.acceptedTotal, 48);
    assert.equal(state.rejectedTotal, 27);
    assert.equal(state.failedBatches.length, 1);
    assert.equal(state.failedBatches[0].status, 502);
    assert.equal(state.errors.length, 2);
  });
});

// ---------------------------------------------------------------------------
// 4. Bayesian Beta-Binomial math deep verification
// ---------------------------------------------------------------------------
describe('Bayesian Beta-Binomial math', () => {
  let computeBayesianSummary;

  it('loads computeBayesianSummary', async () => {
    const sim = await import('../scripts/simulate-traffic.mjs');
    computeBayesianSummary = sim.computeBayesianSummary;
  });

  it('equal groups produce ~50% win probability and CI crossing 0', () => {
    const s = computeBayesianSummary({
      controlTrials: 100,
      controlConversions: 30,
      variantTrials: 100,
      variantConversions: 30,
    });
    assert.ok(s.winProbability > 0.45 && s.winProbability < 0.55);
    assert.ok(s.credibleInterval[0] < 0 && s.credibleInterval[1] > 0);
    assert.ok(Math.abs(s.lift) < 0.05);
  });

  it('overwhelming variant advantage produces >99% win probability', () => {
    const s = computeBayesianSummary({
      controlTrials: 500,
      controlConversions: 50,
      variantTrials: 500,
      variantConversions: 250,
    });
    assert.ok(s.winProbability > 0.99);
    assert.ok(s.credibleInterval[0] > 0);
  });

  it('handles zero conversions and single-trial edge cases gracefully', () => {
    const z = computeBayesianSummary({
      controlTrials: 10,
      controlConversions: 0,
      variantTrials: 10,
      variantConversions: 0,
    });
    assert.ok(z.winProbability >= 0 && z.winProbability <= 1);
    assert.ok(Number.isFinite(z.lift));

    const single = computeBayesianSummary({
      controlTrials: 1,
      controlConversions: 0,
      variantTrials: 1,
      variantConversions: 1,
    });
    assert.ok(single.winProbability > 0.5);
  });
});
