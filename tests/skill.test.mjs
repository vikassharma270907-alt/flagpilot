import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SKILL_DIR = path.join(ROOT, 'skills', 'flagsmith-release-autopilot');
const SCRIPTS_DIR = path.join(SKILL_DIR, 'scripts');

function runPython(scriptName, args = []) {
  const scriptPath = path.join(SCRIPTS_DIR, scriptName);
  const res = spawnSync('python', [scriptPath, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 20000,
    shell: false,
  });
  return res;
}

function parseFrontmatter(markdown) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) return null;
  const rawYaml = match[1];
  const body = match[2];
  const data = {};
  let currentKey = null;
  for (const line of rawYaml.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const nested = line.match(/^\s{2,}([a-zA-Z0-9_-]+):\s*(.+)$/);
    if (nested && currentKey) {
      if (typeof data[currentKey] !== 'object' || data[currentKey] === null) {
        data[currentKey] = {};
      }
      data[currentKey][nested[1]] = nested[2].trim().replace(/^["']|["']$/g, '');
      continue;
    }
    const top = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (top) {
      currentKey = top[1];
      const val = top[2].trim();
      data[currentKey] = val ? val.replace(/^["']|["']$/g, '') : {};
    }
  }
  return { frontmatter: data, body };
}

function runSkillspectorScan(targetDir) {
  const uvPython = path.join(
    os.homedir(),
    'AppData',
    'Roaming',
    'uv',
    'tools',
    'skillspector',
    'Scripts',
    'python.exe'
  );
  let res;
  if (fs.existsSync(uvPython)) {
    res = spawnSync(
      uvPython,
      ['-m', 'skillspector.cli', 'scan', targetDir, '--no-llm', '--format', 'json'],
      { cwd: ROOT, encoding: 'utf8', timeout: 60000 }
    );
  } else if (process.platform === 'win32') {
    const psWrapper = path.join(os.homedir(), '.gemini', 'antigravity', 'bin', 'skillspector.ps1');
    if (fs.existsSync(psWrapper)) {
      res = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psWrapper, 'scan', targetDir, '--no-llm', '--format', 'json'],
        { cwd: ROOT, encoding: 'utf8', timeout: 60000 }
      );
    }
  }
  if (!res) {
    res = spawnSync(
      'skillspector',
      ['scan', targetDir, '--no-llm', '--format', 'json'],
      { cwd: ROOT, encoding: 'utf8', timeout: 60000 }
    );
  }
  return res;
}

describe('Track 04: flagsmith-release-autopilot Agent Skill', () => {
  it('SKILL.md complies with agentskills.io frontmatter and progressive disclosure (<220 lines)', () => {
    const skillPath = path.join(SKILL_DIR, 'SKILL.md');
    assert.equal(fs.existsSync(skillPath), true, 'SKILL.md must exist');

    const content = fs.readFileSync(skillPath, 'utf8');
    const lines = content.split(/\r?\n/);
    assert.ok(lines.length < 220, `SKILL.md should be lean (<220 lines), got ${lines.length}`);
    assert.ok(lines.length < 500, `SKILL.md must be <500 lines, got ${lines.length}`);

    const parsed = parseFrontmatter(content);
    assert.ok(parsed, 'SKILL.md must start with valid YAML frontmatter');

    const { frontmatter, body } = parsed;
    assert.equal(frontmatter.name, 'flagsmith-release-autopilot');
    assert.ok(frontmatter.description && frontmatter.description.length > 40);
    assert.ok(frontmatter.description.length <= 1024, 'description must be <= 1024 chars');
    assert.equal(frontmatter.license, 'MIT');
    assert.ok(frontmatter.compatibility?.includes('Flagsmith CLI v2'));
    assert.equal(frontmatter.metadata?.author, 'FlagPilot');
    assert.equal(frontmatter.metadata?.version, '1.0.0');
    assert.equal(frontmatter.metadata?.category, 'feature-flags');

    // Progressive disclosure links and workflow scripts
    assert.ok(body.includes('references/cli-patterns.md'));
    assert.ok(body.includes('references/safety-checklist.md'));
    assert.ok(body.includes('scripts/graduate_experiment.py'));
    assert.ok(body.includes('scripts/incident_killswitch.py'));
    assert.ok(body.includes('scripts/flagsmith_preflight.py'));
    assert.ok(body.includes('scripts/token_audit.py'));

    assert.equal(fs.existsSync(path.join(SKILL_DIR, 'references', 'cli-patterns.md')), true);
    assert.equal(fs.existsSync(path.join(SKILL_DIR, 'references', 'safety-checklist.md')), true);
  });

  it('references/cli-patterns.md uses valid Flagsmith CLI v2 commands', () => {
    const refPath = path.join(SKILL_DIR, 'references', 'cli-patterns.md');
    const refText = fs.readFileSync(refPath, 'utf8');
    assert.ok(refText.includes('flagsmith flag list --json --jq'));
    assert.ok(refText.includes('flagsmith evaluate'));
    assert.ok(refText.includes('flagsmith api'));
    assert.ok(refText.includes('flagsmith flag disable'));
    // Must not use invalid v2 commands
    assert.equal(refText.includes('flagsmith experiment '), false);
    assert.equal(refText.includes('flagsmith identity '), false);
  });

  it('token_audit.py --fixture --json proves >90% token reduction across 4 lifecycle operations', () => {
    const res = runPython('token_audit.py', ['--fixture', '--json']);
    assert.equal(res.status, 0, `token_audit.py failed: ${res.stderr}`);

    const report = JSON.parse(res.stdout);
    assert.equal(report.operations.length, 4);
    assert.deepEqual(
      report.operations.map((o) => o.operation),
      ['flag_list', 'segment_blast_radius', 'experiment_metrics', 'identity_evaluation']
    );

    for (const op of report.operations) {
      assert.ok(op.raw.bytes > op.filtered.bytes);
      assert.ok(op.raw.tokens_char_div4 > 0);
      assert.ok(op.raw.tokens_word_bpe > 0);
      assert.ok(op.reduction.tokens_char_div4_reduction_pct > 85);
      assert.ok(op.reduction.tokens_word_bpe_reduction_pct > 85);
    }

    assert.ok(
      report.summary.tokens_char_div4_reduction_pct > 90,
      `Expected >90% char/4 token reduction, got ${report.summary.tokens_char_div4_reduction_pct}%`
    );
    assert.ok(
      report.summary.tokens_word_bpe_reduction_pct > 90,
      `Expected >90% BPE token reduction, got ${report.summary.tokens_word_bpe_reduction_pct}%`
    );

    const benchmarkPath = path.join(SKILL_DIR, 'TOKEN_BENCHMARK.md');
    assert.equal(fs.existsSync(benchmarkPath), true, 'TOKEN_BENCHMARK.md must exist');
    const benchmarkText = fs.readFileSync(benchmarkPath, 'utf8');
    assert.ok(benchmarkText.includes('flag_list'));
    assert.ok(benchmarkText.includes('Aggregate:'));
  });

  it('graduate_experiment.py --fixture noisy blocks graduation with exit code 2', () => {
    const res = runPython('graduate_experiment.py', ['--fixture', 'noisy', '--json']);
    assert.equal(res.status, 2, `Expected exit code 2 for noisy experiment, got ${res.status}`);

    const result = JSON.parse(res.stdout);
    assert.equal(result.converged, false);
    assert.equal(result.blocked, true);
    assert.equal(result.safety_gate, 'BLOCKED');
    assert.ok(result.bayesian_win_probability < 0.95);
    assert.ok(result.credible_interval.ci_low <= 0);
    assert.equal(result.cleanup_plan, null);
    assert.equal(result.executed, false);
  });

  it('graduate_experiment.py --fixture converged passes safety gate and stays dry-run without --approve', () => {
    const res = runPython('graduate_experiment.py', ['--fixture', 'converged', '--json']);
    assert.equal(res.status, 0, `Expected exit code 0 for converged experiment, got ${res.status}: ${res.stderr}`);

    const result = JSON.parse(res.stdout);
    assert.equal(result.converged, true);
    assert.equal(result.blocked, false);
    assert.equal(result.safety_gate, 'PASS');
    assert.ok(result.bayesian_win_probability >= 0.95);
    assert.ok(result.credible_interval.ci_low > 0);
    assert.ok(result.cleanup_plan?.steps?.length >= 4);
    assert.ok(result.rollout_command.includes('flagsmith flag update'));
    assert.ok(result.rollback_command.includes('flagsmith flag update'));
    assert.equal(result.executed, false);
    assert.ok(result.mutation_status.includes('DRY_RUN'));
  });

  it('incident_killswitch.py --fixture traces error query and enforces dry-run without --approve', () => {
    const res = runPython('incident_killswitch.py', ['--fixture', '--query', 'checkout_retry timeout', '--json']);
    assert.equal(res.status, 0, `incident_killswitch.py failed: ${res.stderr}`);

    const result = JSON.parse(res.stdout);
    assert.equal(result.status, 'ANALYZED');
    assert.equal(result.matched_flag, 'checkout_instant_retry');
    assert.ok(result.blast_radius.segments_affected.length >= 1);
    assert.ok(result.code_references.length >= 1);
    assert.ok(result.git_log.length > 0);
    assert.ok(result.disable_command.includes('flagsmith flag disable checkout_instant_retry'));
    assert.ok(result.rollback_command.includes('flagsmith flag enable checkout_instant_retry'));
    assert.ok(result.incident_template.body.includes('checkout_instant_retry'));
    assert.equal(result.executed, false);
    assert.ok(result.mutation_status.includes('DRY_RUN'));
  });

  it('flagsmith_preflight.py --fixture detects orphan, stale, and env_drift flags', () => {
    const res = runPython('flagsmith_preflight.py', ['--fixture', '--json']);
    assert.equal(res.status, 0, `flagsmith_preflight.py failed: ${res.stderr}`);

    const result = JSON.parse(res.stdout);
    assert.ok(result.summary.orphan_in_code >= 1);
    assert.ok(result.summary.stale_in_flagsmith >= 1);
    assert.ok(result.summary.env_drift >= 1);
    assert.ok(result.summary.healthy >= 1);
  });

  it('common.py build_cli_env normalizes FLAGSMITH_SDK_API_URL and sets host-scoped API key', () => {
    const pyCheck = [
      'import sys, json',
      'sys.dont_write_bytecode = True',
      `sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})`,
      'from common import build_cli_env',
      'env = build_cli_env({"FLAGSMITH_URL": "http://localhost:8200/api/v1", "FLAGSMITH_ADMIN_TOKEN": "test_key_placeholder"})',
      'print(json.dumps({"api": env.get("FLAGSMITH_API_URL"), "sdk": env.get("FLAGSMITH_SDK_API_URL"), "key": env.get("FLAGSMITH_API_KEY"), "scoped": env.get("FLAGSMITH_API_KEY_localhost_8200")}))',
    ].join('; ');
    const res = spawnSync('python', ['-B', '-c', pyCheck], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 10000,
      shell: false,
    });
    assert.equal(res.status, 0, `common.py check failed: ${res.stderr}`);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.api, 'http://localhost:8200');
    assert.equal(parsed.sdk, 'http://localhost:8200');
    assert.equal(parsed.key, 'test_key_placeholder');
    assert.equal(parsed.scoped, 'test_key_placeholder');
  });

  it('Python scripts contain zero dangerous patterns and pass NVIDIA SkillSpector with 0 critical/high findings', () => {
    const pyFiles = fs.readdirSync(SCRIPTS_DIR).filter((f) => f.endsWith('.py'));
    assert.equal(pyFiles.length, 5);

    for (const file of pyFiles) {
      const code = fs.readFileSync(path.join(SCRIPTS_DIR, file), 'utf8');
      assert.equal(/shell\s*=\s*True/.test(code), false, `${file} must never use shell=True`);
      assert.equal(/\beval\s*\(/.test(code), false, `${file} must never call eval()`);
      assert.equal(/\bexec\s*\(/.test(code), false, `${file} must never call exec()`);
      assert.equal(/\bos\.system\s*\(/.test(code), false, `${file} must never call os.system()`);
    }

    // Ensure scripts never create __pycache__ inside skill folder
    assert.equal(fs.existsSync(path.join(SCRIPTS_DIR, '__pycache__')), false);

    const scanRes = runSkillspectorScan(SKILL_DIR);
    assert.equal(scanRes.status, 0, `SkillSpector exited ${scanRes.status}: ${scanRes.stderr}`);
    const report = JSON.parse(scanRes.stdout);
    const issues = Array.isArray(report.issues) ? report.issues : [];
    const severe = issues.filter((f) => {
      const sev = String(f.severity || '').toUpperCase();
      return sev === 'CRITICAL' || sev === 'HIGH';
    });
    assert.equal(
      severe.length,
      0,
      `Expected 0 critical/high SkillSpector findings, got: ${JSON.stringify(severe)}`
    );
    assert.notEqual(report.risk_assessment?.max_issue_severity, 'CRITICAL');
    assert.notEqual(report.risk_assessment?.max_issue_severity, 'HIGH');
  });
});
