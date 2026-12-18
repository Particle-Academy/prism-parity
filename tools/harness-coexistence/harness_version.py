"""The version of the Python harness runtime under test."""
from __future__ import annotations

import re
import tomllib
from pathlib import Path

import prism_harness


def harness_version() -> str:
    """Read from the prism_harness actually imported: the dist-info beside an
    installed or unpacked package, else the pyproject.toml of the source
    checkout it came from. Anything else fails rather than being guessed at."""
    package = Path(prism_harness.__file__).resolve().parent
    found = list(package.parent.glob("prism_ai_harness-*.dist-info/METADATA"))
    version = None
    if len(found) == 1:
        versions = [line[len("Version: "):].strip() for line in found[0].read_text(encoding="utf-8").splitlines() if line.startswith("Version: ")]
        version = versions[0] if len(versions) == 1 else None
    project = package.parent.parent / "pyproject.toml"
    if not found and package.parent.name == "src" and project.is_file():
        data = tomllib.loads(project.read_text(encoding="utf-8"))["project"]
        version = data["version"] if data["name"] == "prism-ai-harness" else None
    if version is None or not re.fullmatch(r"[0-9]+[.][0-9]+[.][0-9]+(?:[-+.].*)?", version):
        raise AssertionError("Cannot identify the harness runtime under test")
    return version


def at_least(version: str, floor: tuple[int, int, int]) -> bool:
    """Whether ``version`` is at or after the release ``floor``."""
    return tuple(int(part) for part in re.split(r"[-+]", version)[0].split(".")[:3]) >= floor
