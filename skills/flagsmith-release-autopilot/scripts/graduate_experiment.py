#!/usr/bin/env python3
"""Safe Experiment Graduation for Flagsmith Release Autopilot.

Checks Bayesian win probability (>= 0.95), 95% credible interval (ci_low > 0),
and minimum warehouse exposure sufficiency (>= 50 exposures) before graduating
an experiment. Exits with code 2 when noisy/refreshing/inconclusive.
Requires explicit --approve before executing any Flagsmith mutation.

Usage:
    python graduate_experiment.py --fixture noisy [--json]
    python graduate_experiment.py --fixture converged [--json]
    python graduate_experiment.py --live [--approve] [--json]
"""

import sys

sys.dont_write_bytecode = True

import argparse
import json
import math
import os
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

MIN_EXPOSURES = 50


# ---------------------------------------------------------------------------
# Bayesian Beta-Binomial math
# ---------------------------------------------------------------------------

def beta_mean(alpha: float, beta_param: float) -> float:
    return alpha / (alpha + beta_param)


def beta_variance(alpha: float, beta_param: float) -> float:
    ab = alpha + beta_param
    return (alpha * beta_param) / (ab * ab * (ab + 1.0))


def _norm_cdf(x: float) -> float:
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def bayesian_win_probability(conv_a: int, n_a: int, conv_b: int, n_b: int) -> float:
    """Compute P(variant > control) under Beta(conv+1, n-conv+1) posteriors."""
    alpha_a, beta_a = conv_a + 1.0, max(0, n_a - conv_a) + 1.0
    alpha_b, beta_b = conv_b + 1.0, max(0, n_b - conv_b) + 1.0

    diff_mean = beta_mean(alpha_b, beta_b) - beta_mean(alpha_a, beta_a)
    diff_std = math.sqrt(beta_variance(alpha_a, beta_a) + beta_variance(alpha_b, beta_b))
    if diff_std == 0.0:
        return 1.0 if diff_mean > 0.0 else 0.0
    return _norm_cdf(diff_mean / diff_std)


def lift_credible_interval(conv_a: int, n_a: int, conv_b: int, n_b: int) -> tuple[float, float]:
    """95% credible interval for absolute conversion lift (rate_b - rate_a)."""
    alpha_a, beta_a = conv_a + 1.0, max(0, n_a - conv_a) + 1.0
    alpha_b, beta_b = conv_b + 1.0, max(0, n_b - conv_b) + 1.0

    diff_mean = beta_mean(alpha_b, beta_b) - beta_mean(alpha_a, beta_a)
    diff_std = math.sqrt(beta_variance(alpha_a, beta_a) + beta_variance(alpha_b, beta_b))
    return (diff_mean - 1.96 * diff_std, diff_mean + 1.96 * diff_std)


# ---------------------------------------------------------------------------
# Fixture & live loaders
# ---------------------------------------------------------------------------

FIXTURE_NOISY = {
    "control": {"name": "control_static_docs", "conversions": 6, "samples": 20},
    "variant": {"name": "variant_interactive_runner", "conversions": 9, "samples": 20},
    "experiment_name": "Quickstart Sandbox vs Static Docs",
    "feature_name": "onboarding_experience_mode",
    "variant_keys": ["variant_interactive_runner"],
}

FIXTURE_CONVERGED = {
    "control": {"name": "control_static_docs", "conversions": 62, "samples": 200},
    "variant": {"name": "variant_interactive_runner", "conversions": 96, "samples": 200},
    "experiment_name": "Quickstart Sandbox vs Static Docs",
    "feature_name": "onboarding_experience_mode",
    "variant_keys": ["variant_interactive_runner"],
}


def get_fixture_data(fixture_type: str) -> dict:
    if fixture_type == "noisy":
        return FIXTURE_NOISY
    if fixture_type == "converged":
        return FIXTURE_CONVERGED
    raise ValueError(f"Unknown fixture type: {fixture_type}")


