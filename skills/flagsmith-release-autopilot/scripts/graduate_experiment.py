#!/usr/bin/env python3
"""Safe Experiment Graduation for Flagsmith Release Autopilot.

Checks Bayesian win probability (>= 0.95) and 95% credible interval (ci_low > 0)
before graduating an experiment. Exits with code 2 when noisy/inconclusive.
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

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import eprint, flagsmith_cli_json, resolve_flagsmith_cli, run_cli, run_cli_safe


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
    alpha_a, beta_a = conv_a + 1.0, (n_a - conv_a) + 1.0
    alpha_b, beta_b = conv_b + 1.0, (n_b - conv_b) + 1.0

    diff_mean = beta_mean(alpha_b, beta_b) - beta_mean(alpha_a, beta_a)
    diff_std = math.sqrt(beta_variance(alpha_a, beta_a) + beta_variance(alpha_b, beta_b))
    if diff_std == 0.0:
        return 1.0 if diff_mean > 0.0 else 0.0
    return _norm_cdf(diff_mean / diff_std)


def lift_credible_interval(conv_a: int, n_a: int, conv_b: int, n_b: int) -> tuple[float, float]:
    """95% credible interval for absolute conversion lift (rate_b - rate_a)."""
    alpha_a, beta_a = conv_a + 1.0, (n_a - conv_a) + 1.0
    alpha_b, beta_b = conv_b + 1.0, (n_b - conv_b) + 1.0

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
}

FIXTURE_CONVERGED = {
    "control": {"name": "control_static_docs", "conversions": 62, "samples": 200},
    "variant": {"name": "variant_interactive_runner", "conversions": 96, "samples": 200},
    "experiment_name": "Quickstart Sandbox vs Static Docs",
    "feature_name": "onboarding_experience_mode",
}


def get_fixture_data(fixture_type: str) -> dict:
    if fixture_type == "noisy":
        return FIXTURE_NOISY
    if fixture_type == "converged":
        return FIXTURE_CONVERGED
    raise ValueError(f"Unknown fixture type: {fixture_type}")


def get_live_data(experiment_id: str, env_key: str) -> dict:
    """Fetch experiment metrics from Flagsmith CLI v2 using --json --jq."""
    if not env_key:
        eprint("FLAGSMITH_DEV_ENV_KEY or --env-key is required in --live mode.")
        sys.exit(1)

    jq_expr = (
        "{name: .name, feature: (.feature.name // .feature), "
        "results: [.results[]? | {variant: (.variant // .value), "
        "conversions: (.conversions // 0), samples: (.evaluations // .exposures // .samples // 0)}]}"
    )
    data = flagsmith_cli_json(
        ["api", f"api/v1/environments/{env_key}/experiments/{experiment_id}/results/"],
        jq_filter=jq_expr,
        timeout=15,
    )

    results = data.get("results", [])
    if len(results) < 2:
        eprint("Experiment returned fewer than 2 variants; cannot evaluate graduation.")
        sys.exit(1)

    control, variant = results[0], results[1]
    return {
        "control": {
            "name": str(control.get("variant", "control")),
            "conversions": int(control.get("conversions", 0)),
            "samples": int(control.get("samples", 0)),
        },
        "variant": {
            "name": str(variant.get("variant", "variant")),
            "conversions": int(variant.get("conversions", 0)),
            "samples": int(variant.get("samples", 0)),
        },
        "experiment_name": str(data.get("name", f"Experiment {experiment_id}")),
        "feature_name": str(data.get("feature", "onboarding_experience_mode")),
    }


def find_code_references(feature_name: str, search_dir: str = ".") -> list[dict]:
    """Find repository references to a feature flag via git grep."""
    refs = []
    rc, stdout, _ = run_cli_safe(["git", "grep", "-n", feature_name, "--", search_dir], timeout=15)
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
    rc, stdout, _ = run_cli_safe(["git", "branch", "--list", f"*{feature_name}*"], timeout=15)
    if rc != 0 or not stdout.strip():
        return []
    return [line.strip().lstrip("* ") for line in stdout.strip().splitlines() if line.strip()]


def analyze_experiment(data: dict, env_key: str = "<ENV_KEY>") -> dict:
    """Evaluate Bayesian safety gate and prepare graduation metadata."""
    ctrl = data["control"]
    var = data["variant"]

    win_prob = bayesian_win_probability(
        ctrl["conversions"], ctrl["samples"], var["conversions"], var["samples"]
    )
    ci_low, ci_high = lift_credible_interval(
        ctrl["conversions"], ctrl["samples"], var["conversions"], var["samples"]
    )

    ctrl_rate = ctrl["conversions"] / max(ctrl["samples"], 1)
    var_rate = var["conversions"] / max(var["samples"], 1)
    lift_pct = ((var_rate - ctrl_rate) / max(ctrl_rate, 0.001)) * 100.0

    converged = (win_prob >= 0.95) and (ci_low > 0.0)
    blocked = not converged

    feature_name = data["feature_name"]
    winner = var["name"]
    loser = ctrl["name"]
    env_arg = env_key or "<ENV_KEY>"

    return {
        "experiment_name": data["experiment_name"],
        "feature_name": feature_name,
        "control": {**ctrl, "rate": round(ctrl_rate, 4)},
        "variant": {**var, "rate": round(var_rate, 4)},
        "bayesian_win_probability": round(win_prob, 4),
        "lift_pct": round(lift_pct, 2),
        "credible_interval": {"ci_low": round(ci_low, 4), "ci_high": round(ci_high, 4)},
        "converged": converged,
        "blocked": blocked,
        "safety_gate": "PASS" if converged else "BLOCKED",
        "rollout_command": (
            f"flagsmith flag update {feature_name} "
            f"--weight {winner}=100,{loser}=0 -e {env_arg} --no-input --yes"
        ),
        "rollback_command": (
            f"flagsmith flag update {feature_name} "
            f"--weight {loser}=50,{winner}=50 -e {env_arg} --no-input --yes"
        ),
        "reason": (
            f"Win probability {win_prob:.2%} >= 95% and 95% CI lower bound {ci_low:.4f} > 0"
            if converged
            else f"Safety gate blocked: win probability {win_prob:.2%}, 95% CI [{ci_low:.4f}, {ci_high:.4f}]"
        ),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Safe Experiment Graduation")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--fixture", choices=["noisy", "converged"], help="Use fixture dataset")
    mode.add_argument("--live", action="store_true", help="Read live Flagsmith experiment via CLI v2")
    parser.add_argument("--experiment-id", default=os.environ.get("FLAGSMITH_EXPERIMENT_ID", "1"))
    parser.add_argument("--env-key", default=os.environ.get("FLAGSMITH_DEV_ENV_KEY", ""))
    parser.add_argument("--approve", action="store_true", help="Execute Flagsmith rollout after review")
    parser.add_argument("--json", action="store_true", dest="output_json", help="Output JSON")
    args = parser.parse_args()

    data = get_fixture_data(args.fixture) if args.fixture else get_live_data(args.experiment_id, args.env_key)
    result = analyze_experiment(data, env_key=args.env_key or "<ENV_KEY>")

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
            cmd = [
                cli, "flag", "update", data["feature_name"],
                "--weight", f"{winner}=100,{loser}=0",
                "-e", args.env_key,
                "--no-input", "--yes",
            ]
            api_url = os.environ.get("FLAGSMITH_API_URL") or os.environ.get("FLAGSMITH_URL")
            if api_url:
                cmd.extend(["--api-url", api_url])
            run_cli(cmd, timeout=15)
            result["executed"] = True
            result["mutation_status"] = "EXECUTED — experiment winner graduated via Flagsmith CLI"
    else:
        result["cleanup_plan"] = None
        result["mutation_status"] = "BLOCKED — experiment has not met Bayesian safety threshold"

    if args.output_json:
        print(json.dumps(result, indent=2))
    else:
        print(f"Experiment: {result['experiment_name']} ({result['feature_name']})")
        print(f"Control: {result['control']['conversions']}/{result['control']['samples']} ({result['control']['rate']:.1%})")
        print(f"Variant: {result['variant']['conversions']}/{result['variant']['samples']} ({result['variant']['rate']:.1%})")
        print(f"Win probability: {result['bayesian_win_probability']:.2%} | 95% CI: [{result['credible_interval']['ci_low']:.4f}, {result['credible_interval']['ci_high']:.4f}]")
        print(f"Safety gate: {result['safety_gate']} — {result['reason']}")
        print(f"Status: {result['mutation_status']}")

    sys.exit(2 if result["blocked"] else 0)


if __name__ == "__main__":
    main()
