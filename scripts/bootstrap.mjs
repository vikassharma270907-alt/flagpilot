#!/usr/bin/env node
// scripts/bootstrap.mjs — Idempotent Flagsmith v2.295.2 bootstrap for FlagPilot
// Pure helpers are exported for offline testing.

import { randomBytes } from 'node:crypto';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

// ---------------------------------------------------------------------------
// Pure helper builders (exported for tests)
// ---------------------------------------------------------------------------

/**
 * Generates a strong random admin password distinct from FlagPilot/Release/Operator
 * so Django's UserAttributeSimilarityValidator passes without a weak static literal.
 */
export function generateSecurePassword() {
  const raw = randomBytes(18)
    .toString('base64url')
    .replace(/flagpilot|release|operator|admin/gi, 'Xk7m');
  return `${raw}!9Az`;
}

/**
 * Parses CLI flags for bootstrap.mjs.
 */
export function parseBootstrapArgs(argv = process.argv.slice(2)) {
  return {
    resetFlags: argv.includes('--reset-flags'),
  };
}

/**
 * Returns true when Dev/Prod feature states should be written during bootstrap.
 * Existing features keep their configured states unless --reset-flags is passed.
 */
export function shouldApplyFlagStates({ existed, resetFlags = false }) {
  return !existed || Boolean(resetFlags);
}

/**
 * Returns the base configuration used by the bootstrap process.
 */
export function buildComposeConfig() {
  const flagsmithUrl = process.env.FLAGSMITH_URL || 'http://localhost:8200';
  const envPassword = process.env.FLAGSMITH_ADMIN_PASSWORD;
  const hasEnvPassword = Boolean(envPassword && envPassword.trim());
  return {
    flagsmithUrl,
    email: process.env.FLAGSMITH_ADMIN_EMAIL || 'admin@flagpilot.dev',
    password: hasEnvPassword ? envPassword : generateSecurePassword(),
    passwordFromEnv: hasEnvPassword,
    firstName: 'Release',
    lastName: 'Operator',
    orgName: 'FlagPilot',
    projectName: 'FlagPilot Demo',
    environments: ['Development', 'Production'],
    featureFlags: [
      { name: 'ai_diff_preview', devEnabled: true, prodEnabled: false },
      { name: 'checkout_instant_retry', devEnabled: true, prodEnabled: true },
      { name: 'rate_limiter_v2', devEnabled: true, prodEnabled: false },
      { name: 'stale_legacy_banner', devEnabled: false, prodEnabled: true },
    ],
    mvFeature: {
      name: 'onboarding_experience_mode',
      controlValue: 'control_static_docs',
      variants: [
        { value: 'control_static_docs', key: 'control', weight: 50 },
        { value: 'variant_interactive_runner', key: 'variant_interactive_runner', weight: 50 },
      ],
    },
    metric: {
      name: 'first_eval_success',
      type: 'occurrence',
      direction: 'up',
    },
    experimentName: 'Quickstart Sandbox vs Static Docs',
  };
}

/**
 * Builds the Flagsmith v2.295.2 self-hosted Postgres warehouse connection payload.
 * Self-hosted Flagsmith database storage uses config={"source":"flagsmith_database"}
 * with no credentials field (credentials validation rejects non-null values).
 * @param {string} envKey - The environment API key
 */
export function buildWarehousePayload(envKey) {
  return {
    warehouse_type: 'postgres',
    name: `Flagsmith database - ${envKey ? 'Development' : 'Environment'}`,
    config: { source: 'flagsmith_database' },
  };
}

/**
 * Builds a Flagsmith v2.295.2 experiment creation payload.
 * @param {{ featureId: number, envId?: number, goalMetricId?: number, mvOptionId?: number }} opts
 */
export function buildExperimentPayload({ featureId, goalMetricId, mvOptionId }) {
  return {
    name: 'Quickstart Sandbox vs Static Docs',
    hypothesis:
      'An interactive quickstart runner increases first-evaluation completion compared to static docs.',
    feature: featureId,
    metrics: goalMetricId
      ? [{ metric: goalMetricId, expected_direction: 'increase' }]
      : [],
    experiment_rollout: {
      enabled: true,
      rollout_percentage: 100,
      feature_state_value: {
        type: 'string',
        value: 'control_static_docs',
      },
      multivariate_feature_state_values: mvOptionId
        ? [{ multivariate_feature_option: mvOptionId, percentage_allocation: 50 }]
        : [],
      audience: {
        match: 'any',
        segment_ids: [],
      },
    },
  };
}

