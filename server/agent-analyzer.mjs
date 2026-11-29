// server/agent-analyzer.mjs — Autonomous Flagsmith Release & Incident Analyzer (Tracks 01, 02, 04)
// CRITICAL SAFETY INVARIANT:
// Analysis NEVER mutates Flagsmith directly. It only proposes PENDING actions via approvalEngine.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeBayesianPosterior,
  getConfig,
  resolveFlagsmithCli,
  runCliJson,
} from './flagsmith-client.mjs';

const execFileAsync = promisify(execFile);

export function computeBayesianMetrics({ control, variant }) {
  const ctrlConv = Number(control?.conversions ?? control?.successes ?? 0);
  const ctrlTotal = Number(control?.total ?? control?.trials ?? control?.n ?? 0);
  const varConv = Number(variant?.conversions ?? variant?.successes ?? 0);
  const varTotal = Number(variant?.total ?? variant?.trials ?? variant?.n ?? 0);

  return computeBayesianPosterior({
    controlConversions: ctrlConv,
    controlTotal: ctrlTotal,
    variantConversions: varConv,
    variantTotal: varTotal,
  });
}

async function safeGitLog(workspaceRoot, maxCount = 15) {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['log', `-n`, String(maxCount), '--oneline'],
      { cwd: workspaceRoot, timeout: 5000, shell: false }
    );
    return stdout
      .trim()
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

async function queryCliFlagContext(flagName) {
  const cli = resolveFlagsmithCli();
  if (!cli) return null;
  const cfg = getConfig();
  if (!cfg.adminToken || !cfg.devEnvKey) return null;
  try {
    return await runCliJson([
      'flag',
      'get',
      flagName,
      '--json',
      '--jq',
      '{enabled,value,segments:(.segment_overrides // 0)}',
      '-e',
      cfg.devEnvKey,
      '--api-url',
      cfg.flagsmithUrl,
      '--no-input',
    ]);
  } catch {
    return null;
  }
}

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .split('_')
    .filter((t) => t.length >= 2);
}

function matchFlagFromQuery(query, flagNames, codeRefs, gitCommits) {
  const normalizedQuery = String(query || '').toLowerCase().replace(/[-\s]+/g, '_');
  const queryTokens = new Set(tokenize(query));

  // 1. Direct match or substring match against Flagsmith flags
  for (const name of flagNames) {
    const low = name.toLowerCase();
    if (low === normalizedQuery || normalizedQuery.includes(low) || low.includes(normalizedQuery)) {
      return name;
    }
  }

  // 2. Token overlap scoring across flags + code refs + git log
  let bestFlag = null;
  let bestScore = 0;

  for (const name of flagNames) {
    const flagTokens = tokenize(name);
    let score = 0;
    for (const ft of flagTokens) {
      if (queryTokens.has(ft)) score += 3;
      else {
        for (const qt of queryTokens) {
          if (ft.includes(qt) || qt.includes(ft)) score += 2;
        }
      }
    }
    if (codeRefs.some((r) => r.flagName === name)) score += 1;
    if (gitCommits.some((c) => c.toLowerCase().includes(name.toLowerCase()))) score += 1;

    if (score > bestScore) {
      bestScore = score;
      bestFlag = name;
    }
  }

  if (bestFlag && bestScore >= 2) return bestFlag;

  // 3. Fallback: match from code references directly
  for (const ref of codeRefs) {
    const refTokens = tokenize(ref.flagName);
    if (refTokens.some((t) => queryTokens.has(t))) {
      return ref.flagName;
    }
  }

  return flagNames[0] || 'checkout_instant_retry';
}

function buildRemovalDiff(featureName, losingVariant, winningVariant, codeLocations, workspaceRoot) {
  const targetRef = codeLocations.find((loc) => loc.includes('ExperimentSandbox')) || codeLocations[0] || 'src/views/ExperimentSandbox.jsx:56';
  const [relFile] = targetRef.split(':');
  const absFile = path.join(workspaceRoot, relFile);

  let snippet = `- if (flagMode === '${losingVariant}') { renderStaticDocs(); }\n+ // Graduated ${winningVariant} to 100% — remove ${losingVariant} branch`;
  if (fs.existsSync(absFile)) {
    const lines = fs.readFileSync(absFile, 'utf-8').split('\n');
    const matchIdx = lines.findIndex((l) => l.includes(losingVariant));
    if (matchIdx !== -1) {
      const start = Math.max(0, matchIdx - 1);
      const end = Math.min(lines.length, matchIdx + 4);
      const removed = lines.slice(start, end).map((l) => `- ${l}`).join('\n');
      snippet = `--- a/${relFile}\n+++ b/${relFile}\n@@ -${start + 1},${end - start} +${start + 1},1 @@\n${removed}\n+ {/* Graduated ${winningVariant} for ${featureName} */}`;
    }
  }
  return snippet;
}

