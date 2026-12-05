"""MiniApp render profile: validation, normalization and persistence.

A render profile is the app-side half of the host render-tier contract. The
host decides which tier actually runs; the profile only declares what the app
can render and what fallback it provides. Legacy apps have no profile and keep
``html2d``.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

from octop.infra.errors import ErrorCode, OctopError

RENDER_TIERS: tuple[str, ...] = (
    "html2d",
    "css3d",
    "svg2.5d",
    "webgl2",
    "webgpu",
)
"""Tiers an app may declare. ``native3d`` / ``stream`` are host-only."""

DEFAULT_TIER = "html2d"
FALLBACK_TIERS = frozenset({"html2d", "svg2.5d"})
QUALITY_LEVELS = frozenset({"low", "medium", "high"})
QUALITY_PLATFORMS = frozenset({"mobile", "tablet", "desktop"})

ENGINE_NAMES = frozenset({"three", "babylon"})
SUPPORTED_ENGINES: dict[str, frozenset[str]] = {}
"""Host-packaged engine versions. Empty means the host does not pin a version yet."""

MAX_RENDER_JSON_BYTES = 8 * 1024
MAX_ASSETS = 64
MAX_ASSET_LEN = 512
MAX_SCENE_LEN = 256


def _invalid(message: str) -> OctopError:
    return OctopError(ErrorCode.APP_RENDER_INVALID, message)


def _str(value: object, field: str, *, max_len: int, allow_empty: bool = False) -> str:
    if not isinstance(value, str):
        raise _invalid(f"{field} must be a string")
    text = value.strip()
    if not text and not allow_empty:
        raise _invalid(f"{field} must not be empty")
    if len(text) > max_len:
        raise _invalid(f"{field} is too long")
    return text


def _safe_path(value: object, field: str) -> str:
    path = _str(value, field, max_len=MAX_ASSET_LEN)
    if "://" in path or path.startswith(("/", "\\")) or "\\" in path or ".." in path.split("/"):
        raise _invalid(f"{field} must be a workspace-relative path")
    return path


def _tiers(raw: object) -> list[str]:
    if raw is None:
        return [DEFAULT_TIER]
    if not isinstance(raw, list) or not raw:
        raise _invalid("render.tiers must be a non-empty list")
    result: list[str] = []
    for item in raw:
        tier = _str(item, "render.tiers", max_len=32)
        if tier not in RENDER_TIERS:
            raise _invalid(f"unsupported render tier: {tier}")
        if tier not in result:
            result.append(tier)
    return result


def _engine(raw: object) -> dict[str, str] | None:
    if raw is None:
        return None
    if not isinstance(raw, Mapping):
        raise _invalid("render.engine must be an object")
    name = _str(raw.get("name"), "render.engine.name", max_len=32)
    version = _str(raw.get("version"), "render.engine.version", max_len=32)
    if name not in ENGINE_NAMES:
        raise _invalid(f"unsupported render engine: {name}")
    allowed = SUPPORTED_ENGINES.get(name)
    if allowed is not None and version not in allowed:
        raise _invalid(f"unsupported {name} version: {version}")
    return {"name": name, "version": version}


def _quality(raw: object) -> dict[str, str]:
    if raw is None:
        return {}
    if not isinstance(raw, Mapping):
        raise _invalid("render.quality must be an object")
    result: dict[str, str] = {}
    for platform, level in raw.items():
        key = _str(platform, "render.quality", max_len=32)
        if key not in QUALITY_PLATFORMS:
            raise _invalid(f"unknown quality platform: {key}")
        value = _str(level, f"render.quality.{key}", max_len=16)
        if value not in QUALITY_LEVELS:
            raise _invalid(f"unknown quality level: {value}")
        result[key] = value
    return result


def _assets(raw: object) -> list[str]:
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise _invalid("render.assets must be a list")
    if len(raw) > MAX_ASSETS:
        raise _invalid(f"render.assets supports at most {MAX_ASSETS} entries")
    return [_safe_path(item, "render.assets") for item in raw]


def normalize_render_profile(raw: object) -> dict[str, Any]:
    """Return a canonical render profile or raise ``APP_RENDER_INVALID``.

    An empty mapping means "no profile" and is returned as-is. Unknown keys are
    rejected so a typo does not silently disable a declared capability.
    """
    if raw is None or raw == {}:
        return {}
    if not isinstance(raw, Mapping):
        raise _invalid("render must be an object")

    allowed_keys = {"default", "tiers", "fallback", "engine", "quality", "scene", "assets"}
    unknown = sorted(str(key) for key in raw if key not in allowed_keys)
    if unknown:
        raise _invalid(f"unknown render fields: {', '.join(unknown)}")

    default = _str(raw.get("default", DEFAULT_TIER), "render.default", max_len=32)
    if default not in RENDER_TIERS:
        raise _invalid(f"unsupported render tier: {default}")
    tiers = _tiers(raw.get("tiers"))
    if default not in tiers:
        raise _invalid("render.default must be one of render.tiers")

    fallback = _str(raw.get("fallback", DEFAULT_TIER), "render.fallback", max_len=32)
    if fallback not in FALLBACK_TIERS:
        raise _invalid(f"render.fallback must be one of: {', '.join(sorted(FALLBACK_TIERS))}")
    if fallback not in tiers:
        raise _invalid("render.fallback must be one of render.tiers")

    profile: dict[str, Any] = {
        "default": default,
        "tiers": tiers,
        "fallback": fallback,
    }
    engine = _engine(raw.get("engine"))
    if engine is not None:
        profile["engine"] = engine
    quality = _quality(raw.get("quality"))
    if quality:
        profile["quality"] = quality
    scene = raw.get("scene")
    if scene is not None:
        profile["scene"] = _safe_path(scene, "render.scene")
        if len(profile["scene"]) > MAX_SCENE_LEN:
            raise _invalid("render.scene is too long")
    assets = _assets(raw.get("assets"))
    if assets:
        profile["assets"] = assets

    encoded = json.dumps(profile, ensure_ascii=False)
    if len(encoded.encode("utf-8")) > MAX_RENDER_JSON_BYTES:
        raise _invalid("render profile is too large")
    return profile


def dump_render_profile(profile: Mapping[str, Any]) -> str:
    """Serialize a validated profile for the ``light_apps.render_json`` column."""
    if not profile:
        return ""
    return json.dumps(dict(profile), ensure_ascii=False, separators=(",", ":"))


def parse_render_profile(raw: object) -> dict[str, Any]:
    """Lenient read for persisted profiles; invalid data degrades to legacy."""
    if not raw:
        return {}
    if isinstance(raw, Mapping):
        parsed: object = raw
    else:
        try:
            parsed = json.loads(str(raw))
        except (TypeError, ValueError):
            return {}
    try:
        return normalize_render_profile(parsed)
    except OctopError:
        return {}


def validate_render_profile(raw: object) -> dict[str, Any]:
    """Validate an API/tool payload and return the canonical profile."""
    return normalize_render_profile(raw)