export function toHostSlug(flagsmithUrl) {
  try {
    const parsed = new URL(flagsmithUrl);
    return parsed.host.replace(/-/g, '__').replace(/[.:]/g, '_');
  } catch {
    return 'localhost_8200';
  }
}

/**
 * Formats a .env file string from bootstrap results.
 */
export function formatEnvFile({
  flagsmithUrl,
  token,
  orgId,
  projectId,
  devEnvKey,
  prodEnvKey,
  devEnvId = '',
  prodEnvId = '',
  experimentId = 0,
}) {
  const port = process.env.FLAGSMITH_PORT || '8200';
  const taskPort = process.env.FLAGSMITH_TASK_PORT || '8201';
  const appPort = process.env.FLAGPILOT_PORT || '4300';
  const cleanUrl = String(flagsmithUrl || 'http://localhost:8200').replace(/\/+$/, '');
  const hostSlug = toHostSlug(cleanUrl);
  const isCloud = hostSlug === 'api_flagsmith_com';
  const isHexUserToken = /^[0-9a-fA-F]{40}$/.test(String(token || '').trim());
  const hostScopedLine = isCloud
    ? null
    : `${isHexUserToken ? 'FLAGSMITH_ACCESS_TOKEN' : 'FLAGSMITH_API_KEY'}_${hostSlug}=${token}`;
  return [
    '# Auto-generated by FlagPilot bootstrap — do NOT commit',
    `FLAGSMITH_PORT=${port}`,
    `FLAGSMITH_TASK_PORT=${taskPort}`,
    `FLAGSMITH_URL=${cleanUrl}`,
    `FLAGSMITH_API_URL=${cleanUrl}`,
    `FLAGSMITH_SDK_API_URL=${cleanUrl}`,
    `FLAGSMITH_ADMIN_TOKEN=${token}`,
    `FLAGSMITH_API_KEY=${token}`,
    `FLAGSMITH_TOKEN=${token}`,
    ...(hostScopedLine ? [hostScopedLine] : []),
    `FLAGSMITH_ORG_ID=${orgId}`,
    `FLAGSMITH_PROJECT_ID=${projectId}`,
    `FLAGSMITH_DEV_ENV_KEY=${devEnvKey}`,
    `FLAGSMITH_PROD_ENV_KEY=${prodEnvKey}`,
    `FLAGSMITH_DEV_ENV_ID=${devEnvId}`,
    `FLAGSMITH_PROD_ENV_ID=${prodEnvId}`,
    `FLAGSMITH_EXPERIMENT_ID=${experimentId}`,
    `FLAGPILOT_PORT=${appPort}`,
    `VITE_API_URL=http://localhost:${appPort}`,
    '',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------
function authHeader(token) {
  if (!token) return undefined;
  return /^[0-9a-fA-F]{40}$/.test(token) ? `Token ${token}` : `Api-Key ${token}`;
}

async function api(method, url, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  const auth = authHeader(token);
  if (auth) headers['Authorization'] = auth;
  const opts = { method, headers, signal: AbortSignal.timeout(15000) };
  if (body !== undefined && body !== null) opts.body = JSON.stringify(body);
  const res = await fetch(url, opts);
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data, ok: res.ok };
}

async function waitForHealth(baseUrl, maxRetries = 60) {
  const url = `${baseUrl}/health/`;
  for (let i = 0; i < maxRetries; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (res.ok) {
        console.log(`✓ Flagsmith healthy at ${baseUrl}`);
        return;
      }
    } catch {
      // not ready yet
    }
    console.log(`  waiting for Flagsmith... (${i + 1}/${maxRetries})`);
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`Flagsmith not healthy after ${maxRetries} retries at ${baseUrl}`);
}

function readExistingEnvToken() {
  const envPath = join(ROOT, '.env');
  if (!existsSync(envPath)) return null;
  try {
    const content = readFileSync(envPath, 'utf8');
    const match = content.match(/^FLAGSMITH_ADMIN_TOKEN=(.+)$/m);
    return match ? match[1].trim() || null : null;
  } catch {
    return null;
  }
}