function toUiApproval(proposal, extras = {}) {
  return {
    id: proposal.id,
    type: proposal.action === 'graduate_experiment' ? 'graduation' : 'killswitch',
    action: proposal.action,
    status: proposal.status.toLowerCase(),
    diagnostic: extras.diagnostic || proposal.analysis?.summary || '',
    command: proposal.command,
    rollbackCommand: proposal.rollbackCommand,
    blastRadius: extras.blastRadius || proposal.metadata?.blastRadius || { dev: 'No change', prod: 'Pending review' },
    codeLocations: extras.codeLocations || proposal.metadata?.codeLocations || [],
    removalDiff: extras.removalDiff || proposal.metadata?.removalDiff || null,
    githubIssueMarkdown: extras.githubIssueMarkdown || proposal.metadata?.githubIssueMarkdown || null,
    createdAt: proposal.createdAt,
  };
}

const graduationTarget = {
  featureName: 'onboarding_experience_mode',
  winningVariant: 'variant_interactive_runner',
  losingVariant: 'control_static_docs',
};

export function isConfiguredGraduationTarget(target) {
  return Object.entries(graduationTarget).every(([key, value]) => target?.[key] === value);
}

export function passesGraduationGate(metrics) {
  const probability = metrics?.winProbability;
  const { lower, upper } = metrics?.credibleInterval ?? {};
  return Number.isFinite(probability) && probability >= 0.95 && probability <= 1 &&
    Number.isFinite(lower) && lower > 0 && Number.isFinite(upper) && upper >= lower;
}

