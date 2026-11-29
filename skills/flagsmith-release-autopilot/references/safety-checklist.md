# Safety Checklist for Flagsmith Release Operations

> Load this file on demand before executing any mutation workflow.

## Pre-Mutation Checklist

- [ ] **Human approval obtained** — Agent NEVER executes Flagsmith mutations autonomously (`--approve` required).
- [ ] **Blast radius assessed** — Segment overrides and identity overrides inspected via `--json --jq`.
- [ ] **Rollback command prepared** — Exact inverse `flagsmith` CLI command verified before execution.
- [ ] **Environment confirmed** — Target environment (`Development` vs `Production`) explicitly verified.
- [ ] **Git working tree checked** — Uncommitted local edits flagged during preflight.
- [ ] **Statistical gate satisfied** — Experiment win probability `>= 0.95` AND 95% CI lower bound `> 0`.

## Experiment Graduation Safety Gates

1. **Statistical significance**: Bayesian win probability must be `>= 0.95`.
2. **Credible interval**: 95% CI lower bound on conversion lift must be strictly `> 0` (must not cross zero).
3. **Sample sufficiency**: Ensure both arms received exposure (`samples > 0`) before interpreting lift.
4. **Code cleanup plan**: Locate all code call sites (`git grep`) and branches for the losing variant before deleting the feature.

## Incident Kill-Switch Safety Gates

1. **Deterministic matching**: Map error trace/keyword to exact Flagsmith feature name.
2. **Blast radius visibility**: Surface affected segments and identity overrides prior to disabling.
3. **Instant rollback**: Always print `flagsmith flag enable <flag_name> -e <ENV_KEY>` alongside the disable command.
4. **Incident record**: Emit ready-to-file GitHub issue Markdown summarizing commits, code locations, and rollback steps.

## Security Rules (SkillSpector Compliance)

- ZERO `shell=True` in subprocess calls (list arguments only with explicit `timeout=15`).
- ZERO `eval()`, `exec()`, or `os.system()`.
- ZERO hardcoded API keys, tokens, or secrets (use environment variables or Flagsmith CLI session config).
- ZERO dynamic network fetches to unvalidated external URLs.
- Resolve `flagsmith` binary deterministically (`FLAGSMITH_CLI_PATH`, `shutil.which("flagsmith")`, or `~/.local/bin/flagsmith`).
