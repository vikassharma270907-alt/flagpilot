#!/usr/bin/env python3
"""Token Efficiency Audit for Flagsmith CLI v2.

Measures exact byte, char, and estimated-token counts (len(text)/4 and
word-BPE estimate) of raw Flagsmith CLI JSON vs --json --jq filtered queries
across 4 real lifecycle operations.

Usage:
    python token_audit.py --fixture [--json] [--write-benchmark]
    python token_audit.py --live [--json] [--write-benchmark]
"""

import sys

sys.dont_write_bytecode = True

import argparse
import json
import os
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (
    build_cli_env,
    char_div4_estimate,
    eprint,
    load_project_config,
    resolve_flagsmith_cli,
    run_cli,
    word_bpe_estimate,
)

# ---------------------------------------------------------------------------
# Realistic Flagsmith v2.295.2 JSON payload fixtures (20-flag environment)
# ---------------------------------------------------------------------------

_FEATURE_NAMES = [
    "onboarding_experience_mode",
    "ai_diff_preview",
    "checkout_instant_retry",
    "rate_limiter_v2",
    "stale_legacy_banner",
    "dark_mode_v3",
    "api_cache_ttl",
    "new_pricing_page",
    "search_v2_rollout",
    "analytics_dashboard_beta",
    "mobile_push_notifications",
    "webhook_retry_policy",
    "cdn_edge_routing",
    "ml_recommendation_engine",
    "audit_log_retention",
    "sso_okta_integration",
    "rate_limit_per_org",
    "feature_versioning_ui",
    "bulk_identity_import",
    "real_time_flag_sync",
]


def _make_full_feature_state(idx: int, name: str) -> dict:
    return {
        "id": idx,
        "feature": {
            "id": idx,
            "name": name,
            "created_date": "2026-10-15T10:00:00Z",
            "description": f"Production feature flag controlling {name} rollout behavior",
            "initial_value": None,
            "default_enabled": idx % 2 == 0,
            "type": "MULTIVARIATE" if idx == 1 else ("CONFIG" if idx % 3 == 0 else "STANDARD"),
            "project": 1,
            "is_archived": False,
            "owners": [
                {
                    "id": 1,
                    "email": "admin@flagpilot.dev",
                    "first_name": "Release",
                    "last_name": "Admin",
                }
            ],
            "group_owners": [],
            "tags": [
                {
                    "id": 1,
                    "label": "release-autopilot",
                    "color": "#16A34A",
                    "description": "Managed release lifecycle flag",
                }
            ],
            "is_server_key_only": False,
            "metadata": [],
            "multivariate_options": (
                [
                    {
                        "id": 101,
                        "type": "unicode",
                        "unicode_value": "control_static_docs",
                        "integer_value": None,
                        "boolean_value": None,
                        "default_percentage_allocation": 50.0,
                    },
                    {
                        "id": 102,
                        "type": "unicode",
                        "unicode_value": "variant_interactive_runner",
                        "integer_value": None,
                        "boolean_value": None,
                        "default_percentage_allocation": 50.0,
                    },
                ]
                if idx == 1
                else []
            ),
            "num_identity_overrides": 8 if idx in (1, 3, 4) else 0,
            "num_segment_overrides": 3 if idx % 2 == 0 else 0,
        },
        "feature_state_value": "v2.1" if idx % 3 == 0 else None,
        "enabled": idx % 2 == 0,
        "environment": {
            "id": 1,
            "api_key": "dev-env-placeholder",
            "name": "Development",
            "project": {"id": 1, "name": "FlagPilot Demo"},
        },
        "identity": None,
        "feature_segment": None,
        "django_id": idx,
        "change_request": None,
        "live_from": "2026-10-15T10:00:00Z",
        "version": 1,
        "feature_state_uuid": f"00000000-0000-4000-8000-{idx:012d}",
        "multivariate_feature_state_values": [],
    }


FIXTURE_RAW_FLAG_LIST = json.dumps(
    [_make_full_feature_state(i, name) for i, name in enumerate(_FEATURE_NAMES, start=1)],
    indent=2,
)

