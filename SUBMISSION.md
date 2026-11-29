# FlagPilot — Toggle Wars Submission Package

Ready-to-paste fields for the [Toggle Wars submission portal](https://www.wemakedevs.org/hackathons/flagsmith/submit) (`https://www.wemakedevs.org/hackathons/flagsmith/submit`), plus a 2:30 Demo Video Shotlist aligned with the 25% Demo Video judging criterion.

---

## Ready-to-Paste WeMakeDevs Submission Fields

### Project Name
```text
FlagPilot
```

### Tracks Entered
- [x] **Track 01:** Test Something Real ($2,000)
- [x] **Track 02:** AI Agents and Feature Flags ($1,000)
- [x] **Track 03:** Build on Open Source Flagsmith (PS5 + GTA 6 bundle)
- [x] **Track 04:** Flagsmith Agent Skills ($500)

### One-Line Pitch
```text
A zero-trust feature flag, Bayesian experimentation, and CLI release autopilot built natively on self-hosted Flagsmith with human-gated rollouts, code-drift detection, and >90% token-efficient agent skills.
```

### Project Description
```text
FlagPilot is a full-stack feature-flag governance studio and portable AI agent skill suite built natively on self-hosted open-source Flagsmith (v2.295.2 + PostgreSQL warehouse) — requiring zero Flagsmith Cloud account.

What it solves:
1. Premature experiment rollouts (Track 01 — Test Something Real): FlagPilot runs an A/B onboarding experiment on multivariate flag `onboarding_experience_mode` (`control_static_docs` vs `variant_interactive_runner`) using `@flagsmith/flagsmith` (`enableEvents: true`). Evaluation via `flagsmith.identify()` and `getExperimentFlag()` is strictly deferred until explicit user start, and conversions emit `first_eval_success` events to the local Flagsmith Postgres warehouse. Built-in Beta-Binomial Bayesian analysis blocks graduation whenever the 95% credible interval crosses zero (`early` N=40) and unlocks graduation only after convergence (`converged` N=400, win probability >= 95%, CI lower bound > 0).
2. Unsafe AI mutations & slow incident triage (Track 02 — AI Agents and Feature Flags): FlagPilot's analyzer chains Flagsmith CLI v2, `git log`, and static code scanning to diagnose incidents (`incident_killswitch`) or graduate experiments (`graduate_experiment`). AI analysis is strictly propose-only — it NEVER mutates Flagsmith directly. Every proposal enters a `PENDING` human approval queue with segment blast radius, removal diff, ready-to-file incident Markdown, exact Flagsmith CLI command, and instant inverse rollback command. Mutations execute only when an operator clicks Approve, recorded in an append-only audit log.
3. Turnkey self-hosted developer tooling (Track 03 — Build on Open Source Flagsmith): Isolated Docker Compose stack (ports 8200/8201) + idempotent `npm run bootstrap` provisions org, project, Development/Production environments, Master API key, built-in Postgres analytics warehouse, 5 feature flags, and running experiment in one command. FlagPilot Studio (port 4300) adds a live Dev-vs-Prod Flag Matrix, static SDK Drift Scanner (`orphan_in_code`, `stale_in_flagsmith`, `env_drift`, `missing_fallback`), and live Identity/Trait evaluation simulator.
4. Token-bloated agent workflows (Track 04 — Flagsmith Agent Skills): `skills/flagsmith-release-autopilot/` is a portable `agentskills.io` bundle powered by Flagsmith CLI v2 (`--json --jq`). Across 4 real lifecycle operations (`flag_list`, `segment_blast_radius`, `experiment_metrics`, `identity_evaluation`), `--json --jq` projections achieve a 95.2% byte and char/4 token reduction (72,812 -> 3,500 bytes; 18,204 -> 878 tokens) in the measured fixture benchmark, verified with NVIDIA SkillSpector (0 critical/high findings) and strict `--approve` mutation guards.
```

### How Flagsmith Is Used (Removal Test)
```text
Removing Flagsmith completely breaks FlagPilot:
- Client SDK (`@flagsmith/flagsmith` v12.6.0): Drives experiment arm assignment (`onboarding_experience_mode`), deferred exposure hygiene (`identify` + `getExperimentFlag`), feature/trait reads (`hasFeature`, `getValue`), and `first_eval_success` warehouse events.
- Self-Hosted REST & Admin APIs: Powers the Dev-vs-Prod feature state matrix, live identity evaluation (`POST /api/v1/identities/`), experiment exposure/results ingestion (`USE_POSTGRES_FOR_ANALYTICS=true`), and bootstrap provisioning.
- Flagsmith CLI v2 (`--json --jq`): Powers the Track 04 `flagsmith-release-autopilot` skill (`flag list`, `flag update`, `flag disable`, `flag enable`, `evaluate`, `api`), static drift verification, and human-approved mutations.
```

### AI Tooling & Disclosure (Per Hackathon Rules)
```text
We used AI coding assistants during development to accelerate scaffolding, UI polish, and test authoring. Every Flagsmith SDK call, self-hosted Postgres warehouse payload, Flagsmith CLI v2 `--json --jq` projection, Bayesian Beta-Binomial calculation, and security constraint was designed, inspected, and locally verified end-to-end against Docker Flagsmith v2.295.2, `npm test`, and NVIDIA SkillSpector.
```

### Submission Links (Verify Public Access in Incognito Before Submitting)
- **Public GitHub Repository URL:** `<ADD_PUBLIC_GITHUB_REPO_URL>`
- **Public Demo Video URL (2:30):** `<ADD_PUBLIC_DEMO_VIDEO_URL>`
- **Submission Portal:** https://www.wemakedevs.org/hackathons/flagsmith/submit

---

## 2:30 Demo Video Shotlist (25% of Judging Score)

> Keep pacing crisp, stay under 3 minutes (target **2:30**), use readable 16px+ terminal/editor font, and keep FlagPilot Studio (`http://localhost:4300`) and Self-Hosted Flagsmith (`http://localhost:8200`) side-by-side or cleanly switched.

| Time | Segment | What to Show on Screen | Key Spoken Points |
| --- | --- | --- | --- |
| **0:00 – 0:15** | **15s Problem Hook** | Title / FlagPilot Studio overview + quick visual of 4 failures (noisy rollout, slow outage triage, Dev/Prod drift, giant raw JSON dump). | *"Teams ship experiments before credible intervals clear zero, waste minutes hunting culprit flags during outages, lose Dev/Prod parity, and burn thousands of LLM tokens on raw Flagsmith JSON. FlagPilot fixes all four — 100% locally on open-source Flagsmith."* |
| **0:15 – 0:55** | **Track 01: Live A/B Sandbox + Self-Hosted Flagsmith Dashboard** | Show `localhost:4300` **Experiment sandbox** alongside `localhost:8200` Flagsmith UI (`Quickstart Sandbox vs Static Docs`). Click **Start quickstart evaluation**, toggle `plan`/`beta`, click **Evaluate flags and track conversion**. Click **Simulate Early Sample (N=40)** -> show CI crossing zero (blocked), then **Simulate Converged Run (N=400)** -> show >=95% win prob clearing zero. Flash terminal output of `npm run simulate -- --phase=converged --json` hitting Flagsmith Postgres warehouse. | *"No Flagsmith Cloud needed. Exposure is strictly deferred until user start (`identify` + `getExperimentFlag`), firing `first_eval_success` to Flagsmith's local Postgres warehouse. With N=40, the 95% credible interval crosses zero so rollout is blocked; at N=400, the interactive runner clears zero cleanly."* |
| **0:55 – 1:40** | **Track 02 & 03: Drift Matrix + Human-Gated Approval Console** | Switch to **Flag matrix & drift** (`ai_diff_preview` Dev vs Prod drift, static code refs in `src/`, live identity trait test). Switch to **Approval console**: run `incident_killswitch` for `checkout_retry` and `graduate_experiment`. Point out **PENDING** status, blast radius, removal diff, GitHub issue markdown, and rollback CLI. Click **Approve** and verify Flagsmith UI (`localhost:8200`) reflects the change + audit log updates. | *"Agents never mutate Flagsmith autonomously. FlagPilot scans Dev vs Prod drift and git history, proposes exact CLI + rollback commands, and pauses at a human approval gate. Only clicking Approve executes the Flagsmith CLI/API change and writes the immutable audit log."* |
| **1:40 – 2:15** | **Track 04: `flagsmith-release-autopilot` CLI Skill & Token Audit** | Show **Skill & token audit** tab + terminal running `graduate_experiment.py --fixture noisy` (exit code `2`), `incident_killswitch.py --live --query checkout_retry --json`, `flagsmith_preflight.py --live --json`, and `npm run lint:skill`. Highlight **95.2% token reduction** via `--json --jq` and **0 critical/high** SkillSpector findings. | *"Our Track 04 `agentskills.io` skill chains Flagsmith CLI v2 `--json --jq` with git to cut context size by 95.2% across 4 operations, enforces Bayesian and `--approve` guardrails, and passes NVIDIA SkillSpector with zero critical/high findings."* |
| **2:15 – 2:30** | **Reproducibility & Close** | Terminal showing `npm run docker:up`, `npm run bootstrap`, `npm test`, and repo link. | *"Clone, run Docker up + bootstrap, and FlagPilot provisions the entire self-hosted Flagsmith stack in minutes. Everything is open source on GitHub — thanks for watching."* |
