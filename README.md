# FlagPilot

**Zero-Trust Feature Flag, Experimentation & Release Autopilot for Self-Hosted Flagsmith**

FlagPilot solves four connected bottlenecks in feature-flag engineering: shipping experiments before Bayesian credible intervals clear zero, scrambling during production incidents to trace failing routes back to the culprit flag and segment blast radius, letting Development and Production flags drift out of sync with application code, and blowing up AI agent context windows with unfiltered Flagsmith JSON payloads.

Built 100% locally on open-source self-hosted Flagsmith (`docker.flagsmith.com/flagsmith/flagsmith:latest` + PostgreSQL warehouse) — **no Flagsmith Cloud account required**.

---

## 4-Track Toggle Wars Coverage

| Track | Theme | How FlagPilot Delivers | Key Files |
| --- | --- | --- | --- |
| **Track 01** | *Test Something Real* | A/B onboarding experiment (`onboarding_experience_mode`) splitting `control_static_docs` vs `variant_interactive_runner`, deferred `flagsmith.identify()` / `getExperimentFlag()`, `first_eval_success` occurrence conversion tracking, and Beta-Binomial Bayesian posterior + 95% credible interval analysis (`early` N=40 vs `converged` N=400). | [`src/views/ExperimentSandbox.jsx`](src/views/ExperimentSandbox.jsx), [`src/components/BayesianChart.jsx`](src/components/BayesianChart.jsx), [`scripts/simulate-traffic.mjs`](scripts/simulate-traffic.mjs) |
| **Track 02** | *AI Agents and Feature Flags* | Propose-only AI analyzer (`graduate_experiment` & `incident_killswitch`) combining Flagsmith CLI v2, `git log`, and static code drift scanning. Enforces a Bayesian safety gate (`winProbability >= 0.95` and `ci.lower > 0`) and blocks all Flagsmith mutations behind an explicit human **Approve / Reject** gate with exact CLI + instant rollback commands and an append-only audit log. | [`server/agent-analyzer.mjs`](server/agent-analyzer.mjs), [`server/approval-engine.mjs`](server/approval-engine.mjs), [`src/views/ApprovalConsole.jsx`](src/views/ApprovalConsole.jsx) |
| **Track 03** | *Build on Open Source Flagsmith* | Turnkey isolated Docker Compose stack (`8200`/`8201`), idempotent bootstrap script provisioning org/project/Dev+Prod environments/Master API key/Postgres analytics warehouse/flags/experiment, plus **FlagPilot Studio** (`4300`) with a Dev-vs-Prod Flag Matrix, static SDK Drift Scanner, and live Identity/Trait Evaluator. | [`docker-compose.yml`](docker-compose.yml), [`scripts/bootstrap.mjs`](scripts/bootstrap.mjs), [`server/flagsmith-client.mjs`](server/flagsmith-client.mjs), [`src/views/OverviewMatrix.jsx`](src/views/OverviewMatrix.jsx) |
| **Track 04** | *Flagsmith Agent Skills* | Portable `agentskills.io`-compliant skill (`flagsmith-release-autopilot`) using Flagsmith CLI v2 `--json --jq` projections (95.2% byte & char/4 token reduction on the 4-operation benchmark), progressive disclosure (`SKILL.md` under 220 lines), `git` + CLI chaining, `--approve` safety guardrails, and NVIDIA SkillSpector verification. | [`skills/flagsmith-release-autopilot/SKILL.md`](skills/flagsmith-release-autopilot/SKILL.md), [`skills/flagsmith-release-autopilot/TOKEN_BENCHMARK.md`](skills/flagsmith-release-autopilot/TOKEN_BENCHMARK.md), [`src/views/SkillAuditView.jsx`](src/views/SkillAuditView.jsx) |

---

## Self-Hosted Docker Quickstart (Zero Cloud Account Required)

### Prerequisites

- **Docker** & Docker Compose
- **Node.js 22+** and npm
- **Python 3.10+** (for Track 04 skill scripts)
- **Flagsmith CLI v2** (`flagsmith`) and optionally **NVIDIA SkillSpector** (`skillspector`)

### 1. Install dependencies

```sh
npm ci
```

### 2. Boot isolated Flagsmith + Postgres Warehouse (`8200` / `8201`)

FlagPilot binds Flagsmith API/UI to host port **`8200`** and the Flagsmith Task Processor to **`8201`** (configured via `FLAGSMITH_PORT` and `FLAGSMITH_TASK_PORT`) so it never collides with existing port `8000`/`8001` services.

```sh
npm run docker:up
```

