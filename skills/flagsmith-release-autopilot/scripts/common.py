"""Common utilities for Flagsmith Release Autopilot skill scripts.

Resolves the Flagsmith CLI and Git binaries safely, auto-loads Flagsmith keys
from the repository .env without overwriting existing environment variables,
propagates host-scoped Flagsmith CLI v2 auth env vars, runs subprocesses
exclusively with list arguments (shell=False, explicit timeout), and parses
JSON safely.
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
from urllib.parse import urlparse

_SAFE_URL_RE = re.compile(r"^https?://[A-Za-z0-9.\-:]+(?:/[A-Za-z0-9._\-/]*)?$")

_DOTENV_ALLOWLIST = frozenset({
    "FLAGSMITH_URL",
    "FLAGSMITH_API_URL",
    "FLAGSMITH_SDK_API_URL",
    "FLAGSMITH_ADMIN_TOKEN",
    "FLAGSMITH_API_KEY",
    "FLAGSMITH_TOKEN",
    "FLAGSMITH_DEV_ENV_KEY",
    "FLAGSMITH_PROD_ENV_KEY",
    "FLAGSMITH_EXPERIMENT_ID",
})


def _repo_root() -> Path:
    return Path(__file__).resolve().parents[3]


def load_repo_dotenv(dotenv_path: Optional[Path] = None) -> None:
    """Safely load allowlisted Flagsmith variables from repo .env if unset."""
    if dotenv_path is None:
        candidate = _repo_root() / ".env"
        if not candidate.is_file():
            cwd_candidate = Path.cwd() / ".env"
            candidate = cwd_candidate if cwd_candidate.is_file() else candidate
        dotenv_path = candidate

    if not dotenv_path.is_file():
        return

    try:
        content = dotenv_path.read_text(encoding="utf-8")
    except OSError:
        return

    for raw_line in content.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        if "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        if key not in _DOTENV_ALLOWLIST:
            continue
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ('"', "'"):
            value = value[1:-1]
        if value and not os.environ.get(key):
            os.environ[key] = value


load_repo_dotenv()


def load_project_config(config_path: Optional[Path] = None) -> dict[str, Any]:
    """Load flagsmith.json from repository root or cwd if present."""
    if config_path is None:
        candidate = _repo_root() / "flagsmith.json"
        if not candidate.is_file():
            cwd_candidate = Path.cwd() / "flagsmith.json"
            candidate = cwd_candidate if cwd_candidate.is_file() else candidate
        config_path = candidate

    if not config_path.is_file():
        return {}
    try:
        data = json.loads(config_path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, json.JSONDecodeError, TypeError, ValueError):
        return {}


def _sanitize_url(raw_url: Optional[str]) -> Optional[str]:
    """Allowlist-validate an HTTP/HTTPS Flagsmith API URL."""
    if not raw_url:
        return None
    cleaned = raw_url.strip().rstrip("/")
    if not _SAFE_URL_RE.fullmatch(cleaned):
        raise ValueError("Invalid Flagsmith API URL format.")
    return cleaned


def _strip_api_v1(url: Optional[str]) -> Optional[str]:
    if not url:
        return None
    return re.sub(r"/api/v1$", "", url.rstrip("/"), flags=re.IGNORECASE)


def resolve_api_url(
    args: Optional[list[str]] = None, env: Optional[dict[str, str]] = None
) -> Optional[str]:
    """Resolve the Flagsmith Admin API base URL from CLI args or environment."""
    if args:
        for idx, arg in enumerate(args):
            if arg == "--api-url" and idx + 1 < len(args):
                return _strip_api_v1(_sanitize_url(args[idx + 1]))
            if arg.startswith("--api-url="):
                return _strip_api_v1(_sanitize_url(arg.split("=", 1)[1]))
    source = os.environ if env is None else env
    return _strip_api_v1(_sanitize_url(source.get("FLAGSMITH_API_URL") or source.get("FLAGSMITH_URL")))


def resolve_sdk_api_url(
    api_url: Optional[str] = None, env: Optional[dict[str, str]] = None
) -> Optional[str]:
    """Resolve SDK base URL for Flagsmith CLI v2 (without trailing /api/v1)."""
    source = os.environ if env is None else env
    raw = source.get("FLAGSMITH_SDK_API_URL") or api_url
    cleaned = _sanitize_url(raw)
    if not cleaned:
        return None
    return _strip_api_v1(cleaned)


def host_scoped_api_key_var(api_url: Optional[str] = None) -> str:
    """Return the exact token env var name Flagsmith CLI v2 expects for api_url."""
    resolved = _sanitize_url(api_url) if api_url else resolve_api_url()
    if not resolved:
        return "FLAGSMITH_API_KEY"
    netloc = urlparse(resolved).netloc.lower()
    if not netloc or netloc == "api.flagsmith.com":
        return "FLAGSMITH_API_KEY"
    sanitized = re.sub(r"[^a-z0-9_]", "_", netloc.replace("-", "__"))
    return f"FLAGSMITH_API_KEY_{sanitized}"


def build_cli_env(
    base_env: Optional[dict[str, str]] = None, args: Optional[list[str]] = None
) -> dict[str, str]:
    """Build subprocess environment with host-scoped Flagsmith CLI v2 credentials."""
    env = dict(os.environ if base_env is None else base_env)
    api_url = resolve_api_url(args=args, env=env)
    target_var = host_scoped_api_key_var(api_url)

    token = (
        env.get(target_var)
        or env.get("FLAGSMITH_ADMIN_TOKEN")
        or env.get("FLAGSMITH_API_KEY")
        or env.get("FLAGSMITH_TOKEN")
        or ""
    ).strip()

    if api_url:
        env["FLAGSMITH_API_URL"] = api_url

    sdk_url = resolve_sdk_api_url(api_url, env=env)
    if sdk_url:
        env["FLAGSMITH_SDK_API_URL"] = sdk_url

    if token:
        env["FLAGSMITH_API_KEY"] = token
        env[target_var] = token

    return env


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
    if exe_name not in {"flagsmith", "flagsmith.exe", "git", "git.exe", "git.cmd"}:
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


def resolve_git_cli() -> str:
    """Resolve the git executable safely, preferring git.exe on Windows."""
    if platform.system() == "Windows":
        exe_which = shutil.which("git.exe")
        if exe_which:
            return os.path.abspath(exe_which)
        candidates = [
            Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Git" / "cmd" / "git.exe",
            Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Git" / "cmd" / "git.exe",
            Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")) / "Git" / "cmd" / "git.exe",
        ]
        for candidate in candidates:
            if candidate.is_file():
                return str(candidate.resolve())

    which_git = shutil.which("git")
    if which_git:
        return os.path.abspath(which_git)

    raise FileNotFoundError("Git executable not found in PATH or standard install directories.")


def _subprocess_env(
    safe_args: list[str], env: Optional[dict[str, str]] = None
) -> Optional[dict[str, str]]:
    exe_name = Path(safe_args[0]).name.lower()
    if exe_name in {"flagsmith", "flagsmith.exe"}:
        return build_cli_env(base_env=env, args=safe_args)
    return env


def run_cli(
    args: list[str],
    timeout: int = 15,
    cwd: Optional[str] = None,
    env: Optional[dict[str, str]] = None,
) -> str:
    """Run an allowlisted CLI binary safely with list arguments (shell=False)."""
    safe_args = _validate_args(args)
    result = subprocess.run(
        safe_args,
        capture_output=True,
        text=True,
        timeout=timeout,
        cwd=cwd,
        env=_subprocess_env(safe_args, env=env),
        shell=False,
    )
    result.check_returncode()
    return result.stdout


def run_cli_safe(
    args: list[str],
    timeout: int = 15,
    cwd: Optional[str] = None,
    env: Optional[dict[str, str]] = None,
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
            env=_subprocess_env(safe_args, env=env),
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
    if env_key and "-e" not in subcommand and "--environment" not in subcommand:
        args.extend(["-e", env_key])
    api_url = resolve_api_url(subcommand)
    if api_url and "--api-url" not in subcommand:
        args.extend(["--api-url", api_url])
    if subcommand and subcommand[0] in {"evaluate", "eval"} and "--sdk-api-url" not in subcommand:
        sdk_url = resolve_sdk_api_url(api_url)
        if sdk_url:
            args.extend(["--sdk-api-url", sdk_url])
    stdout = run_cli(args, timeout=timeout, cwd=cwd)
    if not stdout or not stdout.strip():
        return None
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
