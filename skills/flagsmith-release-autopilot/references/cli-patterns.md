# Flagsmith CLI v2 Patterns Reference

> Load this file on demand when constructing Flagsmith CLI v2 `--json --jq` commands.

All commands target **Flagsmith CLI v2** (`flagsmith version v2.0.0+`). Always include `--no-input` in automated scripts so the CLI never blocks on prompts.

## Self-Hosted Authentication & URL Rules

When targeting a self-hosted Flagsmith instance (e.g. `http://localhost:8200`) instead of `https://api.flagsmith.com`:
- CLI v2 requires a host-scoped token env var: `FLAGSMITH_API_KEY_<sanitized_host_port>` (for `http://localhost:8200`, `FLAGSMITH_API_KEY_localhost_8200`).
- Plain `FLAGSMITH_API_KEY` is ignored/rejected when `--api-url` is not `api.flagsmith.com`.
- `flagsmith evaluate` requires `--sdk-api-url` / `FLAGSMITH_SDK_API_URL` **without** trailing `/api/v1` (e.g. `http://localhost:8200`), because CLI v2 appends `/api/v1` automatically.

## Token-Efficient Query Patterns (`--json --jq`)

### 1. List flags in current environment

```bash
flagsmith flag list --json --jq '[.[]? | {name: (.feature.name? // .feature), enabled: .enabled, value: (.value? // .feature_state_value?)}]'
```

### 2. Inspect a single flag state

```bash
flagsmith flag get onboarding_experience_mode --json --jq '{name: (.feature.name? // .feature), enabled: .enabled, value: (.value? // .feature_state_value?), variants: .variants?}'
```

### 3. Inspect segment and identity blast radius

```bash
# Segment overrides in priority order
flagsmith flag list --feature onboarding_experience_mode --json --jq '[.[]? | {segment: (.segment.name? // .feature_segment // .segment), enabled: .enabled, priority: .priority}]'

# Identity overrides for a feature (safe on empty/null responses)
flagsmith flag list --feature rate_limiter_v2 --identities --json --jq 'if . == null then 0 else ([.[]?] | length) end'
```

### 4. Read experiment metrics via `flagsmith api`

```bash
flagsmith api api/v1/environments/<ENV_KEY>/experiments/<EXPERIMENT_ID>/results/ \
  --json --jq '{as_of: .results.as_of?, metrics: [.results.payload.metrics[]? | {variants: .variants, inference: .inference}]}'
```

### 5. Evaluate an identity with transient traits

```bash
flagsmith evaluate --identity user_42 --trait plan=pro --trait beta=true --sdk-api-url http://localhost:8200 \
  --json --jq '[.flags[]? | {name: (.name? // .feature.name?), enabled: .enabled, value: (.value? // .feature_state_value?)}]'
```

### 6. Discover environments and projects

```bash
flagsmith environment list --json --jq '[.[] | {name: .name, api_key: .api_key}]'
flagsmith project list --json --jq '[.[] | {id: .id, name: .name}]'
```

## Human-Approved Mutation Commands

Execute these ONLY after explicit human approval (`--approve`):

### Disable a flag (kill-switch)

```bash
flagsmith flag disable <flag_name> -e <ENV_KEY> --no-input --yes
```

### Re-enable a flag (rollback)

```bash
flagsmith flag enable <flag_name> -e <ENV_KEY> --no-input --yes
```

### Graduate an experiment winner (re-weight multivariate variants)

The control option is the flag's unallocated default value (`--value`), not a `--weight` variant key. Never pass `control=0` to `--weight`:

```bash
flagsmith flag update <feature_name> --enable --weight <winner>=100 --value <winner> -e <ENV_KEY> --no-input --yes
# Rollback to control default:
flagsmith flag update <feature_name> --enable --weight <winner>=0 --value <control_value> -e <ENV_KEY> --no-input --yes
```

### Delete a graduated or stale feature after code cleanup

```bash
flagsmith feature delete <feature_name> --no-input --yes
```