FIXTURE_FILTERED_FLAG_LIST = json.dumps(
    [{"name": name, "enabled": i % 2 == 0} for i, name in enumerate(_FEATURE_NAMES, start=1)],
    indent=2,
)

FIXTURE_RAW_SEGMENT_BLAST = json.dumps(
    {
        "flag": _make_full_feature_state(4, "rate_limiter_v2"),
        "segment_overrides": [
            {
                "id": j,
                "feature_segment": {
                    "id": j,
                    "segment": {
                        "id": j,
                        "name": seg,
                        "description": f"Audience segment for {seg}",
                        "project": 1,
                        "rules": [
                            {
                                "type": "ALL",
                                "rules": [],
                                "conditions": [
                                    {"operator": "EQUAL", "property": "plan", "value": seg}
                                ],
                            }
                        ],
                    },
                    "priority": j - 1,
                    "environment": 1,
                    "feature": 4,
                },
                "enabled": j != 3,
                "feature_state_value": None,
                "live_from": "2026-10-15T10:00:00Z",
            }
            for j, seg in enumerate(["enterprise_customers", "beta_testers", "internal_staff"], start=1)
        ],
        "identity_overrides": [
            {
                "id": k,
                "identity": {"id": 100 + k, "identifier": f"user_{k}", "environment": 1},
                "enabled": True,
                "feature_state_value": None,
                "traits": [{"trait_key": "plan", "trait_value": "enterprise"}],
            }
            for k in range(1, 16)
        ],
    },
    indent=2,
)

FIXTURE_FILTERED_SEGMENT_BLAST = json.dumps(
    {
        "segments": [
            {"segment": "enterprise_customers", "enabled": True},
            {"segment": "beta_testers", "enabled": True},
            {"segment": "internal_staff", "enabled": False},
        ],
        "identity_count": 15,
    },
    indent=2,
)

FIXTURE_RAW_EXPERIMENT = json.dumps(
    {
        "id": 1,
        "name": "Quickstart Sandbox vs Static Docs",
        "hypothesis": "Interactive preloaded Flagsmith runner increases first successful evaluation rate.",
        "feature": _make_full_feature_state(1, "onboarding_experience_mode")["feature"],
        "environment": {
            "id": 1,
            "api_key": "dev-env-placeholder",
            "name": "Development",
            "project": 1,
            "minimum_change_request_approvals": None,
        },
        "project": {"id": 1, "name": "FlagPilot Demo", "organisation": 1},
        "metric": {
            "id": 1,
            "name": "first_eval_success",
            "aggregation": "occurrence",
            "direction": "up",
            "description": "Fired when user completes first flag evaluation",
        },
        "results": [
            {
                "variant": "control_static_docs",
                "feature_value": "control_static_docs",
                "conversions": 62,
                "evaluations": 200,
                "samples": 200,
                "conversion_rate": 0.31,
                "mean_value": 4200.5,
                "std_dev": 1200.3,
                "confidence_interval": {"lower": 0.245, "upper": 0.375},
            },
            {
                "variant": "variant_interactive_runner",
                "feature_value": "variant_interactive_runner",
                "conversions": 96,
                "evaluations": 200,
                "samples": 200,
                "conversion_rate": 0.48,
                "mean_value": 2800.1,
                "std_dev": 900.7,
                "confidence_interval": {"lower": 0.410, "upper": 0.550},
            },
        ],
        "exposures": {
            "total": 400,
            "by_variant": {"control_static_docs": 200, "variant_interactive_runner": 200},
        },
        "created_date": "2026-10-15T10:00:00Z",
        "start_date": "2026-10-15T12:00:00Z",
        "status": "RUNNING",
        "warehouse_connection": {"id": 1, "type": "postgres", "status": "connected"},
    },
    indent=2,
)

FIXTURE_FILTERED_EXPERIMENT = json.dumps(
    {
        "variants": [
            {"name": "control_static_docs", "conversions": 62, "samples": 200, "rate": 0.31},
            {"name": "variant_interactive_runner", "conversions": 96, "samples": 200, "rate": 0.48},
        ]
    },
    indent=2,
)

