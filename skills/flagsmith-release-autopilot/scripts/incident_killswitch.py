#!/usr/bin/env python3
"""Incident Kill-Switch for Flagsmith Release Autopilot.

Traces error keywords or stack traces via git log and repo grep to the
matching Flagsmith feature flag, inspects segment/identity blast radius via
--json --jq, and prepares exact disable + rollback commands.
NEVER executes flagsmith flag disable unless --approve is explicitly passed.

Usage:
    python incident_killswitch.py --fixture --query checkout_retry [--json]
    python incident_killswitch.py --live --query checkout_retry [--approve] [--json]
"""

import sys

sys.dont_write_bytecode = True

import argparse
import json
import os
import re
from pathlib import Path
from typing import Optional

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (
    eprint,
    flagsmith_cli_json,
    resolve_api_url,
    resolve_flagsmith_cli,
    resolve_git_cli,
    run_cli,
    run_cli_safe,
)


# ---------------------------------------------------------------------------
# Fixture data
# ---------------------------------------------------------------------------

FIXTURE_FLAGS = [
    {"name": "onboarding_experience_mode", "enabled": True},
    {"name": "ai_diff_preview", "enabled": True},
    {"name": "checkout_instant_retry", "enabled": True},
    {"name": "rate_limiter_v2", "enabled": True},
    {"name": "stale_legacy_banner", "enabled": False},
]

FIXTURE_FLAG_DETAIL = {
    "checkout_instant_retry": {
        "feature": {"name": "checkout_instant_retry", "id": 3},
        "enabled": True,
        "environment": {"name": "Development"},
        "segment_overrides": [
            {"segment": {"name": "enterprise_customers"}, "enabled": True},
            {"segment": {"name": "beta_testers"}, "enabled": True},
        ],
        "identity_count": 8,
    }
}

FIXTURE_GIT_LOG = (
    "a1b2c3d 2026-11-28 fix(checkout): add instant retry backoff for checkout_instant_retry\n"
    "e4f5g6h 2026-11-26 feat(checkout): wire checkout_instant_retry flag in payments flow\n"
    "i7j8k9l 2026-11-24 chore: seed checkout_instant_retry feature flag"
)

FIXTURE_CODE_REFS = [
    {"file": "src/checkout/retry.ts", "line": 42, "text": 'if (flagsmith.hasFeature("checkout_instant_retry")) {'},
    {"file": "src/checkout/retry.ts", "line": 67, "text": '  trackExposureEvent("checkout_instant_retry");'},
    {"file": "src/api/payments.ts", "line": 15, "text": 'const retryEnabled = flagsmith.hasFeature("checkout_instant_retry");'},
]


def find_matching_flag(query: str, flags: list[dict]) -> Optional[dict]:
    """Match an error keyword/trace to the closest Flagsmith flag name."""
    normalized = re.sub(r"[^a-z0-9]+", "_", query.lower()).strip("_")
    for flag in flags:
        if flag["name"].lower() == normalized:
            return flag
    for flag in flags:
        fname = flag["name"].lower()
        if normalized in fname or fname in normalized:
            return flag

    query_tokens = {t for t in normalized.split("_") if t}
    best_match = None
    best_score = 0
    for flag in flags:
        flag_tokens = {t for t in flag["name"].lower().split("_") if t}
        score = len(query_tokens & flag_tokens)
        if score > best_score:
            best_score = score
            best_match = flag
    return best_match


def get_live_flags(env_key: str) -> list[dict]:
    if not env_key:
        eprint("FLAGSMITH_DEV_ENV_KEY or --env-key is required in --live mode.")
        sys.exit(1)
    data = flagsmith_cli_json(
        ["flag", "list"],
        jq_filter="[.[]? | {name: (.feature.name? // .feature), enabled: .enabled}]",
        env_key=env_key or None,
    )
    return [item for item in data if isinstance(item, dict) and item.get("name")] if isinstance(data, list) else []


