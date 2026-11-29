# FlagPilot handoff from Antigravity

The three conversations below cover the project choice, self-hosted setup, and Studio preview. Their recoverable user and assistant messages are in the local, Git-ignored `artifacts/Antigravity_Chat_History.md`.

The supplied ChatGPT share pages returned a preview without conversation text. The Antigravity archive is the available transcript evidence. Its completeness against the shared pages is unverified.

| Conversation | What it established |
| --- | --- |
| `11ec2dbc-2211-4e97-8958-48469c33d6f4` | Selected FlagPilot for WeMakeDevs Toggle Wars. The four workstreams became the onboarding experiment, human-approved release workflows, self-hosted drift tooling, and a portable CLI skill. |
| `e85398d1-6256-4317-b9db-fc9bd62ee8c8` | The user has no Flagsmith Cloud account and asked to move the work to Codex, work quickly, and conserve credits. FlagPilot targets the isolated self-hosted Flagsmith stack on ports 8200 and 8201. The separate Rollback Room prototype used ports 8000 and 8001. |
| `968d4a20-8e72-4467-ad8f-07259e09e738` | The earlier Studio preview used port 4300 and flagged the incident action and parity table for responsive QA. It served an older bundle after Windows blocked a native Rollup binary. |

## Decisions to carry forward

- Keep `onboarding_experience_mode` behind a real multivariate Flag. Start SDK exposure only when the user starts the quickstart, and track `first_eval_success`. Label simulated traffic and keep the sample sizes explicit.
- Preserve the Bayesian gate and human approval boundary for changes. Analysis should create a proposal. Execution belongs to the explicit approval flow. Use project fixtures for checks that require no state changes.
- Keep the release skill CLI-driven. Describe the recorded 95.2% reduction as a fixture result from byte counts and the documented character-based token estimate. The live benchmark has its own evidence.
- Treat entries in the archived chat as historical. The worktree, test results, and current I/O take precedence over its historical tool status and shipping claims.

## Current continuation

- The checkout contains the four Studio views, Docker Compose configuration, bootstrapper, simulator, portable skill, and a submission draft with a 2:30 video shotlist. Keep the existing source changes together when preparing a release.
- The current session could resolve Flagsmith CLI v2.0.0. Docker Desktop denied access to its named pipe, and the standalone Studio process could not bind `127.0.0.1:4300` from this session. A fresh live Flagsmith run and production mutation verification require an environment with access to the local services.
- The [official Toggle Wars page](https://www.wemakedevs.org/hackathons/flagsmith) lists the submission deadline as November 29, 2026 at 8:00 PM IST. This checkout has no Git remote configured, and `SUBMISSION.md` still has placeholders for the public FlagPilot repository and demo video URLs. The existing Rollback Room video is for the separate prototype.