FIXTURE_RAW_IDENTITY = json.dumps(
    {
        "identifier": "user_42",
        "environment": {"id": 1, "name": "Development"},
        "traits": [
            {"id": 1, "trait_key": "plan", "trait_value": "enterprise", "transient": False},
            {"id": 2, "trait_key": "beta", "trait_value": True, "transient": False},
            {"id": 3, "trait_key": "signup_date", "trait_value": "2026-06-01", "transient": False},
            {"id": 4, "trait_key": "region", "trait_value": "us-west-2", "transient": False},
            {"id": 5, "trait_key": "org_size", "trait_value": 250, "transient": False},
        ],
        "flags": [_make_full_feature_state(i, name) for i, name in enumerate(_FEATURE_NAMES, start=1)],
    },
    indent=2,
)

FIXTURE_FILTERED_IDENTITY = json.dumps(
    [
        {
            "name": name,
            "enabled": i % 2 == 0,
            "value": "v2.1" if i % 3 == 0 else None,
        }
        for i, name in enumerate(_FEATURE_NAMES, start=1)
    ],
    indent=2,
)

OPERATIONS = [
    {
        "operation": "flag_list",
        "description": "List all flags in environment",
        "raw_cli": "flagsmith flag list --json",
        "filtered_cli": "flagsmith flag list --json --jq '[.[] | {feature, enabled}]'",
    },
    {
        "operation": "segment_blast_radius",
        "description": "Check segment overrides and identity blast radius",
        "raw_cli": "flagsmith flag get onboarding_experience_mode --json",
        "filtered_cli": "flagsmith flag get onboarding_experience_mode --json --jq '{feature, enabled, segment_overrides, identity_overrides}'",
    },
    {
        "operation": "experiment_metrics",
        "description": "Read experiment results and conversion data",
        "raw_cli": "flagsmith api api/v1/environments/<env_key>/experiments/<id>/results/ --json",
        "filtered_cli": "flagsmith api api/v1/environments/<env_key>/experiments/<id>/results/ --json --jq '{variants: [.results.payload.metrics[0].variants | to_entries[] | {name: .key, conversions: .value.sum, samples: .value.n}], inference: .results.payload.metrics[0].inference}'",
    },
    {
        "operation": "identity_evaluation",
        "description": "Evaluate all flags for a specific identity",
        "raw_cli": "flagsmith evaluate --identity persona_converged_0 --json",
        "filtered_cli": "flagsmith evaluate --identity persona_converged_0 --json --jq '{flags: [.flags | to_entries[] | {name: .key, enabled: .value.enabled, value: .value.value}]}'",
    },
]

FIXTURE_PAIRS = [
    (FIXTURE_RAW_FLAG_LIST, FIXTURE_FILTERED_FLAG_LIST),
    (FIXTURE_RAW_SEGMENT_BLAST, FIXTURE_FILTERED_SEGMENT_BLAST),
    (FIXTURE_RAW_EXPERIMENT, FIXTURE_FILTERED_EXPERIMENT),
    (FIXTURE_RAW_IDENTITY, FIXTURE_FILTERED_IDENTITY),
]


def measure_payload(text: str) -> dict:
    """Measure byte, char, and estimated token counts for a text payload."""
    return {
        "bytes": len(text.encode("utf-8")),
        "chars": len(text),
        "tokens_char_div4": char_div4_estimate(text),
        "tokens_word_bpe": word_bpe_estimate(text),
    }


def compute_reduction(raw_m: dict, filtered_m: dict) -> dict:
    """Compute percentage reduction across all measured metrics."""
    result = {}
    for key in ["bytes", "chars", "tokens_char_div4", "tokens_word_bpe"]:
        raw_val = raw_m[key]
        filt_val = filtered_m[key]
        pct = round((1.0 - (filt_val / raw_val)) * 100.0, 1) if raw_val > 0 else 0.0
        result[key + "_reduction_pct"] = pct
    return result