def get_fixture_blast_radius(flag_name: str) -> dict:
    detail = FIXTURE_FLAG_DETAIL.get(flag_name, {})
    segments = [
        {"segment": s["segment"]["name"], "enabled": s["enabled"]}
        for s in detail.get("segment_overrides", [])
    ]
    return {
        "flag": flag_name,
        "enabled": detail.get("enabled", True),
        "environment": detail.get("environment", {}).get("name", "Development"),
        "segments_affected": segments,
        "identity_count": detail.get("identity_count", 0),
    }


def _normalize_blast_radius(
    flag_name: str,
    env_key: str,
    segments: object,
    identities: object,
    currently_enabled: bool = True,
) -> dict:
    seg_list = [s for s in segments if isinstance(s, dict)] if isinstance(segments, list) else []
    if isinstance(identities, int) and not isinstance(identities, bool):
        id_count = identities
    elif isinstance(identities, list):
        id_count = len(identities)
    else:
        id_count = 0
    return {
        "flag": flag_name,
        "enabled": bool(currently_enabled),
        "environment": env_key or "default",
        "segments_affected": seg_list,
        "identity_count": id_count,
    }


def get_live_blast_radius(flag_name: str, env_key: str, currently_enabled: bool = True) -> dict:
    """Inspect segment and identity overrides via Flagsmith CLI v2 --json --jq."""
    try:
        segments = flagsmith_cli_json(
            ["flag", "list", "--feature", flag_name],
            jq_filter="[.[]? | {segment: (.segment.name? // .feature_segment.segment.name? // .feature_segment // .segment), enabled: .enabled}]",
            env_key=env_key or None,
        )
    except Exception:
        segments = []

    try:
        identities = flagsmith_cli_json(
            ["flag", "list", "--feature", flag_name, "--identities"],
            jq_filter="if . == null then 0 else ([.[]?] | length) end",
            env_key=env_key or None,
        )
    except Exception:
        identities = 0

    return _normalize_blast_radius(
        flag_name,
        env_key,
        segments,
        identities,
        currently_enabled=currently_enabled,
    )


def get_git_log(query: str, flag_name: str, use_fixture: bool) -> str:
    if use_fixture:
        return FIXTURE_GIT_LOG
    try:
        git_bin = resolve_git_cli()
    except FileNotFoundError:
        return ""
    tokens = [t for t in re.split(r"[^A-Za-z0-9_]+", query) if len(t) >= 3]
    grep_term = flag_name if flag_name else (tokens[0] if tokens else query)
    rc, stdout, _ = run_cli_safe(
        [git_bin, "log", "--oneline", "--since=30.days", f"--grep={grep_term}", "-n", "15"],
        timeout=15,
    )
    return stdout.strip() if rc == 0 else ""


def get_code_references(flag_name: str, use_fixture: bool) -> list[dict]:
    if use_fixture:
        return FIXTURE_CODE_REFS
    try:
        git_bin = resolve_git_cli()
    except FileNotFoundError:
        return []
    refs = []
    rc, stdout, _ = run_cli_safe([git_bin, "grep", "-n", flag_name, "--", ".", ":(exclude).agents"], timeout=15)
    if rc == 0 and stdout.strip():
        for line in stdout.strip().splitlines()[:25]:
            parts = line.split(":", 2)
            if len(parts) >= 3:
                refs.append({
                    "file": parts[0],
                    "line": int(parts[1]) if parts[1].isdigit() else 0,
                    "text": parts[2].strip(),
                })
    return refs


