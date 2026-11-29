# toglewar hackathon

This workspace contains FlagPilot, a React and Express app for testing and managing releases on self-hosted Flagsmith.

## Project handoff

Read `docs/antigravity-handoff.md` when resuming the Toggle Wars work. FlagPilot is the active submission candidate in this workspace. Its target is self-hosted Flagsmith on ports 8200 and 8201 and FlagPilot Studio on port 4300. The earlier Rollback Room prototype is under `rollback-room/`.

The three recovered conversation transcripts are in the Git-ignored `artifacts/Antigravity_Chat_History.md`. Use them for historical requirements and decisions. Keep the archive out of public submissions. Use `SUBMISSION.md` for the current entry and judge-facing evidence.

## Agent tools

- Use `frontend-ui-engineering` or `ui-craft-dense-dashboard` for changes under `src/`. Use `code-review-and-quality` to review changes to the API, rollout logic, and approval engine.
- Use Context7 or official Flagsmith documentation to verify SDK and CLI behavior when changing the integration.
- When delegating verification, use the installed `test-engineer` or `code-reviewer` profile if the current client exposes it.
- Load these tools from the current client's installed catalog. If a local Antigravity skill entry is empty, look for the same skill in the installed plugin catalog.

## Project checks

- Read `skills/flagsmith-release-autopilot/SKILL.md` before changing experiment graduation, rollbacks, or flag drift checks. Use fixture mode for local validation. Keep live mutations behind the existing explicit human approval gate.
- Run `npm test` for project verification. Run `npm run lint:skill` for a static SkillSpector scan when changing the Flagsmith skill.