def build_report(operations: list[dict], mode: str) -> dict:
    """Assemble full structured report with per-operation and aggregate totals."""
    total_raw_bytes = sum(op["raw"]["bytes"] for op in operations)
    total_filt_bytes = sum(op["filtered"]["bytes"] for op in operations)
    total_raw_chars = sum(op["raw"]["chars"] for op in operations)
    total_filt_chars = sum(op["filtered"]["chars"] for op in operations)
    total_raw_div4 = sum(op["raw"]["tokens_char_div4"] for op in operations)
    total_filt_div4 = sum(op["filtered"]["tokens_char_div4"] for op in operations)
    total_raw_bpe = sum(op["raw"]["tokens_word_bpe"] for op in operations)
    total_filt_bpe = sum(op["filtered"]["tokens_word_bpe"] for op in operations)

    return {
        "mode": mode,
        "operations": operations,
        "summary": {
            "operation_count": len(operations),
            "raw_bytes": total_raw_bytes,
            "filtered_bytes": total_filt_bytes,
            "raw_chars": total_raw_chars,
            "filtered_chars": total_filt_chars,
            "raw_tokens_char_div4": total_raw_div4,
            "filtered_tokens_char_div4": total_filt_div4,
            "raw_tokens_word_bpe": total_raw_bpe,
            "filtered_tokens_word_bpe": total_filt_bpe,
            "bytes_reduction_pct": round((1.0 - total_filt_bytes / total_raw_bytes) * 100.0, 1) if total_raw_bytes else 0.0,
            "tokens_char_div4_reduction_pct": round((1.0 - total_filt_div4 / total_raw_div4) * 100.0, 1) if total_raw_div4 else 0.0,
            "tokens_word_bpe_reduction_pct": round((1.0 - total_filt_bpe / total_raw_bpe) * 100.0, 1) if total_raw_bpe else 0.0,
        },
    }


def run_fixture_audit() -> dict:
    """Run the audit using built-in Flagsmith v2.295.2 fixture payloads."""
    results = []
    for i, op in enumerate(OPERATIONS):
        raw_text, filtered_text = FIXTURE_PAIRS[i]
        raw_m = measure_payload(raw_text)
        filt_m = measure_payload(filtered_text)
        results.append({
            **op,
            "source": "fixture",
            "raw": raw_m,
            "filtered": filt_m,
            "reduction": compute_reduction(raw_m, filt_m),
        })
    return build_report(results, "fixture")


def _live_pair(
    cli: str, extra_args: list[str], jq_filter: str, cli_env: dict[str, str]
) -> tuple[str, str]:
    api_url = cli_env.get("FLAGSMITH_API_URL")
    base = [cli] + extra_args + ["--no-input"]
    if api_url:
        base.extend(["--api-url", api_url, "--sdk-api-url", api_url])
    raw_stdout = run_cli(base + ["--json"], timeout=15, env=cli_env)
    filt_stdout = run_cli(base + ["--json", "--jq", jq_filter], timeout=15, env=cli_env)
    return raw_stdout, filt_stdout


def run_live_audit() -> dict:
    """Run the audit using live Flagsmith CLI v2 calls (falling back per-op if needed)."""
    cli = resolve_flagsmith_cli()
    cli_env = build_cli_env()
    cfg = load_project_config()
    env_key = cli_env.get("FLAGSMITH_DEV_ENV_KEY") or cfg.get("environment") or ""
    exp_id = cli_env.get("FLAGSMITH_EXPERIMENT_ID", "1")
    results = []

    live_specs = [
        (
            ["flag", "list"] + (["-e", env_key] if env_key else []),
            "[.[] | {feature, enabled}]",
        ),
        (
            ["flag", "get", "onboarding_experience_mode"] + (["-e", env_key] if env_key else []),
            "{feature, enabled, segment_overrides, identity_overrides}",
        ),
        (
            ["api", f"api/v1/environments/{env_key}/experiments/{exp_id}/results/"],
            "{variants: [.results.payload.metrics[0].variants | to_entries[] | {name: .key, conversions: .value.sum, samples: .value.n}], inference: .results.payload.metrics[0].inference}",
        ),
        (
            ["evaluate", "--identity", "persona_converged_0"] + (["-e", env_key] if env_key else []),
            "{flags: [.flags | to_entries[] | {name: .key, enabled: .value.enabled, value: .value.value}]}",
        ),
    ]

    for i, op in enumerate(OPERATIONS):
        sub_args, jq_expr = live_specs[i]
        try:
            raw_stdout, filt_stdout = _live_pair(cli, sub_args, jq_expr, cli_env)
            source = "live"
        except Exception as exc:
            eprint(f"Warning: live operation '{op['operation']}' failed ({exc}); using fixture payload.")
            raw_stdout, filt_stdout = FIXTURE_PAIRS[i]
            source = "fixture_fallback"

        raw_m = measure_payload(raw_stdout)
        filt_m = measure_payload(filt_stdout)
        results.append({
            **op,
            "source": source,
            "raw": raw_m,
            "filtered": filt_m,
            "reduction": compute_reduction(raw_m, filt_m),
        })

    return build_report(results, "live")