def analyze_incident(query: str, use_fixture: bool, approve: bool = False, env_key: str = "") -> dict:
    flags = FIXTURE_FLAGS if use_fixture else get_live_flags(env_key)
    matched = find_matching_flag(query, flags)
    if not matched:
        return {
            "status": "NO_MATCH",
            "query": query,
            "message": f"No matching flag found for query '{query}'",
            "available_flags": [f["name"] for f in flags],
            "executed": False,
        }

    flag_name = matched["name"]
    blast = (
        get_fixture_blast_radius(flag_name)
        if use_fixture
        else get_live_blast_radius(flag_name, env_key, currently_enabled=bool(matched.get("enabled", True)))
    )
    git_log = get_git_log(query, flag_name, use_fixture)
    code_refs = get_code_references(flag_name, use_fixture)
    env_display = env_key or "<ENV_KEY>"

    disable_cmd = f"flagsmith flag disable {flag_name} -e {env_display} --no-input --yes"
    rollback_cmd = f"flagsmith flag enable {flag_name} -e {env_display} --no-input --yes"

    ref_lines = "\n".join(f"- `{r['file']}:{r['line']}`: {r['text']}" for r in code_refs)
    issue_body = (
        f"## Incident Follow-Up: `{flag_name}`\n\n"
        f"- **Trigger query:** `{query}`\n"
        f"- **Blast radius:** {len(blast['segments_affected'])} segments, {blast['identity_count']} identity overrides\n\n"
        f"### Kill-Switch Command\n```bash\n{disable_cmd}\n```\n\n"
        f"### Instant Rollback Command\n```bash\n{rollback_cmd}\n```\n\n"
        f"### Code References\n{ref_lines or '- (none)'}\n"
    )

    result = {
        "status": "ANALYZED",
        "query": query,
        "matched_flag": flag_name,
        "currently_enabled": matched["enabled"],
        "blast_radius": blast,
        "git_log": git_log,
        "code_references": code_refs,
        "disable_command": disable_cmd,
        "rollback_command": rollback_cmd,
        "incident_template": {
            "title": f"Incident: disable {flag_name} ({query})",
            "body": issue_body,
        },
        "executed": False,
    }

    if not approve:
        result["mutation_status"] = "DRY_RUN — pass --approve to execute kill-switch"
    elif use_fixture:
        result["mutation_status"] = "APPROVED_FIXTURE — simulated dry-run (no remote mutation in fixture mode)"
    elif not env_key:
        result["mutation_status"] = "SKIPPED — FLAGSMITH_DEV_ENV_KEY or --env-key required for live execution"
    else:
        cli = resolve_flagsmith_cli()
        cmd = [cli, "flag", "disable", flag_name, "-e", env_key, "--no-input", "--yes"]
        api_url = resolve_api_url()
        if api_url:
            cmd.extend(["--api-url", api_url])
        run_cli(cmd, timeout=15)
        result["executed"] = True
        result["mutation_status"] = "EXECUTED — flag disabled via Flagsmith CLI"

    return result


def main() -> None:
    parser = argparse.ArgumentParser(description="Incident Kill-Switch")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--fixture", action="store_true", help="Use fixture dataset")
    mode.add_argument("--live", action="store_true", help="Use live Flagsmith CLI v2")
    parser.add_argument("--query", required=True, help="Error trace or keyword")
    parser.add_argument("--env-key", default="")
    parser.add_argument("--approve", action="store_true", help="Approve and execute flag disable")
    parser.add_argument("--json", action="store_true", dest="output_json", help="Output JSON")
    args = parser.parse_args()

    effective_env_key = args.env_key or ("" if args.fixture else os.environ.get("FLAGSMITH_DEV_ENV_KEY", ""))
    result = analyze_incident(
        args.query, use_fixture=args.fixture, approve=args.approve, env_key=effective_env_key
    )

    if args.output_json:
        print(json.dumps(result, indent=2))
    else:
        if result["status"] == "NO_MATCH":
            print(result["message"])
            sys.exit(1)
        print(f"Matched flag: {result['matched_flag']} (enabled={result['currently_enabled']})")
        print(f"Disable:      {result['disable_command']}")
        print(f"Rollback:     {result['rollback_command']}")
        print(f"Status:       {result['mutation_status']}")


if __name__ == "__main__":
    main()
