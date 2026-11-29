# FlagPilot — Zero-Trust Feature Flag, Experimentation & Release Autopilot

> Built for **Toggle Wars: The Flagsmith Experimentation Hackathon** (WeMakeDevs × Flagsmith).

FlagPilot is a local Studio for reviewing a Flagsmith experiment, checking flag drift, and approving proposed releases. The self-hosted integration was developed against Flagsmith `v2.295.2`.

The project explores four Toggle Wars workflows:

1. **Track 01 — Test Something Real:** Live `@flagsmith/flagsmith` (`v12.6.0`) A/B sandbox (`onboarding_experience_mode`) comparing static quickstart docs vs. an interactive Flagsmith runner with strict exposure hygiene, real `$flag_exposure` + `first_eval_success` events, Bayesian posterior + 95% credible-interval visualization, and noisy (`N=40`) vs. converged (`N=400`) traffic simulation.
2. **Track 02 — AI Agents and Feature Flags:** The approval console uses Flagsmith CLI `v2`, the Management API, `git log`, and repository scanning to prepare release and incident proposals. The operator reviews proposed execution and rollback commands. Decisions are logged locally.
3. **Track 03 — Build on Open Source Flagsmith:** Isolated self-hosted Flagsmith Docker Compose stack (`docker-compose.yml` with PostgreSQL, Task Processor, and `EXPERIMENTATION_ENABLED=true`), zero-click idempotent bootstrap (`scripts/bootstrap.mjs`), Dev-vs-Prod Flag Parity Matrix, static Code-to-Flagsmith Drift Scanner, and live Identity & Trait Evaluation Simulator.
4. **Track 04 — Flagsmith Agent Skills:** `agentskills.io`-compliant CLI skill (`skills/flagsmith-release-autopilot/SKILL.md`) chaining `flagsmith` CLI `v2` (`--json --jq`) with `git` and repo grep, enforcing Bayesian and dry-run production safety gates, benchmarked with `token_audit.py` and vetted with **NVIDIA SkillSpector** (`0` critical/high findings).

---

## Why FlagPilot Passes the "Delete Test"

Remove Flagsmith from FlagPilot and nothing works:
- **Docker Stack & Bootstrap** provision a self-hosted Flagsmith instance, Postgres experimentation warehouse, multivariate flag, metric, and running experiment.
- **Experiment Sandbox** initializes `@flagsmith/flagsmith` with `enableEvents: true`, calls `flagsmith.identify()`, defers `getExperimentFlag('onboarding_experience_mode')` until interaction, and records `trackEvent('first_eval_success')`.
- **Bayesian Safety Gate & Agent Analyzer** pull live Flagsmith experiment results (`chance_to_win`, `ci_low`, `ci_high`) and block graduation whenever credible intervals cross zero.
- **Approval Console & Agent Skill** execute real Flagsmith REST/CLI mutations (`flagsmith flag disable`, `flagsmith flag update`, multivariate rollout) only after explicit human approval.

---

## Architecture

```text
├── docker-compose.yml              # Self-hosted Flagsmith v2.295.2 + Postgres + Task Processor (ports 8200/8201)
├── scripts/
│   ├── bootstrap.mjs               # Zero-click idempotent org/project/env/warehouse/flag/experiment setup
│   └── simulate-traffic.mjs        # Deterministic persona cohort simulator (--phase=early|converged)
├── server/
│   ├── index.mjs                   # Express API (port 4300) + static UI serving
│   ├── flagsmith-client.mjs        # Flagsmith Admin/SDK API + Flagsmith CLI v2 wrapper
│   ├── drift-scanner.mjs           # Static Code-to-Flagsmith scanner (healthy/orphan/stale/drift/fallback)
│   ├── agent-analyzer.mjs          # Experiment graduation & incident kill-switch triage
│   └── approval-engine.mjs         # Human-gated execution engine + append-only audit log
├── src/                            # React 19 + Tailwind CSS v4 FlagPilot Studio & Experiment Sandbox
├── skills/flagsmith-release-autopilot/
│   ├── SKILL.md                    # agentskills.io compliant specification (<100 lines)
│   ├── references/                 # Progressive-disclosure CLI & safety docs
│   └── scripts/                    # graduate_experiment.py, incident_killswitch.py, flagsmith_preflight.py, token_audit.py
└── tests/                          # node:test suites (bootstrap, server, frontend-smoke, skill + SkillSpector)
```

