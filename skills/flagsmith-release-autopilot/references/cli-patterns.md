# Flagsmith CLI v2 Patterns Reference

> Load this file on demand when constructing Flagsmith CLI v2 `--json --jq` commands.

All commands target **Flagsmith CLI v2** (`flagsmith version v2.0.0+`). Always include `--no-input` in automated scripts so the CLI never blocks on prompts.

## Token-Efficient Query Patterns (`--json --jq`)

### 1. List flags in current environment

```bash
flagsmith flag list --json --jq '[.[] | {name: .feature.name, enabled: .enabled, value: .feature_state_value}]'
```

### 2. Inspect a single flag state

```bash
flagsmith flag get onboarding_experience_mode --json --jq '{name: .feature.name, enabled: .enabled, value: .feature_state_value}'
```

### 3. Inspect segment and identity blast radius

```bash
# Segment overrides in priority order
flagsmith flag list --feature rate_limiter_v2 --json --jq '[.[] | {segment: .feature_segment, enabled: .enabled, priority: .priority}]'

# Identity overrides for a feature
flagsmith flag list --feature rate_limiter_v2 --identities --json --jq '[.[] | {identity: .identity, enabled: .enabled, value: .feature_state_value}]'
```

### 4. Read experiment metrics via `flagsmith api`

```bash
flagsmith api api/v1/environments/<ENV_KEY>/experiments/<EXPERIMENT_ID>/results/ \
  --json --jq '{results: [.results[]? | {variant: .variant, conversions: .conversions, evaluations: .evaluations, conversion_rate: .conversion_rate}]}'
```

### 5. Evaluate an identity with transient traits

```bash
flagsmith evaluate --identity user_42 --trait plan=pro --trait beta=true \
  --json --jq '[.flags[] | {name: .feature.name, enabled: .enabled, value: .feature_state_value}]'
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

```bash
flagsmith flag update <feature_name> --weight <winner>=100,<loser>=0 -e <ENV_KEY> --no-input --yes
```

### Delete a graduated or stale feature after code cleanup

```bash
flagsmith feature delete <feature_name> --no-input --yes
```
