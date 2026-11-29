# Toggle Wars Hackathon Analysis & FlagPilot Strategy

**Event:** Toggle Wars — WeMakeDevs × Flagsmith Hackathon  
**Window:** November 26, 2026 (8:00 AM IST) – November 29, 2026 (8:00 PM IST)  
**Target Project:** **FlagPilot** (`package.json`: `flagpilot` v1.0.0) — Zero-Trust Feature Flag, Experimentation & Release Autopilot for Self-Hosted Flagsmith  
**Execution Model:** 100% self-hosted open-source Flagsmith in Docker (`docker.flagsmith.com/flagsmith/flagsmith:latest` v2.295.2 + PostgreSQL 15.5 built-in warehouse), requiring **zero Flagsmith Cloud account**.

---

## 1. Official Rules, Eligibility & Deliverables

Based on the [Toggle Wars rules](https://www.wemakedevs.org/hackathons/flagsmith/rules), [schedule](https://www.wemakedevs.org/hackathons/flagsmith/schedule), and [submission portal](https://www.wemakedevs.org/hackathons/flagsmith/submit):

| Requirement | Rule Details |
| --- | --- |
| **Team Size** | 1 to 4 members. Every team member must register individually on [WeMakeDevs](https://www.wemakedevs.org/sign-up) (entrants under 18 require parent/guardian consent). |
| **Multi-Track Entry** | One project submission per team; the **same project may enter all applicable tracks** simultaneously when it satisfies each track's criteria. |
| **Deadline Note** | Official schedule closes **November 29, 2026 at 8:00 PM IST** (an organizer social post also referenced noon IST; submit as early as possible while the form is open). |
| **Head Starts & AI Policy** | Starting early (head starts) is explicitly permitted. AI coding/workflow tools are permitted provided the team understands every component and can explain the Flagsmith integration and results honestly. |
| **Required Deliverables** | 1. **Public GitHub repository** (accessible while signed out).<br>2. **Setup README** clearly documenting how Flagsmith is configured and used.<br>3. **2–3 minute demo video** (publicly viewable without sign-in).<br>4. **WeMakeDevs form submission** at `wemakedevs.org/hackathons/flagsmith/submit`. |

---

## 2. All 4 Tracks, Prizes & Community Draw

| Track | Theme | Prize | Core Judge Expectations |
| --- | --- | --- | --- |
| **Track 01** | *Test Something Real* | **$2,000** | A clear product hypothesis, two flag-controlled user experiences (`onboarding_experience_mode`), an outcome metric tracked via Flagsmith SDK events (`$flag_exposure` + `first_eval_success`), and honest Bayesian interpretation of results (labeled synthetic traffic permitted). |
| **Track 02** | *AI Agents and Feature Flags* | **$1,000** | Flagsmith CLI/API/MCP integration for AI release workflows, demonstrable engineering time saved (code triage + git correlation + removal diff), **explicit human approval before mutations**, and transparent blast-radius output. |
| **Track 03** | *Build on Open Source Flagsmith* | **PS5 + GTA 6 bundle** | Runs natively on **self-hosted open-source Flagsmith** (`docker.flagsmith.com/flagsmith/flagsmith:latest` + PostgreSQL warehouse) and delivers a reusable developer tool, dashboard, or workflow any engineering team can boot locally in minutes. |
| **Track 04** | *Flagsmith Agent Skills* | **$500** *(+ slated for official Flagsmith skills repo)* | Portable `agentskills.io`-compliant skill (`skills/flagsmith-release-autopilot/`) built around Flagsmith CLI v2 (`--json --jq`), completing an end-to-end job with compact token usage, multi-tool CLI chaining (`flagsmith` + `git` + optional `gh`), and production safety guardrails. |
| **Community Draw** | *GitHub Star Giveaway* | **AirPods** | Community draw for participants who star the official Flagsmith GitHub repository per organizer instructions. |

---

## 3. Official 4-Part Judging Scorecard & Track 04 Rubric

Per the [Toggle Wars judging scorecard](https://www.wemakedevs.org/hackathons/flagsmith#judging) and [organizer judging guide](https://www.wemakedevs.org/blogs/how-to-win-toggle-wars):

### General 4-Part Scorecard (All Tracks)

1. **Use of Flagsmith — The "Removal Test"**  
   *Question:* If you remove Flagsmith from the repository, does the project lose its core functionality?  
   *FlagPilot proof:* Without Flagsmith, FlagPilot has no experiment splits (`getExperimentFlag('onboarding_experience_mode')`), no `$flag_exposure` or `first_eval_success` event ingestion, no Dev vs. Prod feature-state matrix (`environments/{key}/featurestates/`), no identity/trait simulation (`POST /api/v1/identities/`), no static-drift baseline (`server/drift-scanner.mjs`), and no CLI v2 mutation targets. The entire application depends structurally on Flagsmith.
   *Experiment hygiene checks:* Stable session identities (`dev_<timestamp>_<rand>` or deterministic persona IDs), deferred evaluation (both arms receive exposure only on explicit user action, never on page load), correctly keyed occurrence conversions, and honest reporting of Bayesian credible intervals (blocking graduation when the 95% CI crosses zero).

2. **Impact**  
   Addresses four concrete operational pains in real feature-flag lifecycles: premature rollout of noisy experiments, slow incident kill-switch triage across code and segments, silent Dev-vs-Prod/code-vs-Flagsmith drift, and bloated LLM context windows from unfiltered API/CLI JSON payloads.

3. **Creativity**  
   Unifies an interactive Flagsmith experiment sandbox, a static AST/regex code-drift scanner, a Bayesian safety gate + human-in-the-loop approval queue, and an `agentskills.io` CLI skill in one coherent **FlagPilot Studio** workspace.

4. **Demo Video (25% of Total Score)**  
   Accounts for a full quarter of the total score. Must hook within 15 seconds, prove live Flagsmith integration on screen (FlagPilot Studio alongside the self-hosted Flagsmith dashboard), demonstrate that AI cannot mutate production without human approval, and showcase the Track 04 skill's `--json --jq` token savings.

### Track 04 Dedicated Rubric (*Flagsmith Agent Skills*)

| Criterion | How `flagsmith-release-autopilot` Satisfies It |
| --- | --- |
| **Completes the whole job** | Four cohesive Python scripts cover the full flag lifecycle: `graduate_experiment.py`, `incident_killswitch.py`, `flagsmith_preflight.py`, and `token_audit.py`. |
| **Token efficiency (`--json --jq`)** | Progressive disclosure keeps `SKILL.md` under 220 lines (87 lines) with on-demand `references/cli-patterns.md` and `references/safety-checklist.md`. Measured fixture benchmark in `TOKEN_BENCHMARK.md` cuts 72,812 bytes / 18,204 char/4 tokens down to 3,500 bytes / 878 tokens (**95.2% reduction**, **94.8% BPE reduction**). |
| **Creative CLI chaining** | Chains Flagsmith CLI v2 (`flagsmith flag list`, `flagsmith flag get`, `flagsmith evaluate`, `flagsmith api`, `flagsmith flag update`, `flagsmith flag disable/enable`) with `git grep`, `git log`, `git branch`, `git status`, and `gh`-ready incident/cleanup templates. |
| **Production safety guardrails** | Dry-run by default (`--approve` required for any mutation), Bayesian gate (`winProbability >= 0.95` and `ci_low > 0`, exit code `2` when blocked), inverse rollback command generated on every proposal, zero `shell=True`, zero `eval`/`exec`/`os.system`, and verified against NVIDIA SkillSpector with 0 critical/high issues. |

---

## 4. Track-by-Track Alignment Matrix (100% Self-Hosted Docker)

FlagPilot avoids external Flagsmith Cloud dependencies and multi-hour managed warehouse provisioning delays by running `docker.flagsmith.com/flagsmith/flagsmith:latest` (v2.295.2) locally with `USE_POSTGRES_FOR_ANALYTICS=true`, `EXPERIMENTATION_ENABLED=true`, and `TASK_RUN_METHOD=TASK_PROCESSOR`.

| Track | FlagPilot Feature | Self-Hosted Flagsmith Mechanism | Code & Verification Evidence |
| --- | --- | --- | --- |
| **Track 01** (*Test Something Real*) | **Onboarding Quickstart A/B Sandbox** (`control_static_docs` vs `variant_interactive_runner`) | MV flag `onboarding_experience_mode`, occurrence metric `first_eval_success`, `@flagsmith/flagsmith` v12.6.0 (`enableEvents: true`, `identify`, `getExperimentFlag`, `trackEvent`), Postgres analytics warehouse, deterministic persona traffic simulator (`early` N=40 vs `converged` N=400). | [ExperimentSandbox.jsx](src/views/ExperimentSandbox.jsx), [simulate-traffic.mjs](scripts/simulate-traffic.mjs), [BayesianChart.jsx](src/components/BayesianChart.jsx) |
| **Track 02** (*AI Agents & Feature Flags*) | **Zero-Trust Approval Console & Analyzer** | `agent-analyzer.mjs` reads Flagsmith flags/experiments/CLI overrides + `git log` + `drift-scanner.mjs`, emits `PENDING` proposals with exact CLI command, rollback command, blast radius, removal diff, and GitHub issue Markdown. Mutations run **only** inside `approval-engine.mjs` `decideApproval(..., 'approve', reviewer)`. | [agent-analyzer.mjs](server/agent-analyzer.mjs), [approval-engine.mjs](server/approval-engine.mjs), [ApprovalConsole.jsx](src/views/ApprovalConsole.jsx) |
| **Track 03** (*Open Source Flagsmith*) | **Turnkey Self-Hosted Stack + Studio** | Isolated `docker-compose.yml` on ports `8200` / `8201` (avoids colliding with local `8000` / `8001` services), idempotent `bootstrap.mjs` provisioning org/project/Dev+Prod envs/Master API key/Postgres warehouse/5 flags/MV experiment/`.env`/`flagsmith.json`, plus Express + React Dev/Prod Matrix, Drift Scanner & Identity Simulator. | [docker-compose.yml](docker-compose.yml), [bootstrap.mjs](scripts/bootstrap.mjs), [flagsmith-client.mjs](server/flagsmith-client.mjs), [OverviewMatrix.jsx](src/views/OverviewMatrix.jsx) |
| **Track 04** (*Flagsmith Agent Skills*) | **`flagsmith-release-autopilot` Skill + Audit UI** | Portable `agentskills.io` bundle using Flagsmith CLI v2 `--json --jq` projections, offline `--fixture` and `--live` modes, SkillSpector security scan integration, and live Token Efficiency Audit view. | [SKILL.md](skills/flagsmith-release-autopilot/SKILL.md), [TOKEN_BENCHMARK.md](skills/flagsmith-release-autopilot/TOKEN_BENCHMARK.md), [SkillAuditView.jsx](src/views/SkillAuditView.jsx) |

---

## 5. Pre-8:00 PM IST Submission Checklist

Complete these steps in order before submitting at [wemakedevs.org/hackathons/flagsmith/submit](https://www.wemakedevs.org/hackathons/flagsmith/submit):

- [ ] **1. Isolated Docker Stack Healthy** — Confirm FlagPilot containers are running on `8200`/`8201` (`npm run docker:up` and `curl http://localhost:8200/health/`).
- [ ] **2. Bootstrap & Live Simulation Verified** — Run `npm run bootstrap`, then `npm run simulate -- --phase=early --json` and `npm run simulate -- --phase=converged --json` against local Flagsmith; confirm experiment results in the Flagsmith UI at `http://localhost:8200`.
- [ ] **3. Automated Test & Security Gates Green** — Run `npm test`, `npm run build`, and `npm run lint:skill` after all final edits; confirm 0 failures and 0 critical/high SkillSpector findings.
- [ ] **4. Live Skill Scripts Tested** — Verify `flagsmith_preflight.py --live --json`, `incident_killswitch.py --live --query checkout_retry --json`, and `graduate_experiment.py --live --json` against the local Flagsmith instance.
- [ ] **5. Clean Git Repository Hygiene** — Confirm `.env`, `.env.local`, `flagsmith.json`, `data/approvals.json`, `data/audit-log.json`, and `node_modules/` remain gitignored (`git status`) with **zero committed secrets or tokens**.
- [ ] **6. Documentation & Submission Copy Finalized** — Ensure `README.md`, `SUBMISSION.md`, and `HACKATHON-ANALYSIS.md` reflect final verified numbers and exact commands.
- [ ] **7. Record & Publish 2:30 Demo Video** — Follow the shotlist in `SUBMISSION.md`; verify the uploaded video link plays in an incognito/signed-out browser window.
- [ ] **8. Public GitHub Check & Form Submission** — Push `main` to a public GitHub repo, verify the repo URL while signed out, submit via the WeMakeDevs form selecting all 4 tracks, save the submission confirmation receipt, and complete the Flagsmith GitHub star draw.
