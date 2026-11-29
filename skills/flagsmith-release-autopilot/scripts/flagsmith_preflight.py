#!/usr/bin/env python3
"""Preflight & Drift Check for Flagsmith Release Autopilot.

Chains `flagsmith flag list --json --jq` with `git status` and repo grep to
detect orphan flags in code, stale flags in Flagsmith, and Dev vs Prod drift.

Usage:
    python flagsmith_preflight.py --fixture [--json]
    python flagsmith_preflight.py --live [--json]
"""

import sys

sys.dont_write_bytecode = True

import argparse
import json
import os
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import eprint, flagsmith_cli_json, resolve_git_cli, run_cli_safe


FIXTURE_DEV_FLAGS = [
    {"name": "onboarding_experience_mode", "enabled": True},
    {"name": "ai_diff_preview", "enabled": True},
    {"name": "checkout_instant_retry", "enabled": True},
    {"name": "rate_limiter_v2", "enabled": True},
    {"name": "stale_legacy_banner", "enabled": False},
]

FIXTURE_PROD_FLAGS = [
    {"name": "onboarding_experience_mode", "enabled": True},
    {"name": "ai_diff_preview", "enabled": False},
    {"name": "checkout_instant_retry", "enabled": True},
    {"name": "rate_limiter_v2", "enabled": True},
]

FIXTURE_CODE_REFS = {
    "onboarding_experience_mode": ["src/onboarding/sandbox.tsx:12"],
    "ai_diff_preview": ["src/diff/preview.tsx:22"],
    "checkout_instant_retry": ["src/checkout/retry.ts:42"],
    "rate_limiter_v2": ["src/middleware/rate-limiter.ts:5"],
    "stale_legacy_banner": [],
    "dark_mode_legacy": ["src/theme/legacy.tsx:3"],
}


def get_live_flags(env: str) -> list[dict]:
    env_key_var = "FLAGSMITH_DEV_ENV_KEY" if env == "dev" else "FLAGSMITH_PROD_ENV_KEY"
    env_key = os.environ.get(env_key_var, "")
    if not env_key:
        eprint(f"{env_key_var} is required in --live mode.")
        sys.exit(1)
    data = flagsmith_cli_json(
        ["flag", "list"],
        jq_filter="[.[]? | {name: (.feature.name? // .feature), enabled: .enabled}]",
        env_key=env_key,
    )
    return [item for item in data if isinstance(item, dict) and item.get("name")] if isinstance(data, list) else []


def grep_code_references(flag_names: list[str], search_dir: str = "src") -> dict:
    refs: dict[str, list[str]] = {}
    try:
        git_bin = resolve_git_cli()
    except FileNotFoundError:
        return {name: [] for name in flag_names}

    for name in flag_names:
        rc, stdout, _ = run_cli_safe([git_bin, "grep", "-n", name, "--", search_dir], timeout=15)
        refs[name] = [line.strip() for line in stdout.strip().splitlines() if line.strip()] if rc == 0 and stdout.strip() else []
    return refs


def check_git_status() -> dict:
    try:
        git_bin = resolve_git_cli()
    except FileNotFoundError as exc:
        return {"clean": False, "dirty_files": [], "error": str(exc)}

    rc, stdout, stderr = run_cli_safe(
        [git_bin, "status", "--porcelain", "--", ".", ":(exclude).agents"],
        timeout=15,
    )
    if rc != 0:
        return {"clean": False, "dirty_files": [], "error": stderr.strip()}
    dirty = [line.strip() for line in stdout.strip().splitlines() if line.strip()]
    return {"clean": len(dirty) == 0, "dirty_files": dirty}


def classify_flags(dev_flags: list[dict], prod_flags: list[dict], code_refs: dict) -> list[dict]:
    dev_map = {f["name"]: f for f in dev_flags}
    prod_map = {f["name"]: f for f in prod_flags}
    all_names = sorted(set(dev_map.keys()) | set(prod_map.keys()) | set(code_refs.keys()))

    results = []
    for name in all_names:
        in_dev = name in dev_map
        in_prod = name in prod_map
        in_code = bool(code_refs.get(name))

        if in_code and not in_dev and not in_prod:
            status, detail = "orphan_in_code", "Referenced in code but missing in Flagsmith"
        elif (in_dev or in_prod) and not in_code:
            status, detail = "stale_in_flagsmith", "Defined in Flagsmith with no code references"
        elif in_dev and in_prod and dev_map[name]["enabled"] != prod_map[name]["enabled"]:
            status = "env_drift"
            detail = f"Dev={dev_map[name]['enabled']}, Prod={prod_map[name]['enabled']}"
        elif in_dev and not in_prod:
            status, detail = "env_drift", "Present in Dev but missing in Prod"
        elif in_prod and not in_dev:
            status, detail = "env_drift", "Present in Prod but missing in Dev"
        else:
            status, detail = "healthy", "Consistent across Dev, Prod, and code"

        results.append({
            "flag": name,
            "status": status,
            "detail": detail,
            "in_dev": in_dev,
            "in_prod": in_prod,
            "in_code": in_code,
            "code_locations": code_refs.get(name, []),
            "dev_enabled": dev_map.get(name, {}).get("enabled"),
            "prod_enabled": prod_map.get(name, {}).get("enabled"),
        })
    return results


def run_preflight(use_fixture: bool) -> dict:
    if use_fixture:
        dev_flags, prod_flags, code_refs = FIXTURE_DEV_FLAGS, FIXTURE_PROD_FLAGS, FIXTURE_CODE_REFS
        git_status = {"clean": True, "dirty_files": []}
    else:
        dev_flags = get_live_flags("dev")
        prod_flags = get_live_flags("prod")
        all_names = sorted({f["name"] for f in dev_flags + prod_flags})
        code_refs = grep_code_references(all_names)
        git_status = check_git_status()

    classifications = classify_flags(dev_flags, prod_flags, code_refs)
    summary = {
        "total": len(classifications),
        "healthy": sum(1 for c in classifications if c["status"] == "healthy"),
        "orphan_in_code": sum(1 for c in classifications if c["status"] == "orphan_in_code"),
        "stale_in_flagsmith": sum(1 for c in classifications if c["status"] == "stale_in_flagsmith"),
        "env_drift": sum(1 for c in classifications if c["status"] == "env_drift"),
    }
    return {
        "git_status": git_status,
        "flags": classifications,
        "summary": summary,
        "issues": [c for c in classifications if c["status"] != "healthy"],
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Preflight & Drift Check")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--fixture", action="store_true", help="Use fixture dataset")
    mode.add_argument("--live", action="store_true", help="Use live Flagsmith CLI v2")
    parser.add_argument("--json", action="store_true", dest="output_json", help="Output JSON")
    args = parser.parse_args()

    result = run_preflight(use_fixture=args.fixture)
    if args.output_json:
        print(json.dumps(result, indent=2))
    else:
        s = result["summary"]
        print(f"Flags checked: {s['total']} | healthy={s['healthy']} | drift={s['env_drift']} | orphan={s['orphan_in_code']} | stale={s['stale_in_flagsmith']}")
        for issue in result["issues"]:
            print(f"  [{issue['status']}] {issue['flag']}: {issue['detail']}")


if __name__ == "__main__":
    main()