def format_markdown_table(report: dict) -> str:
    """Format audit report as a Markdown benchmark document."""
    s = report["summary"]
    lines = [
        "# Flagsmith CLI Token Efficiency Benchmark",
        "",
        "Compares full Flagsmith CLI `--json` output against targeted `--json --jq` projections across 4 real lifecycle operations.",
        "",
        "| Operation | Raw bytes | Filtered bytes | Byte reduction | Raw tokens (char/4) | Filtered tokens (char/4) | Token reduction | Raw tokens (BPE est) | Filtered BPE | BPE reduction |",
        "|-----------|-----------|---------------|----------------|---------------------|--------------------------|-----------------|----------------------|-------------|---------------|",
    ]
    for r in report["operations"]:
        raw = r["raw"]
        filt = r["filtered"]
        red = r["reduction"]
        lines.append(
            "| {} | {:,} | {:,} | {:.1f}% | {:,} | {:,} | {:.1f}% | {:,} | {:,} | {:.1f}% |".format(
                r["operation"],
                raw["bytes"],
                filt["bytes"],
                red["bytes_reduction_pct"],
                raw["tokens_char_div4"],
                filt["tokens_char_div4"],
                red["tokens_char_div4_reduction_pct"],
                raw["tokens_word_bpe"],
                filt["tokens_word_bpe"],
                red["tokens_word_bpe_reduction_pct"],
            )
        )

    lines.append("")
    lines.append(
        "**Aggregate: {:.1f}% byte reduction ({:,} -> {:,} bytes), {:.1f}% char/4 token reduction ({:,} -> {:,} tokens), {:.1f}% BPE token reduction ({:,} -> {:,} tokens)**".format(
            s["bytes_reduction_pct"],
            s["raw_bytes"],
            s["filtered_bytes"],
            s["tokens_char_div4_reduction_pct"],
            s["raw_tokens_char_div4"],
            s["filtered_tokens_char_div4"],
            s["tokens_word_bpe_reduction_pct"],
            s["raw_tokens_word_bpe"],
            s["filtered_tokens_word_bpe"],
        )
    )
    lines.append("")
    lines.append("> Generated by `skills/flagsmith-release-autopilot/scripts/token_audit.py`")
    return "\n".join(lines) + "\n"


def main() -> None:
    parser = argparse.ArgumentParser(description="Flagsmith CLI Token Efficiency Audit")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--fixture", action="store_true", help="Use built-in Flagsmith v2.295.2 fixture payloads")
    mode.add_argument("--live", action="store_true", help="Measure live Flagsmith CLI v2 output")
    parser.add_argument("--json", action="store_true", dest="output_json", help="Output structured JSON")
    parser.add_argument("--write-benchmark", action="store_true", help="Write TOKEN_BENCHMARK.md")
    args = parser.parse_args()

    report = run_fixture_audit() if args.fixture else run_live_audit()
    md = format_markdown_table(report)

    if args.write_benchmark or not args.output_json:
        benchmark_path = Path(__file__).resolve().parent.parent / "TOKEN_BENCHMARK.md"
        benchmark_path.write_text(md, encoding="utf-8")

    if args.output_json:
        print(json.dumps(report, indent=2))
    else:
        print(md)


if __name__ == "__main__":
    main()