Wait until `http://localhost:8200/health/` responds `200 OK`.

### 3. Bootstrap project, warehouse, flags, experiment & `.env`

```sh
npm run bootstrap
```

This idempotent script connects directly to your local Flagsmith container and creates:
- Admin user (`admin@flagpilot.dev`), Organisation **`FlagPilot`**, and Project **`FlagPilot Demo`**
- **`Development`** and **`Production`** environments + an Organisation Admin Master API key
- Built-in **PostgreSQL Warehouse** connection (`warehouse_type: "postgres"`, `config: { "source": "flagsmith_database" }`)
- Differentiated standard flags (`ai_diff_preview`, `checkout_instant_retry`, `rate_limiter_v2`, `stale_legacy_banner`)
- Multivariate flag **`onboarding_experience_mode`** (`control_static_docs` default / 50%, `variant_interactive_runner` / 50%)
- Occurrence metric **`first_eval_success`** and running experiment **`Quickstart Sandbox vs Static Docs`**
- Gitignored `.env` and `flagsmith.json` files (never commit secrets)

> **Self-Hosted Flagsmith CLI v2 Notes:**
> - **Host-scoped auth:** When targeting self-hosted Flagsmith at `http://localhost:8200`, Flagsmith CLI v2 ignores plain `FLAGSMITH_API_KEY` and requires the host-scoped variable **`FLAGSMITH_API_KEY_localhost_8200`**.
> - **SDK API URL base:** Set **`FLAGSMITH_SDK_API_URL=http://localhost:8200`** (without `/api/v1`) for Flagsmith CLI v2 `flagsmith evaluate`, because CLI v2 appends `/api/v1` internally (passing `/api/v1` causes `405 Method Not Allowed`). Meanwhile, the browser `@flagsmith/flagsmith` SDK uses `${FLAGSMITH_URL}/api/v1/`.

### 4. Generate experiment exposure & conversion traffic

Run either the early inconclusive cohort (`N=40`, blocked by Bayesian safety gate) or the converged cohort (`N=400`):

```sh
npm run simulate -- --phase=early --json
npm run simulate -- --phase=converged --json
```

Inspect native Flagsmith assignments and Bayesian analysis in the local Flagsmith dashboard at `http://localhost:8200`.

### 5. Build and launch FlagPilot Studio (`4300`)

```sh
npm run build
npm start
```

Open **FlagPilot Studio** at `http://localhost:4300` (or run `npm run dev` to launch Express on `4300` + Vite HMR on `5173`).

---

## "Use of Flagsmith" Removal Test Proof

FlagPilot is engineered so **Flagsmith is the indispensable control plane** — removing Flagsmith breaks every core capability:

1. **SDK Experimentation & Exposure Hygiene ([`ExperimentSandbox.jsx`](src/views/ExperimentSandbox.jsx)):** Initializes `@flagsmith/flagsmith` (`enableEvents: true`) against `FLAGSMITH_URL/api/v1/`. Identity assignment (`flagsmith.identify(sessionId, traits)`) and `flagsmith.getExperimentFlag('onboarding_experience_mode')` are deferred until explicit user start, then conversions emit `flagsmith.trackEvent('first_eval_success', ...)` and `flushEvents()`.
2. **Dev vs. Prod State & Live Identity Evaluation ([`flagsmith-client.mjs`](server/flagsmith-client.mjs)):** Fetches live environment feature states (`environments/{envKey}/featurestates/`), evaluates arbitrary identities and transient traits against `POST /api/v1/identities/`, and queries experiment exposures/results from the Flagsmith Postgres warehouse.
3. **Static Code-to-Flagsmith Drift Scanner ([`drift-scanner.mjs`](server/drift-scanner.mjs)):** Parses `src/` for `hasFeature`, `getValue`, `getExperimentFlag`, `useExperiment`, `useFlags`, and `trackExposureEvent`, comparing call sites against live Flagsmith environments to classify `healthy`, `orphan_in_code`, `stale_in_flagsmith`, `env_drift`, and `missing_fallback`.
4. **Human-Gated CLI & REST Mutations ([`approval-engine.mjs`](server/approval-engine.mjs)):** AI analysis never touches Flagsmith directly. Only after an operator clicks **Approve** (`POST /api/approvals/:id/decide`) does `rolloutExperiment()` or `toggleFlag()` execute via Flagsmith CLI v2 (`flagsmith flag update` / `flag disable`) or REST API.

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────────────┐
│ FlagPilot Studio (React 19 + Tailwind v4 + Lucide, Vite -> dist/ :4300) │
│  ├─ Experiment Sandbox     (@flagsmith/flagsmith SDK + BayesianChart)   │
│  ├─ Approval Console       (Propose -> Human Approve/Reject -> Audit)   │
│  ├─ Flag Matrix & Drift    (Dev vs Prod + Static AST/Regex + Traits)    │
│  └─ Skill & Token Audit    (live --json --jq savings + SkillSpector)    │
└──────────────────────────────┬──────────────────────────────────────────┘
                               │ REST (/api/*)
┌──────────────────────────────▼──────────────────────────────────────────┐
│ FlagPilot Express Backend (server/index.mjs, port 4300)                 │
│  ├─ /api/health, /api/flags/matrix, /api/evaluate/simulate              │
│  ├─ /api/drift/scan, /api/experiments/summary, /api/experiments/sim*    │
│  ├─ /api/agent/analyze -> Propose-Only (NEVER mutates Flagsmith)        │
│  ├─ /api/approvals/:id/decide -> ONLY mutation gate + audit-log.json    │
│  └─ /api/skill/audit -> runs token_audit.py & skillspector scan         │
└──────────┬──────────────────────────────────────────┬───────────────────┘
           │ Flagsmith CLI v2 (--json --jq) & REST    │ SDK & Events API
┌──────────▼──────────────────────────────────────────▼───────────────────┐
│ Self-Hosted Flagsmith v2.295.2 (Docker :8200 / Task Processor :8201)    │
│  └─ PostgreSQL 15.5 + Built-in Analytics Warehouse (Experimentation)    │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## Track 04: `flagsmith-release-autopilot` Agent Skill

Located at [`skills/flagsmith-release-autopilot/`](skills/flagsmith-release-autopilot/SKILL.md), the skill follows the `agentskills.io` specification with progressive disclosure (`SKILL.md` is 87 lines; detailed CLI and safety references load on demand):

- [`scripts/graduate_experiment.py`](skills/flagsmith-release-autopilot/scripts/graduate_experiment.py) — Reads experiment conversions (`flagsmith api ... --json --jq`), enforces `winProbability >= 0.95` and `95% CI_low > 0` (exit code `2` blocks noisy runs), finds code references via `git grep`, and emits rollout/rollback commands + cleanup PR steps (mutates only with `--approve`).
- [`scripts/incident_killswitch.py`](skills/flagsmith-release-autopilot/scripts/incident_killswitch.py) — Maps an error keyword or trace to active flags, queries segment and identity blast radius via `flagsmith flag list --feature <name> --json --jq`, inspects `git log` / `git grep`, and outputs a human-gated disable command, instant enable rollback, and ready-to-file GitHub issue Markdown.
- [`scripts/flagsmith_preflight.py`](skills/flagsmith-release-autopilot/scripts/flagsmith_preflight.py) — Compares Dev and Prod Flagsmith states against `git grep` and `git status` to detect `orphan_in_code`, `stale_in_flagsmith`, and `env_drift`.
- [`scripts/token_audit.py`](skills/flagsmith-release-autopilot/scripts/token_audit.py) — Benchmarks raw `--json` vs `--json --jq` payloads across 4 lifecycle operations (`flag_list`, `segment_blast_radius`, `experiment_metrics`, `identity_evaluation`). In the recorded fixture benchmark ([`TOKEN_BENCHMARK.md`](skills/flagsmith-release-autopilot/TOKEN_BENCHMARK.md)), `--json --jq` achieves **95.2% byte reduction** (`72,812 -> 3,500` bytes), **95.2% char/4 token reduction** (`18,204 -> 878` tokens), and **94.8% BPE token reduction** (`13,760 -> 710` tokens).

### Offline Skill Smoke Commands

```sh
python skills/flagsmith-release-autopilot/scripts/graduate_experiment.py --fixture noisy --json
python skills/flagsmith-release-autopilot/scripts/graduate_experiment.py --fixture converged --json
python skills/flagsmith-release-autopilot/scripts/incident_killswitch.py --fixture --query "checkout_retry timeout" --json
python skills/flagsmith-release-autopilot/scripts/flagsmith_preflight.py --fixture --json
python skills/flagsmith-release-autopilot/scripts/token_audit.py --fixture --json
```

---

## Verification Commands

Run the full test suite, production frontend build, and NVIDIA SkillSpector security audit:

```sh
npm test
npm run build
npm run lint:skill
```

All Python skill scripts enforce `shell=False` list subprocess execution, strict argument/URL validation, zero `eval`/`exec`/`os.system`, and zero hardcoded secrets.