def _sum_exposure_points(points: list) -> dict[str, int]:
    totals: dict[str, int] = {}
    for pt in points or []:
        if not isinstance(pt, dict):
            continue
        new_ids = pt.get("new_identities")
        if not isinstance(new_ids, dict):
            continue
        for k, v in new_ids.items():
            totals[k] = totals.get(k, 0) + int(v or 0)
    return totals


def parse_live_results_payload(
    results_data: Optional[dict],
    meta_data: Optional[dict] = None,
    exposures_data: Optional[dict] = None,
    experiment_id: str = "1",
) -> dict:
    """Normalize Flagsmith v2.295.2 (and legacy) experiment payloads safely."""
    meta = meta_data if isinstance(meta_data, dict) else {}
    res = results_data if isinstance(results_data, dict) else {}
    exp = exposures_data if isinstance(exposures_data, dict) else {}

    experiment_name = str(meta.get("name") or res.get("name") or f"Experiment {experiment_id}")
    feature_name = str(meta.get("feature") or res.get("feature") or "onboarding_experience_mode")
    variant_keys = [str(v) for v in (meta.get("variants") or []) if v]
    control_default = str(meta.get("initial_value") or "control_static_docs")
    default_variant = variant_keys[0] if variant_keys else "variant_interactive_runner"

    as_of = res.get("as_of")
    refresh_requested_at = res.get("refresh_requested_at") or exp.get("refresh_requested_at")
    last_error_at = res.get("last_error_at")

    # 1. Flagsmith v2.295.2 warehouse payload: results.payload.metrics[0].variants
    metrics = res.get("metrics") or []
    if isinstance(metrics, list) and metrics and isinstance(metrics[0], dict):
        variants_map = metrics[0].get("variants")
        if isinstance(variants_map, dict) and len(variants_map) >= 2:
            keys = list(variants_map.keys())
            if "control" in variants_map:
                ctrl_key = "control"
            elif control_default in variants_map:
                ctrl_key = control_default
            else:
                ctrl_key = next((k for k in keys if k not in variant_keys), keys[0])

            var_key = next((k for k in variant_keys if k in variants_map and k != ctrl_key), None)
            if not var_key:
                var_key = next((k for k in keys if k != ctrl_key), keys[1])

            ctrl_stats = variants_map.get(ctrl_key) or {}
            var_stats = variants_map.get(var_key) or {}
            ctrl_n = int(ctrl_stats.get("n") or 0)
            ctrl_conv = int(round(float(ctrl_stats.get("sum") or 0)))
            var_n = int(var_stats.get("n") or 0)
            var_conv = int(round(float(var_stats.get("sum") or 0)))

            ctrl_display = control_default if ctrl_key == "control" else ctrl_key
            total_exposures = ctrl_n + var_n
            warehouse_status = "insufficient_exposures" if total_exposures < MIN_EXPOSURES else "ready"
            return {
                "control": {"name": ctrl_display, "key": ctrl_key, "conversions": ctrl_conv, "samples": ctrl_n},
                "variant": {"name": var_key, "key": var_key, "conversions": var_conv, "samples": var_n},
                "experiment_name": experiment_name,
                "feature_name": feature_name,
                "variant_keys": variant_keys or [var_key],
                "warehouse_status": warehouse_status,
                "warehouse_details": {
                    "as_of": as_of,
                    "refresh_requested_at": refresh_requested_at,
                    "last_error_at": last_error_at,
                    "total_exposures": total_exposures,
                    "min_exposures_required": MIN_EXPOSURES,
                },
            }

    # 2. Legacy list format: results: [{variant, conversions, evaluations/samples}]
    legacy = res.get("legacy_results") or (res.get("results") if isinstance(res.get("results"), list) else [])
    if isinstance(legacy, list) and len(legacy) >= 2:
        ctrl_raw = next((r for r in legacy if "control" in str(r.get("variant") or r.get("value") or "")), legacy[0])
        var_raw = next((r for r in legacy if r is not ctrl_raw), legacy[1])
        ctrl_n = int(ctrl_raw.get("samples") or ctrl_raw.get("evaluations") or ctrl_raw.get("exposures") or 0)
        ctrl_conv = int(ctrl_raw.get("conversions") or 0)
        var_n = int(var_raw.get("samples") or var_raw.get("evaluations") or var_raw.get("exposures") or 0)
        var_conv = int(var_raw.get("conversions") or 0)
        total_exposures = ctrl_n + var_n
        warehouse_status = "insufficient_exposures" if total_exposures < MIN_EXPOSURES else "ready"
        return {
            "control": {"name": str(ctrl_raw.get("variant") or ctrl_raw.get("value") or control_default), "conversions": ctrl_conv, "samples": ctrl_n},
            "variant": {"name": str(var_raw.get("variant") or var_raw.get("value") or default_variant), "conversions": var_conv, "samples": var_n},
            "experiment_name": experiment_name,
            "feature_name": feature_name,
            "variant_keys": variant_keys or [str(var_raw.get("variant") or default_variant)],
            "warehouse_status": warehouse_status,
            "warehouse_details": {
                "as_of": as_of,
                "refresh_requested_at": refresh_requested_at,
                "last_error_at": last_error_at,
                "total_exposures": total_exposures,
                "min_exposures_required": MIN_EXPOSURES,
            },
        }

    # 3. Warehouse still refreshing or zero metric rows yet — inspect exposure counts
    exp_points = res.get("exposures_points") or exp.get("points") or []
    exp_totals = _sum_exposure_points(exp_points)
    ctrl_exp = exp_totals.get("control", exp_totals.get(control_default, 0))
    var_exp = exp_totals.get(default_variant, 0)
    total_exposures = sum(exp_totals.values()) if exp_totals else (ctrl_exp + var_exp)

    if last_error_at:
        warehouse_status = "warehouse_error"
    elif total_exposures < MIN_EXPOSURES and not refresh_requested_at:
        warehouse_status = "insufficient_exposures"
    else:
        warehouse_status = "refreshing"

    return {
        "control": {"name": control_default, "key": "control", "conversions": 0, "samples": ctrl_exp},
        "variant": {"name": default_variant, "key": default_variant, "conversions": 0, "samples": var_exp},
        "experiment_name": experiment_name,
        "feature_name": feature_name,
        "variant_keys": variant_keys or [default_variant],
        "warehouse_status": warehouse_status,
        "warehouse_details": {
            "as_of": as_of,
            "refresh_requested_at": refresh_requested_at,
            "last_error_at": last_error_at,
            "total_exposures": total_exposures,
            "min_exposures_required": MIN_EXPOSURES,
        },
    }