async function setFeatureState(baseUrl, envKey, featureId, enabled, token) {
  const statesRes = await api(
    'GET',
    `${baseUrl}/api/v1/environments/${envKey}/featurestates/?feature=${featureId}`,
    null,
    token,
  );
  const state = (statesRes.data?.results || statesRes.data || [])[0];
  if (!state) return;
  if (state.enabled === enabled) return;
  const patchRes = await api(
    'PATCH',
    `${baseUrl}/api/v1/environments/${envKey}/featurestates/${state.id}/`,
    { feature: featureId, enabled },
    token,
  );
  if (!patchRes.ok) {
    console.warn(`  Warning: failed to set feature ${featureId} enabled=${enabled} in ${envKey}: ${patchRes.status}`);
  }
}

// ---------------------------------------------------------------------------
// Bootstrap orchestrator
// ---------------------------------------------------------------------------
async function bootstrap() {
  const cfg = buildComposeConfig();
  const { resetFlags } = parseBootstrapArgs();
  const { flagsmithUrl, email, password, passwordFromEnv, firstName, lastName, orgName, projectName } = cfg;

  console.log('FlagPilot Bootstrap starting...');

  // 1. Wait for health
  await waitForHealth(flagsmithUrl);

  // 2. Reuse valid .env token if present, otherwise sign up or log in
  let userToken = readExistingEnvToken();
  if (userToken) {
    const verifyRes = await api('GET', `${flagsmithUrl}/api/v1/organisations/`, null, userToken);
    if (verifyRes.ok) {
      console.log('✓ Reusing existing valid admin token from .env');
    } else {
      userToken = null;
    }
  }

  if (!userToken) {
    const signupRes = await api('POST', `${flagsmithUrl}/api/v1/auth/users/`, {
      email,
      password,
      re_password: password,
      first_name: firstName,
      last_name: lastName,
    });
    if (signupRes.ok || signupRes.status === 201) {
      console.log(
        passwordFromEnv
          ? '✓ Admin user created'
          : '✓ Admin user created (generated random password for fresh setup)',
      );
      userToken = signupRes.data?.key || signupRes.data?.token;
    }
    if (!userToken) {
      if (!passwordFromEnv) {
        throw new Error(
          `Admin user "${email}" already exists or signup failed (${signupRes.status}: ${JSON.stringify(signupRes.data)}), and FLAGSMITH_ADMIN_PASSWORD is not set. Set FLAGSMITH_ADMIN_PASSWORD or provide a valid FLAGSMITH_ADMIN_TOKEN in .env.`,
        );
      }
      const loginRes = await api('POST', `${flagsmithUrl}/api/v1/auth/login/`, {
        email,
        password,
      });
      if (!loginRes.ok) {
        throw new Error(
          `Signup (${signupRes.status}: ${JSON.stringify(signupRes.data)}) & Login (${loginRes.status}: ${JSON.stringify(loginRes.data)}) both failed`,
        );
      }
      userToken = loginRes.data?.key || loginRes.data?.token;
      console.log('✓ Admin user authenticated');
    }
  }
  if (!userToken) throw new Error('No auth token received from Flagsmith');

  // 3. Create or find Organisation
  const orgsRes = await api('GET', `${flagsmithUrl}/api/v1/organisations/`, null, userToken);
  const orgList = orgsRes.data?.results || orgsRes.data || [];
  let org = Array.isArray(orgList) ? orgList.find((o) => o.name === orgName) : null;
  if (!org) {
    const createOrgRes = await api(
      'POST',
      `${flagsmithUrl}/api/v1/organisations/`,
      { name: orgName },
      userToken,
    );
    if (!createOrgRes.ok) {
      throw new Error(`Organisation creation failed (${createOrgRes.status}): ${JSON.stringify(createOrgRes.data)}`);
    }
    org = createOrgRes.data;
    console.log(`✓ Organisation "${orgName}" created (id=${org.id})`);
  } else {
    console.log(`✓ Organisation "${orgName}" found (id=${org.id})`);
  }

  // 4. Create or find Project
  const projsRes = await api(
    'GET',
    `${flagsmithUrl}/api/v1/projects/?organisation=${org.id}`,
    null,
    userToken,
  );
  const projects = projsRes.data?.results || projsRes.data || [];
  let project = Array.isArray(projects) ? projects.find((p) => p.name === projectName) : null;
  if (!project) {
    const createProjRes = await api(
      'POST',
      `${flagsmithUrl}/api/v1/projects/`,
      { name: projectName, organisation: org.id },
      userToken,
    );
    if (!createProjRes.ok) {
      throw new Error(`Project creation failed (${createProjRes.status}): ${JSON.stringify(createProjRes.data)}`);
    }
    project = createProjRes.data;
    console.log(`✓ Project "${projectName}" created (id=${project.id})`);
  } else {
    console.log(`✓ Project "${projectName}" found (id=${project.id})`);
  }

  // 5. Find or create Development and Production environments
  let envsRes = await api(
    'GET',
    `${flagsmithUrl}/api/v1/environments/?project=${project.id}`,
    null,
    userToken,
  );
  let envs = envsRes.data?.results || envsRes.data || [];
  for (const envName of cfg.environments) {
    if (!envs.find((e) => e.name === envName)) {
      await api(
        'POST',
        `${flagsmithUrl}/api/v1/environments/`,
        { name: envName, project: project.id },
        userToken,
      );
    }
  }
  envsRes = await api(
    'GET',
    `${flagsmithUrl}/api/v1/environments/?project=${project.id}`,
    null,
    userToken,
  );
  envs = envsRes.data?.results || envsRes.data || [];
  const devEnv = envs.find((e) => e.name === 'Development');
  const prodEnv = envs.find((e) => e.name === 'Production');
  if (!devEnv || !prodEnv) {
    throw new Error(`Missing environments. Found: ${envs.map((e) => e.name).join(', ')}`);
  }
  console.log(`✓ Environments: Dev=${devEnv.api_key}, Prod=${prodEnv.api_key}`);

  // 6. Ensure Organisation Admin Master API key (reusing valid Master API key from .env if present)
  let adminToken = readExistingEnvToken();
  if (adminToken && /^[0-9a-fA-F]{40}$/.test(adminToken)) {
    adminToken = null;
  }
  if (adminToken) {
    const verifyRes = await api('GET', `${flagsmithUrl}/api/v1/organisations/`, null, adminToken);
    if (!verifyRes.ok) adminToken = null;
  }
  if (!adminToken) {
    const createKeyRes = await api(
      'POST',
      `${flagsmithUrl}/api/v1/organisations/${org.id}/master-api-keys/`,
      { name: 'FlagPilot Bootstrap Admin Key', is_admin: true },
      userToken,
    );
    if (createKeyRes.ok && createKeyRes.data?.key) {
      adminToken = createKeyRes.data.key;
      console.log('✓ Organisation Master API key created');
    } else {
      adminToken = userToken;
      console.log('✓ Using authenticated admin user token');
    }
  } else {
    console.log('✓ Reusing existing valid admin token from .env');
  }

  // 7. Connect built-in Flagsmith Postgres Warehouse on Development environment
  const existingWhRes = await api(
    'GET',
    `${flagsmithUrl}/api/v1/environments/${devEnv.api_key}/warehouse-connections/`,
    null,
    userToken,
  );
  const existingWh = existingWhRes.data?.results || existingWhRes.data || [];
  if (Array.isArray(existingWh) && existingWh.length > 0) {
    console.log(`✓ Postgres Warehouse already connected (id=${existingWh[0].id})`);
  } else {
    const whRes = await api(
      'POST',
      `${flagsmithUrl}/api/v1/environments/${devEnv.api_key}/warehouse-connections/`,
      buildWarehousePayload(devEnv.api_key),
      userToken,
    );
    if (whRes.ok || whRes.status === 201 || whRes.status === 409) {
      console.log('✓ Postgres Warehouse connected on Development environment');
    } else {
      console.warn(`  Warehouse connection returned ${whRes.status}: ${JSON.stringify(whRes.data)}`);
    }
  }

  // 8. Create standard project flags with differentiated Dev vs Prod states
  const featureIds = {};
  for (const flag of cfg.featureFlags) {
    const existing = await api(
      'GET',
      `${flagsmithUrl}/api/v1/projects/${project.id}/features/?search=${encodeURIComponent(flag.name)}`,
      null,
      userToken,
    );
    const found = (existing.data?.results || existing.data || []).find(
      (f) => f.name === flag.name,
    );
    const existed = Boolean(found);
    if (!existed) {
      const createRes = await api(
        'POST',
        `${flagsmithUrl}/api/v1/projects/${project.id}/features/`,
        {
          name: flag.name,
          type: 'STANDARD',
          default_enabled: flag.devEnabled,
        },
        userToken,
      );
      if (!createRes.ok) {
        throw new Error(`Feature "${flag.name}" failed (${createRes.status}): ${JSON.stringify(createRes.data)}`);
      }
      featureIds[flag.name] = createRes.data.id;
      console.log(`✓ Feature "${flag.name}" created (id=${createRes.data.id})`);
    } else {
      featureIds[flag.name] = found.id;
      console.log(`✓ Feature "${flag.name}" found (id=${found.id})`);
    }

    if (shouldApplyFlagStates({ existed, resetFlags })) {
      await setFeatureState(flagsmithUrl, devEnv.api_key, featureIds[flag.name], flag.devEnabled, userToken);
      await setFeatureState(flagsmithUrl, prodEnv.api_key, featureIds[flag.name], flag.prodEnabled, userToken);
    } else {
      console.log(`  Preserving existing Dev/Prod states for "${flag.name}" (pass --reset-flags to overwrite)`);
    }
  }

  // 9. Create multivariate feature onboarding_experience_mode (50% control / 50% variant)
  const mvSearch = await api(
    'GET',
    `${flagsmithUrl}/api/v1/projects/${project.id}/features/?search=${encodeURIComponent(cfg.mvFeature.name)}`,
    null,
    userToken,
  );
  const mvFound = (mvSearch.data?.results || mvSearch.data || []).find(
    (f) => f.name === cfg.mvFeature.name,
  );
  const mvExisted = Boolean(mvFound);
  let mvFeatureId = mvFound?.id;
  if (!mvFeatureId) {
    const mvRes = await api(
      'POST',
      `${flagsmithUrl}/api/v1/projects/${project.id}/features/`,
      {
        name: cfg.mvFeature.name,
        type: 'MULTIVARIATE',
        default_enabled: true,
        initial_value: cfg.mvFeature.controlValue,
      },
      userToken,
    );
    if (!mvRes.ok) {
      throw new Error(`MV Feature failed (${mvRes.status}): ${JSON.stringify(mvRes.data)}`);
    }
    mvFeatureId = mvRes.data.id;
    console.log(`✓ MV Feature "${cfg.mvFeature.name}" created (id=${mvFeatureId})`);
  } else {
    console.log(`✓ MV Feature "${cfg.mvFeature.name}" found (id=${mvFeatureId})`);
  }

  // Ensure keyed multivariate option (variant_interactive_runner at 50%; remaining 50% is control)
  const mvOptsRes = await api(
    'GET',
    `${flagsmithUrl}/api/v1/projects/${project.id}/features/${mvFeatureId}/mv-options/`,
    null,
    userToken,
  );
  const mvOpts = mvOptsRes.data?.results || mvOptsRes.data || [];
  let mvOption = Array.isArray(mvOpts)
    ? mvOpts.find(
        (o) =>
          o.key === 'variant_interactive_runner' ||
          o.string_value === 'variant_interactive_runner',
      )
    : null;
  if (!mvOption) {
    const optRes = await api(
      'POST',
      `${flagsmithUrl}/api/v1/projects/${project.id}/features/${mvFeatureId}/mv-options/`,
      {
        feature: mvFeatureId,
        type: 'unicode',
        string_value: 'variant_interactive_runner',
        key: 'variant_interactive_runner',
        default_percentage_allocation: 50,
      },
      userToken,
    );
    if (!optRes.ok) {
      throw new Error(`MV option creation failed (${optRes.status}): ${JSON.stringify(optRes.data)}`);
    }
    mvOption = optRes.data;
    console.log(`✓ MV Option "variant_interactive_runner" created (id=${mvOption.id}, 50%)`);
  } else {
    console.log(`✓ MV Option "variant_interactive_runner" found (id=${mvOption.id})`);
  }

  if (shouldApplyFlagStates({ existed: mvExisted, resetFlags })) {
    await setFeatureState(flagsmithUrl, devEnv.api_key, mvFeatureId, true, userToken);
    await setFeatureState(flagsmithUrl, prodEnv.api_key, mvFeatureId, false, userToken);
  } else {
    console.log(`  Preserving existing Dev/Prod states for "${cfg.mvFeature.name}" (pass --reset-flags to overwrite)`);
  }

  // 10. Create or find metric first_eval_success on Development environment
  const metricsRes = await api(
    'GET',
    `${flagsmithUrl}/api/v1/environments/${devEnv.api_key}/experiment-metrics/?q=${encodeURIComponent(cfg.metric.name)}`,
    null,
    userToken,
  );
  const metrics = metricsRes.data?.results || metricsRes.data || [];
  let metric = Array.isArray(metrics) ? metrics.find((m) => m.name === cfg.metric.name) : null;
  if (!metric) {
    const createMetricRes = await api(
      'POST',
      `${flagsmithUrl}/api/v1/environments/${devEnv.api_key}/experiment-metrics/`,
      {
        name: cfg.metric.name,
        description: 'Developer completed first Flagsmith SDK evaluation',
        aggregation: cfg.metric.type,
        direction: cfg.metric.direction,
        definition: { version: 1, event: cfg.metric.name },
      },
      userToken,
    );
    if (!createMetricRes.ok) {
      throw new Error(`Metric creation failed (${createMetricRes.status}): ${JSON.stringify(createMetricRes.data)}`);
    }
    metric = createMetricRes.data;
    console.log(`✓ Metric "${cfg.metric.name}" created (id=${metric.id})`);
  } else {
    console.log(`✓ Metric "${cfg.metric.name}" found (id=${metric.id})`);
  }

  // 11. Create and start Experiment on Development environment
  const expsRes = await api(
    'GET',
    `${flagsmithUrl}/api/v1/environments/${devEnv.api_key}/experiments/`,
    null,
    userToken,
  );
  const experiments = expsRes.data?.results || expsRes.data || [];
  let experiment = Array.isArray(experiments)
    ? experiments.find(
        (e) =>
          e.name === cfg.experimentName ||
          (e.feature?.id === mvFeatureId && e.status !== 'completed'),
      )
    : null;
  if (!experiment) {
    const expPayload = buildExperimentPayload({
      featureId: mvFeatureId,
      envId: devEnv.id,
      goalMetricId: metric.id,
      mvOptionId: mvOption.id,
    });
    const expRes = await api(
      'POST',
      `${flagsmithUrl}/api/v1/environments/${devEnv.api_key}/experiments/`,
      expPayload,
      userToken,
    );
    if (!expRes.ok) {
      throw new Error(`Experiment creation failed (${expRes.status}): ${JSON.stringify(expRes.data)}`);
    }
    experiment = expRes.data;
    console.log(`✓ Experiment "${cfg.experimentName}" created (id=${experiment.id})`);
  } else {
    console.log(`✓ Experiment "${experiment.name}" found (id=${experiment.id}, status=${experiment.status})`);
  }

  if (experiment.status === 'created') {
    const startRes = await api(
      'POST',
      `${flagsmithUrl}/api/v1/environments/${devEnv.api_key}/experiments/${experiment.id}/start/`,
      {},
      userToken,
    );
    if (startRes.ok) {
      console.log('✓ Experiment started (status=running)');
    } else {
      console.warn(`  Experiment start returned ${startRes.status}: ${JSON.stringify(startRes.data)}`);
    }
  }

  // 12. Write .env file (gitignored)
  const envContent = formatEnvFile({
    flagsmithUrl,
    token: adminToken,
    orgId: org.id,
    projectId: project.id,
    devEnvKey: devEnv.api_key,
    prodEnvKey: prodEnv.api_key,
    devEnvId: devEnv.id,
    prodEnvId: prodEnv.id,
    experimentId: experiment.id,
  });
  writeFileSync(join(ROOT, '.env'), envContent, 'utf8');
  console.log('✓ .env file written');

  // 13. Write flagsmith.json compatible with Flagsmith CLI v2
  const flagsmithJson = {
    apiUrl: flagsmithUrl,
    sdkApiUrl: flagsmithUrl,
    organisation: orgName,
    project: projectName,
    environment: devEnv.api_key,
  };
  writeFileSync(join(ROOT, 'flagsmith.json'), JSON.stringify(flagsmithJson, null, 2) + '\n', 'utf8');
  console.log('✓ flagsmith.json written');

  console.log('\nFlagPilot Bootstrap complete');
  console.log(`  Flagsmith UI: ${flagsmithUrl}`);
  console.log(`  Dev env key:  ${devEnv.api_key}`);
  console.log(`  Prod env key: ${prodEnv.api_key}`);
  console.log(`  Experiment:   id=${experiment.id}`);
}

// ---------------------------------------------------------------------------
// Entry point guard
// ---------------------------------------------------------------------------
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  bootstrap().catch((err) => {
    console.error('Bootstrap failed:', err);
    process.exit(1);
  });
}
