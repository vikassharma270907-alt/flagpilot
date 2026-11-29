"""Common utilities for Flagsmith Release Autopilot skill scripts.

Resolves the Flagsmith CLI binary safely, validates inputs against strict
allowlists, runs subprocesses exclusively with list arguments (shell=False,
explicit timeout), and parses JSON safely.
"""

import json
import math
import os
import platform
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any, Optional

_SAFE_URL_RE = re.compile(r"^https?://[A-Za-z0-9.\-:]+(?:/[A-Za-z0-9._\-/]*)?$")
_SAFE_TOKEN_RE = re.compile(r"^[A-Za-z0-9._\-/:=@+,*?{}\[\]\"' |]+$")


def _sanitize_url(raw_url: Optional[str]) -> Optional[str]:
    """Allowlist-validate an HTTP/HTTPS Flagsmith API URL."""
    if not raw_url:
        return None
    cleaned = raw_url.strip().rstrip("/")
    if not _SAFE_URL_RE.fullmatch(cleaned):
        raise ValueError("Invalid Flagsmith API URL format.")
    return cleaned


def _validate_args(args: list[str]) -> list[str]:
    """Validate subprocess argument list (non-empty, string-typed, no NUL bytes)."""
    if not isinstance(args, list) or not args:
        raise ValueError("Command args must be a non-empty list.")
    validated: list[str] = []
    for item in args:
        s = str(item)
        if "\x00" in s:
            raise ValueError("NUL byte not permitted in command arguments.")
        validated.append(s)
    exe_name = Path(validated[0]).name.lower()
    if exe_name not in {"flagsmith", "flagsmith.exe", "git", "git.exe"}:
        raise ValueError(f"Executable '{exe_name}' is outside the allowed CLI set.")
    return validated


def resolve_flagsmith_cli() -> str:
    """Resolve the flagsmith CLI binary path safely.

    Resolution order:
    1. FLAGSMITH_CLI_PATH environment variable (must be an existing flagsmith binary)
    2. shutil.which("flagsmith")
    3. ~/.local/bin/flagsmith(.exe on Windows)
    """
    env_path = os.environ.get("FLAGSMITH_CLI_PATH")
    if env_path:
        candidate = Path(env_path)
        if candidate.is_file() and candidate.name.lower() in {"flagsmith", "flagsmith.exe"}:
            return str(candidate.resolve())

    which_result = shutil.which("flagsmith")
    if which_result:
        return os.path.abspath(which_result)

    home = Path.home()
    binary_name = "flagsmith.exe" if platform.system() == "Windows" else "flagsmith"
    fallback = home / ".local" / "bin" / binary_name
    if fallback.is_file():
        return str(fallback.resolve())

    raise FileNotFoundError(
        "Flagsmith CLI not found. Set FLAGSMITH_CLI_PATH or install flagsmith CLI v2. "
        "Checked $FLAGSMITH_CLI_PATH, PATH, and " + str(fallback)
    )


def run_cli(args: list[str], timeout: int = 15, cwd: Optional[str] = None) -> str:
    """Run an allowlisted CLI binary safely with list arguments (shell=False)."""
    safe_args = _validate_args(args)
    result = subprocess.run(
        safe_args,
        capture_output=True,
        text=True,
        timeout=timeout,
        cwd=cwd,
        shell=False,
    )
    result.check_returncode()
    return result.stdout


def run_cli_safe(
    args: list[str], timeout: int = 15, cwd: Optional[str] = None
) -> tuple[int, str, str]:
    """Run an allowlisted CLI binary safely, returning (returncode, stdout, stderr)."""
    try:
        safe_args = _validate_args(args)
        result = subprocess.run(
            safe_args,
            capture_output=True,
            text=True,
            timeout=timeout,
            cwd=cwd,
            shell=False,
        )
        return result.returncode, result.stdout, result.stderr
    except subprocess.TimeoutExpired:
        return 124, "", f"Command timed out after {timeout} seconds"
    except (FileNotFoundError, ValueError) as exc:
        return 127, "", str(exc)


def parse_json_safe(text: str) -> Any:
    """Parse JSON text safely, returning None on failure."""
    try:
        return json.loads(text)
    except (json.JSONDecodeError, TypeError, ValueError):
        return None


def flagsmith_cli_json(
    subcommand: list[str],
    jq_filter: Optional[str] = None,
    env_key: Optional[str] = None,
    timeout: int = 15,
    cwd: Optional[str] = None,
) -> Any:
    """Run a flagsmith CLI v2 subcommand with --json (and optional --jq) safely."""
    cli = resolve_flagsmith_cli()
    args = [cli] + subcommand + ["--json", "--no-input"]
    if jq_filter:
        args.extend(["--jq", jq_filter])
    if env_key:
        args.extend(["-e", env_key])
    api_url = _sanitize_url(os.environ.get("FLAGSMITH_API_URL") or os.environ.get("FLAGSMITH_URL"))
    if api_url:
        args.extend(["--api-url", api_url])
    stdout = run_cli(args, timeout=timeout, cwd=cwd)
    return json.loads(stdout)


def char_div4_estimate(text: str) -> int:
    """Estimate token count using len(text) / 4 heuristic."""
    if not text:
        return 0
    return max(1, math.ceil(len(text) / 4))


def word_bpe_estimate(text: str) -> int:
    """Estimate BPE token count using word/punctuation segmentation."""
    if not text:
        return 0
    pieces = re.findall(r"[A-Za-z0-9_]+|[^\sA-Za-z0-9_]{1,2}", text)
    return max(1, len(pieces))


def eprint(msg: str) -> None:
    """Print diagnostic text to stderr."""
    print(msg, file=sys.stderr)
