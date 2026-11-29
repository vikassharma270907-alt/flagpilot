---
name: flagsmith-release-autopilot
description: Automates Flagsmith feature-flag lifecycle workflows with Flagsmith CLI v2 (--json --jq) and strict safety gates. Use when graduating experiments with Bayesian win-probability checks, running human-gated incident kill-switches with blast-radius and git triage, auditing code-to-Flagsmith drift and stale flags, or benchmarking CLI token efficiency.
license: MIT
compatibility: Requires Flagsmith CLI v2+, Python 3.10+, git, and optional gh CLI
allowed-tools: "Read, Bash(flagsmith *), Bash(python *), Bash(git *)"
metadata:
  author: "FlagPilot"
  version: "1.0.0"
  category: "feature-flags"
---

# Flagsmith Release Autopilot

Automate safe feature-flag lifecycles in Flagsmith while cutting agent context consumption by >90% via `--json --jq` projection and enforcing human approval before every mutation.

## Non-Negotiable Safety Invariants

1. **Zero autonomous mutations**: Scripts run in dry-run mode by default. Production or Flagsmith state mutations execute ONLY when `--approve` is explicitly passed after human review.
2. **Bayesian graduation gate**: Never graduate an experiment unless Bayesian win probability is `>= 0.95` AND the 95% credible interval lower bound is strictly `> 0`.
3. **Token-minimal CLI reads**: Always project Flagsmith CLI v2 output with `--json --jq` instead of ingesting raw environment payloads.
4. **Instant rollback readiness**: Every proposed change emits both the exact execution command and its exact inverse rollback command.

## Workflows

### 1. Safe Experiment Graduation

Use when an A/B experiment has collected traffic and you need to decide whether to ship the winning variant and remove the losing branch.

```bash
# Offline / rehearsal check (blocks noisy data with exit code 2)
python skills/flagsmith-release-autopilot/scripts/graduate_experiment.py --fixture noisy --json
python skills/flagsmith-release-autopilot/scripts/graduate_experiment.py --fixture converged --json

# Live Flagsmith CLI check (dry-run by default; requires --approve to mutate)
python skills/flagsmith-release-autopilot/scripts/graduate_experiment.py --live --json
python skills/flagsmith-release-autopilot/scripts/graduate_experiment.py --live --approve
```

**Steps executed:**
1. Pull experiment conversions and exposures via `flagsmith api ... --json --jq`.
2. Compute Bayesian win probability and 95% credible interval. Exit code `2` blocks premature rollout if noisy.
3. Scan repository references (`git grep`) and feature branches (`git branch --list`).
4. Emit a cleanup PR checklist, rollout command (`flagsmith flag update <feature> --weight ...`), and rollback command.

### 2. Incident Kill-Switch & Follow-Up

Use during an error spike or regression to trace logs/keywords back to the culprit flag, inspect blast radius, and prepare an instant disable + GitHub follow-up issue.

```bash
python skills/flagsmith-release-autopilot/scripts/incident_killswitch.py --fixture --query "checkout_retry timeout" --json
python skills/flagsmith-release-autopilot/scripts/incident_killswitch.py --live --query checkout_retry --json
python skills/flagsmith-release-autopilot/scripts/incident_killswitch.py --live --query checkout_retry --approve
```

**Steps executed:**
1. Fetch active flags via `flagsmith flag list --json --jq` and match against the error keyword.
2. Inspect segment and identity overrides via `flagsmith flag list --feature <flag> --json --jq`.
3. Trace recent commits (`git log`) and code call sites (`git grep`).
4. Output `flagsmith flag disable <flag>`, instant rollback `flagsmith flag enable <flag>`, and an incident Markdown template. Mutates only with `--approve`.

### 3. Preflight & Drift Check

Use before releases or during flag-debt cleanup to find environment drift between Dev and Prod, stale flags in Flagsmith, or orphan flags still referenced in code.

```bash
python skills/flagsmith-release-autopilot/scripts/flagsmith_preflight.py --fixture --json
python skills/flagsmith-release-autopilot/scripts/flagsmith_preflight.py --live --json
```

**Classifications:** `healthy`, `orphan_in_code`, `stale_in_flagsmith`, and `env_drift`.

### 4. Token Efficiency Audit

Use to benchmark byte and token savings between raw Flagsmith CLI `--json` payloads and targeted `--json --jq` projections across all 4 lifecycle operations (`flag_list`, `segment_blast_radius`, `experiment_metrics`, `identity_evaluation`).

```bash
python skills/flagsmith-release-autopilot/scripts/token_audit.py --fixture --json
python skills/flagsmith-release-autopilot/scripts/token_audit.py --fixture --write-benchmark
python skills/flagsmith-release-autopilot/scripts/token_audit.py --live --json
```

## Progressive Disclosure References

Load these files only when needed:
- Flagsmith CLI v2 `--jq` projections and mutation flags: [references/cli-patterns.md](references/cli-patterns.md)
- Pre-mutation and statistical safety gates: [references/safety-checklist.md](references/safety-checklist.md)
- Measured token-reduction benchmark table: [TOKEN_BENCHMARK.md](TOKEN_BENCHMARK.md)