def get_live_data(experiment_id: str, env_key: str) -> dict:
    """Fetch experiment metadata and metrics from Flagsmith CLI v2 using --json --jq."""
    if not env_key:
        eprint("FLAGSMITH_DEV_ENV_KEY or --env-key is required in --live mode.")
        sys.exit(1)

    meta_jq = (
        "{name: .name, status: .status, "
        "feature: (.feature.name? // .feature), "
        "initial_value: .feature.initial_value?, "
        "variants: [.feature.multivariate_options[]? | (.key // .string_value // .unicode_value)]}"
    )
    meta_data = flagsmith_cli_json(
        ["api", f"api/v1/environments/{env_key}/experiments/{experiment_id}/"],
        jq_filter=meta_jq,
        timeout=15,
    )

    results_jq = (
        "{as_of: .results.as_of?, "
        "refresh_requested_at: .results.refresh_requested_at?, "
        "last_error_at: .results.last_error_at?, "
        "metrics: [.results.payload.metrics[]? | {variants: .variants, inference: .inference}], "
        "exposures_points: [.results.payload.exposures_timeseries.points[]?], "
        "legacy_results: [.results[]? | select(.variant? or .value?)]}"
    )
    results_data = flagsmith_cli_json(
        ["api", f"api/v1/environments/{env_key}/experiments/{experiment_id}/results/"],
        jq_filter=results_jq,
        timeout=15,
    )

    exposures_data = None
    has_metrics = bool(isinstance(results_data, dict) and (results_data.get("metrics") or results_data.get("legacy_results")))
    if not has_metrics:
        try:
            exposures_jq = (
                "{as_of: .exposures.as_of?, "
                "refresh_requested_at: .exposures.refresh_requested_at?, "
                "points: [.exposures.payload.timeseries.points[]?]}"
            )
            exposures_data = flagsmith_cli_json(
                ["api", f"api/v1/environments/{env_key}/experiments/{experiment_id}/exposures/"],
                jq_filter=exposures_jq,
                timeout=15,
            )
        except Exception:
            exposures_data = None

    return parse_live_results_payload(
        results_data,
        meta_data=meta_data,
        exposures_data=exposures_data,
        experiment_id=experiment_id,
    )