---

## Quickstart (Local Self-Hosted Flagsmith)

### Prerequisites
- Node.js `>= 22`
- Docker & Docker Compose v2
- Python `>= 3.10`
- Flagsmith CLI `v2.0.0` (`curl -fsSL https://get.flagsmith.com | sh` or `irm https://raw.githubusercontent.com/Flagsmith/flagsmith-cli/main/install.ps1 | iex`)

### 1. Install dependencies & build the Studio UI
```bash
npm ci
npm run build
```

### 2. Boot self-hosted Flagsmith (isolated ports `8200` / `8201`)
```bash
npm run docker:up
```

### 3. Auto-provision org, environments, Postgres warehouse, flags, and experiment
```bash
npm run bootstrap
```
This idempotently creates the `FlagPilot` organization, `FlagPilot Demo` project, `Development` and `Production` environments, connects the Postgres analytics warehouse, seeds multivariate feature `onboarding_experience_mode` (`control_static_docs` vs. `variant_interactive_runner`), creates 4 differentiated Dev/Prod flags, starts the experiment, and writes `.env` + `flagsmith.json`.

*(Optional)* Check live Flagsmith CLI wiring:
```bash
flagsmith config
flagsmith flag list --json --jq '[.[] | {feature, enabled}]'
```

### 4. Simulate Experiment Traffic & Refresh Bayesian Results
Run one modeled batch in a dedicated Development demo experiment. The phase names indicate the sample sizes and expected fixture behavior. Check the actual warehouse counts and interval before drawing a conclusion.
```bash
npm run simulate -- --phase=early
npm run simulate -- --phase=converged
```

### 5. Launch FlagPilot Studio & Sandbox
```bash
npm start
```
Open **http://localhost:4300** (or **http://localhost:8200** for the self-hosted Flagsmith UI).

For a walkthrough without Docker, run `npm ci`, `npm run build`, and `npm start` with the Flagsmith configuration unset. The Studio labels fixture data, and fixture-based proposals cannot roll out a flag.

### Verified Development snapshot

On November 29, 2026, the local Flagsmith warehouse reported 440 synthetic exposures and 170 attributed conversions for **Quickstart Sandbox vs Static Docs**. All exposed identities matched the traffic simulator's identifier format.

| Layout | Exposures | First evaluation completed |
| --- | ---: | ---: |
| Static instructions | 213 | 58 (27.2%) |
| Interactive runner | 227 | 112 (49.3%) |

Flagsmith reported an estimated relative lift of **81.2%** and a **95% credible interval of +34.7% to +127.7% relative** for the modeled cohort. The snapshot came from the existing Development experiment. The fixture walkthrough uses its own data. A human trial would need a fresh cohort.

[Sanitized FlagPilot experiment results](docs/flagpilot-results.json)

---

## Track 04: `flagsmith-release-autopilot` Agent Skill

Located at `skills/flagsmith-release-autopilot/`, adhering to the [Agent Skills Specification](https://agentskills.io/specification):

- **Safe Experiment Graduation:** Blocks noisy/refreshing experiments (`exit 2`) if `win_probability < 0.95` or `ci_low <= 0`; prepares branch cleanup and requires `--approve` before mutating Flagsmith.
- **Incident Kill-Switch:** Correlates error traces with `git log`, repo call sites, and Flagsmith CLI segment/identity overrides; dry-run by default unless `--approve` is passed.
- **Token Efficiency Benchmark (`token_audit.py`):**
  - **Live Flagsmith CLI (`--live`, 5-flag project):** `71.2%` byte reduction (`3,412 → 984` bytes) and `71.0%` token reduction (`855 → 248` tokens).
  - **20-Flag Environment Fixture (`--fixture`):** `95.2%` byte reduction (`72,812 → 3,500` bytes) and `95.2%` token reduction (`18,204 → 878` tokens).
  - Detailed breakdown in [`skills/flagsmith-release-autopilot/TOKEN_BENCHMARK.md`](skills/flagsmith-release-autopilot/TOKEN_BENCHMARK.md).

---

## Testing & Security Verification

```bash
npm test
```
Runs all `node:test` suites covering compose port isolation, bootstrap & Bayesian Beta-Binomial math, Express API + human-approval invariants, static drift scanning, Vite production bundling, and **NVIDIA SkillSpector** static security scanning (`0` critical/high findings).