export function createAgentAnalyzer({
  flagsmithClient,
  driftScanner,
  approvalEngine,
  getLatestSimulation = () => null,
  workspaceRoot = process.cwd(),
}) {
  return {
    async analyze(workflow, params = {}) {
      if (workflow === 'graduate_experiment') {
        return analyzeGraduation(params);
      }
      if (workflow === 'incident_killswitch') {
        return analyzeKillSwitch(params);
      }
      throw new Error(`Unsupported workflow "${workflow}"`);
    },
  };

  async function analyzeGraduation(params) {
    const featureName = params.experiment || params.featureName || graduationTarget.featureName;
    const winningVariant = params.winningVariant || graduationTarget.winningVariant;
    const losingVariant = params.losingVariant || graduationTarget.losingVariant;

    // 1. Obtain Bayesian metrics from explicit input, live Flagsmith, or latest simulation
    let bayesian = null;
    let dataSource = 'none';

    if (params.experimentData?.control && params.experimentData?.variant) {
      bayesian = computeBayesianMetrics(params.experimentData);
      dataSource = 'provided';
    } else if (params.metrics && typeof params.metrics.winProbability === 'number' && params.metrics.credibleInterval) {
      bayesian = {
        ...params.metrics,
        converged: passesGraduationGate(params.metrics),
      };
      dataSource = 'provided';
    } else {
      const summary = await flagsmithClient.getExperimentSummary();
      if (summary?.source === 'live' && summary.metrics?.source === 'live') {
        bayesian = summary.metrics;
        dataSource = isConfiguredGraduationTarget({ featureName, winningVariant, losingVariant })
          ? 'live'
          : 'different_experiment';
      } else {
        const sim = getLatestSimulation();
        if (sim?.bayesian) {
          bayesian = sim.bayesian;
          dataSource = 'simulated_preview';
        } else if (summary?.metrics && typeof summary.metrics.winProbability === 'number') {
          bayesian = summary.metrics;
          dataSource = 'simulated_preview';
        } else {
          bayesian = computeBayesianMetrics({
            control: { conversions: 0, total: 0 },
            variant: { conversions: 0, total: 0 },
          });
          dataSource = 'none';
        }
      }
    }

    // 2. Enforce Bayesian Safety Gate: winProbability >= 0.95 AND ci.lower > 0
    const winProb = Number(bayesian.winProbability ?? 0);
    const ciLower = Number(bayesian.credibleInterval?.lower ?? -1);
    const ciUpper = Number(bayesian.credibleInterval?.upper ?? 1);

    if (!passesGraduationGate(bayesian)) {
      const reasons = [];
      if (winProb < 0.95) {
        reasons.push(`win probability ${(winProb * 100).toFixed(1)}% is below 95.0% threshold`);
      }
      if (ciLower <= 0) {
        reasons.push(`95% credible interval [${ciLower.toFixed(4)}, ${ciUpper.toFixed(4)}] crosses or includes zero`);
      }
      if (reasons.length === 0) reasons.push('the statistical bounds are invalid');
      const explanation = `Bayesian safety gate blocked rollout for "${featureName}": ${reasons.join(' and ')}. Collect more samples before graduating.`;

      return {
        workflow: 'graduate_experiment',
        blockedBySafetyGate: true,
        reason: explanation,
        dataSource,
        bayesian,
        proposal: null,
        approval: null,
        analysis: {
          summary: explanation,
          featureName,
          winProbability: winProb,
          credibleInterval: { lower: ciLower, upper: ciUpper },
        },
      };
    }

    // 3. Converged -> scan code call sites + git log + blast radius
    let codeRefs = [];
    try {
      if (typeof driftScanner.scanDirectory === 'function') {
        codeRefs = await driftScanner.scanDirectory('src/', workspaceRoot);
      } else if (typeof driftScanner.scan === 'function') {
        const res = await driftScanner.scan('src/');
        codeRefs = res.results || [];
      }
    } catch {
      codeRefs = [];
    }

    const matchingRefs = codeRefs.filter((r) => (r.flagName || r.flag) === featureName);
    const codeLocations = matchingRefs.map((r) => `${r.file}:L${r.line}`);
    const gitCommits = await safeGitLog(workspaceRoot, 5);
    const matrix = await flagsmithClient.getFlagsMatrix();
    const matrixRow = (matrix?.flags || []).find((f) => f.name === featureName);

    const cfg = flagsmithClient.getConfig?.() ?? getConfig();
    const envTarget = cfg.prodEnvKey || '<PROD_ENV_KEY>';
    const prodFlagEntry = (matrix?.prod || []).find((f) => f.name === featureName);
    const isMvFeature =
      featureName === 'onboarding_experience_mode' ||
      (Array.isArray(prodFlagEntry?.multivariateValues) && prodFlagEntry.multivariateValues.length > 0);
    const weightFlag = isMvFeature && winningVariant !== losingVariant ? ` --weight ${winningVariant}=100` : '';
    const rollbackWeightFlag = isMvFeature && winningVariant !== losingVariant ? ` --weight ${winningVariant}=0` : '';
    const command = `flagsmith flag update ${featureName} --enable --value ${winningVariant}${weightFlag} -e ${envTarget} --yes`;
    const rollbackCommand = `flagsmith flag update ${featureName} --enable --value ${losingVariant}${rollbackWeightFlag} -e ${envTarget} --yes`;
    const removalDiff = buildRemovalDiff(featureName, losingVariant, winningVariant, codeLocations, workspaceRoot);

    const blastRadius = {
      dev: matrixRow ? `Currently ${matrixRow.dev.enabled ? 'enabled' : 'disabled'} (${matrixRow.dev.value})` : '50/50 split in Development',
      prod: `Promotes "${winningVariant}" to 100% of Production identities (retires "${losingVariant}")`,
    };

    const diagnostic = `Experiment "${featureName}" converged (${(winProb * 100).toFixed(1)}% win probability, +${(bayesian.liftPercent ?? bayesian.lift * 100).toFixed(1)}% lift, 95% CI [${ciLower.toFixed(4)}, ${ciUpper.toFixed(4)}]). Ready to graduate "${winningVariant}" and retire "${losingVariant}".`;

    const proposal = approvalEngine.createProposal({
      action: 'graduate_experiment',
      command,
      rollbackCommand,
      analysis: {
        summary: diagnostic,
        featureName,
        winningVariant,
        losingVariant,
        dataSource,
        bayesian,
        gitCommits,
        removalDiff,
      },
      metadata: {
        featureName,
        winningVariant,
        losingVariant,
        envKey: 'prod',
        dataSource,
        previewOnly: dataSource !== 'live',
        blastRadius,
        codeLocations,
        removalDiff,
      },
    });

    return {
      workflow: 'graduate_experiment',
      blockedBySafetyGate: false,
      dataSource,
      bayesian,
      codeLocations,
      removalDiff,
      gitCommits,
      blastRadius,
      proposal,
      approval: toUiApproval(proposal, { diagnostic, blastRadius, codeLocations, removalDiff }),
      analysis: proposal.analysis,
    };
  }

  async function analyzeKillSwitch(params) {
    const query = params.errorTrace || params.routeOrKeyword || params.trace || 'checkout_retry timeout';

    const [matrix, gitCommits] = await Promise.all([
      flagsmithClient.getFlagsMatrix(),
      safeGitLog(workspaceRoot, 15),
    ]);

    let codeRefs = [];
    try {
      if (typeof driftScanner.scanDirectory === 'function') {
        codeRefs = await driftScanner.scanDirectory('src/', workspaceRoot);
      } else if (typeof driftScanner.scan === 'function') {
        const res = await driftScanner.scan('src/');
        codeRefs = res.results || [];
      }
    } catch {
      codeRefs = [];
    }

    const flagNames = Array.from(new Set([
      ...(matrix?.dev || []).map((f) => f.name),
      ...(matrix?.prod || []).map((f) => f.name),
      ...(matrix?.flags || []).map((f) => f.name),
      ...codeRefs.map((r) => r.flagName || r.flag),
      'checkout_instant_retry',
      'rate_limiter_v2',
      'ai_diff_preview',
      'onboarding_experience_mode',
      'stale_legacy_banner',
    ])).filter(Boolean);

    const matchedFlag = matchFlagFromQuery(query, flagNames, codeRefs, gitCommits);
    const cliSegments = await queryCliFlagContext(matchedFlag);

    const devFlag = (matrix?.dev || []).find((f) => f.name === matchedFlag);
    const prodFlag = (matrix?.prod || []).find((f) => f.name === matchedFlag);
    const matchingRefs = codeRefs.filter((r) => (r.flagName || r.flag) === matchedFlag);
    const codeLocations = matchingRefs.map((r) => `${r.file}:L${r.line}`);

    const cfg = flagsmithClient.getConfig?.() ?? getConfig();
    const envTarget = cfg.prodEnvKey || '<PROD_ENV_KEY>';
    const command = `flagsmith flag disable ${matchedFlag} -e ${envTarget} --yes`;
    const rollbackCommand = `flagsmith flag enable ${matchedFlag} -e ${envTarget} --yes`;

    const segmentsAffected = typeof cliSegments?.segments === 'number'
      ? cliSegments.segments
      : Array.isArray(cliSegments?.segments)
        ? cliSegments.segments.length
        : Array.isArray(cliSegments)
          ? cliSegments.length
          : 0;

    const blastRadius = {
      dev: devFlag ? (devFlag.enabled ? 'Enabled in Development' : 'Already disabled in Development') : 'Unknown in Development',
      prod: prodFlag
        ? (prodFlag.enabled ? `ACTIVE in Production — disables ${matchedFlag} for all prod traffic` : 'Already disabled in Production')
        : `Disables ${matchedFlag} in Production immediately`,
      segmentsAffected,
      codeReferenceCount: codeLocations.length,
    };

    const githubIssueMarkdown = [
      `## Incident Kill-Switch: \`${matchedFlag}\``,
      '',
      `- **Trigger Trace / Keyword:** \`${query}\``,
      `- **Matched Flagsmith Flag:** \`${matchedFlag}\``,
      `- **Dev State:** ${blastRadius.dev}`,
      `- **Prod Blast Radius:** ${blastRadius.prod}`,
      `- **Affected Code Locations:** ${codeLocations.length ? codeLocations.join(', ') : 'None detected in src/'}`,
      '',
      '### Proposed Kill-Switch Command (Requires Human Approval)',
      '```bash',
      command,
      '```',
      '',
      '### Instant Rollback Command',
      '```bash',
      rollbackCommand,
      '```',
      '',
      '### Recent Git History',
      ...(gitCommits.slice(0, 5).map((c) => `- \`${c}\``)),
    ].join('\n');

    const diagnostic = `Incident trace "${query}" mapped to Flagsmith flag "${matchedFlag}". ${blastRadius.prod}. Kill-switch queued for explicit human approval.`;

    const proposal = approvalEngine.createProposal({
      action: 'incident_killswitch',
      command,
      rollbackCommand,
      analysis: {
        summary: diagnostic,
        query,
        matchedFlag,
        gitCommits: gitCommits.slice(0, 5),
        githubIssueMarkdown,
      },
      metadata: {
        featureName: matchedFlag,
        envKey: 'prod',
        enabled: false,
        blastRadius,
        codeLocations,
        githubIssueMarkdown,
      },
    });

    return {
      workflow: 'incident_killswitch',
      blockedBySafetyGate: false,
      matchedFlag,
      blastRadius,
      codeLocations,
      gitCommits: gitCommits.slice(0, 5),
      githubIssueMarkdown,
      proposal,
      approval: toUiApproval(proposal, { diagnostic, blastRadius, codeLocations, githubIssueMarkdown }),
      analysis: proposal.analysis,
    };
  }
}