def build_graduation_commands(
    feature_name: str,
    winner: str,
    loser: str,
    env_key: str,
    variant_keys: Optional[list[str]] = None,
) -> dict:
    """Build valid Flagsmith CLI v2 rollout and rollback commands without invalid control weights."""
    env_arg = env_key or "<ENV_KEY>"
    keys = set(variant_keys or [])
    if variant_keys is None and loser in {"control", "control_static_docs"}:
        keys.add(winner)

    winner_is_mv = winner in keys
    loser_is_mv = loser in keys

    if winner_is_mv and not loser_is_mv:
        # Environment default (control) has no --weight key; allocate 100% to winner and set --value.
        rollout_sub = [
            "flag", "update", feature_name,
            "--enable", "--weight", f"{winner}=100", "--value", winner,
            "-e", env_arg, "--no-input", "--yes",
        ]
        rollback_sub = [
            "flag", "update", feature_name,
            "--enable", "--weight", f"{winner}=0", "--value", loser,
            "-e", env_arg, "--no-input", "--yes",
        ]
    elif winner_is_mv and loser_is_mv:
        rollout_sub = [
            "flag", "update", feature_name,
            "--enable", "--weight", f"{winner}=100,{loser}=0", "--value", winner,
            "-e", env_arg, "--no-input", "--yes",
        ]
        rollback_sub = [
            "flag", "update", feature_name,
            "--enable", "--weight", f"{loser}=50,{winner}=50", "--value", loser,
            "-e", env_arg, "--no-input", "--yes",
        ]
    else:
        rollout_sub = [
            "flag", "update", feature_name,
            "--enable", "--value", winner,
            "-e", env_arg, "--no-input", "--yes",
        ]
        rollback_sub = [
            "flag", "update", feature_name,
            "--enable", "--value", loser,
            "-e", env_arg, "--no-input", "--yes",
        ]

    return {
        "rollout_args": rollout_sub,
        "rollback_args": rollback_sub,
        "rollout_command": "flagsmith " + " ".join(rollout_sub),
        "rollback_command": "flagsmith " + " ".join(rollback_sub),
    }


def find_code_references(feature_name: str, search_dir: str = ".") -> list[dict]:
    """Find repository references to a feature flag via git grep."""
    refs = []
    try:
        git_bin = resolve_git_cli()
    except FileNotFoundError:
        return refs
    pathspecs = [search_dir, ":(exclude).agents"] if search_dir == "." else [search_dir]
    rc, stdout, _ = run_cli_safe([git_bin, "grep", "-n", feature_name, "--", *pathspecs], timeout=15)
    if rc == 0 and stdout.strip():
        for line in stdout.strip().splitlines()[:30]:
            parts = line.split(":", 2)
            if len(parts) >= 3:
                refs.append({
                    "file": parts[0],
                    "line": int(parts[1]) if parts[1].isdigit() else 0,
                    "text": parts[2].strip(),
                })
    return refs


def find_related_branches(feature_name: str) -> list[str]:
    """List local git branches mentioning the feature flag."""
    try:
        git_bin = resolve_git_cli()
    except FileNotFoundError:
        return []
    rc, stdout, _ = run_cli_safe([git_bin, "branch", "--list", f"*{feature_name}*"], timeout=15)
    if rc != 0 or not stdout.strip():
        return []
    return [line.strip().lstrip("* ") for line in stdout.strip().splitlines() if line.strip()]


def analyze_experiment(data: dict, env_key: str = "<ENV_KEY>") -> dict:
    """Evaluate Bayesian safety gate and prepare graduation metadata."""
    ctrl = data["control"]
    var = data["variant"]
    total_samples = int(ctrl["samples"]) + int(var["samples"])
    warehouse_status = data.get("warehouse_status") or (
        "insufficient_exposures" if total_samples < MIN_EXPOSURES else "ready"
    )
    warehouse_details = data.get("warehouse_details") or {
        "total_exposures": total_samples,
        "min_exposures_required": MIN_EXPOSURES,
    }

    win_prob = bayesian_win_probability(
        ctrl["conversions"], ctrl["samples"], var["conversions"], var["samples"]
    )
    ci_low, ci_high = lift_credible_interval(
        ctrl["conversions"], ctrl["samples"], var["conversions"], var["samples"]
    )

    ctrl_rate = ctrl["conversions"] / max(ctrl["samples"], 1)
    var_rate = var["conversions"] / max(var["samples"], 1)
    lift_pct = ((var_rate - ctrl_rate) / max(ctrl_rate, 0.001)) * 100.0

    exposure_gate_ok = (warehouse_status == "ready") and (total_samples >= MIN_EXPOSURES)
    converged = exposure_gate_ok and (win_prob >= 0.95) and (ci_low > 0.0)
    blocked = not converged

    feature_name = data["feature_name"]
    winner = var["name"]
    loser = ctrl["name"]
    cmds = build_graduation_commands(
        feature_name,
        winner,
        loser,
        env_key=env_key or "<ENV_KEY>",
        variant_keys=data.get("variant_keys"),
    )

    if warehouse_status == "refreshing":
        reason = (
            f"Safety gate blocked: Flagsmith warehouse is still refreshing results "
            f"(exposures={total_samples}, as_of={warehouse_details.get('as_of')}, "
            f"refresh_requested_at={warehouse_details.get('refresh_requested_at')})."
        )
    elif warehouse_status == "warehouse_error":
        reason = (
            f"Safety gate blocked: Flagsmith warehouse reported an error at "
            f"{warehouse_details.get('last_error_at')}."
        )
    elif total_samples < MIN_EXPOSURES:
        reason = (
            f"Safety gate blocked: Warehouse has {total_samples} exposures "
            f"(< {MIN_EXPOSURES} minimum required); win probability {win_prob:.2%}, "
            f"95% CI [{ci_low:.4f}, {ci_high:.4f}]"
        )
    elif converged:
        reason = f"Win probability {win_prob:.2%} >= 95% and 95% CI lower bound {ci_low:.4f} > 0"
    else:
        reason = f"Safety gate blocked: win probability {win_prob:.2%}, 95% CI [{ci_low:.4f}, {ci_high:.4f}]"

    return {
        "experiment_name": data["experiment_name"],
        "feature_name": feature_name,
        "control": {**ctrl, "rate": round(ctrl_rate, 4)},
        "variant": {**var, "rate": round(var_rate, 4)},
        "bayesian_win_probability": round(win_prob, 4),
        "lift_pct": round(lift_pct, 2),
        "credible_interval": {"ci_low": round(ci_low, 4), "ci_high": round(ci_high, 4)},
        "warehouse_status": warehouse_status,
        "warehouse_details": warehouse_details,
        "converged": converged,
        "blocked": blocked,
        "safety_gate": "PASS" if converged else "BLOCKED",
        "rollout_command": cmds["rollout_command"],
        "rollback_command": cmds["rollback_command"],
        "_rollout_args": cmds["rollout_args"],
        "reason": reason,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Safe Experiment Graduation")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--fixture", choices=["noisy", "converged"], help="Use fixture dataset")
    mode.add_argument("--live", action="store_true", help="Read live Flagsmith experiment via CLI v2")
    parser.add_argument("--experiment-id", default=os.environ.get("FLAGSMITH_EXPERIMENT_ID", "1"))
    parser.add_argument("--env-key", default="")
    parser.add_argument("--approve", action="store_true", help="Execute Flagsmith rollout after review")
    parser.add_argument("--json", action="store_true", dest="output_json", help="Output JSON")
    args = parser.parse_args()

    effective_env_key = args.env_key or ("" if args.fixture else os.environ.get("FLAGSMITH_DEV_ENV_KEY", ""))
    data = get_fixture_data(args.fixture) if args.fixture else get_live_data(args.experiment_id, effective_env_key)
    result = analyze_experiment(data, env_key=effective_env_key or "<ENV_KEY>")
    rollout_args = result.pop("_rollout_args")

    code_refs = find_code_references(data["feature_name"])
    branches = find_related_branches(data["feature_name"])
    result["code_references"] = code_refs
    result["related_branches"] = branches
    result["executed"] = False

    if result["converged"]:
        winner = result["variant"]["name"]
        loser = result["control"]["name"]
        result["cleanup_plan"] = {
            "action": "graduate_winner",
            "winner": winner,
            "loser": loser,
            "steps": [
                f"1. Shift 100% traffic to {winner}: {result['rollout_command']}",
                f"2. Remove losing variant '{loser}' branches across {len(code_refs)} code references",
                f"3. Delete stale branches: {', '.join(branches) if branches else 'none matched'}",
                f"4. Open cleanup PR (`gh pr create`) and retire feature `{data['feature_name']}`",
            ],
        }
        if not args.approve:
            result["mutation_status"] = "DRY_RUN — pass --approve to execute rollout"
        elif args.fixture:
            result["mutation_status"] = "APPROVED_FIXTURE — simulated dry-run (no remote mutation in fixture mode)"
        else:
            cli = resolve_flagsmith_cli()
            cmd = [cli] + rollout_args
            api_url = resolve_api_url()
            if api_url:
                cmd.extend(["--api-url", api_url])
            run_cli(cmd, timeout=15)
            result["executed"] = True
            result["mutation_status"] = "EXECUTED — experiment winner graduated via Flagsmith CLI"
    else:
        result["cleanup_plan"] = None
        result["mutation_status"] = f"BLOCKED — {result['reason']}"

    if args.output_json:
        print(json.dumps(result, indent=2))
    else:
        print(f"Experiment: {result['experiment_name']} ({result['feature_name']})")
        print(f"Control: {result['control']['conversions']}/{result['control']['samples']} ({result['control']['rate']:.1%})")
        print(f"Variant: {result['variant']['conversions']}/{result['variant']['samples']} ({result['variant']['rate']:.1%})")
        print(f"Win probability: {result['bayesian_win_probability']:.2%} | 95% CI: [{result['credible_interval']['ci_low']:.4f}, {result['credible_interval']['ci_high']:.4f}]")
        print(f"Warehouse: {result['warehouse_status']} (exposures={result['warehouse_details'].get('total_exposures', 0)})")
        print(f"Safety gate: {result['safety_gate']} — {result['reason']}")
        print(f"Status: {result['mutation_status']}")

    sys.exit(2 if result["blocked"] else 0)


if __name__ == "__main__":
    main()
