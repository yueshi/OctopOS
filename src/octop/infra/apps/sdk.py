"""The single-source MiniApp page SDK.

The JavaScript lives in ``app_sdk.js`` so the dashboard and the server-rendered
public link inject exactly the same bridge. Public links set
``window.__OCTOP_PUBLIC__ = true``; the SDK then exposes the same surface but
rejects write/upload methods locally instead of relying on a second copy.
"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path


@lru_cache(maxsize=1)
def app_sdk_source() -> str:
    """Return the bundled SDK source (package data, also present in source trees)."""
    return Path(__file__).with_name("app_sdk.js").read_text(encoding="utf-8")


@lru_cache(maxsize=1)
def engine_assets_source() -> tuple[str, str]:
    """Return the vendored Three.js bundle and the host 3D runtime."""
    root = Path(__file__).parent
    return (
        (root / "three_bundle.js").read_text(encoding="utf-8"),
        (root / "engine_runtime.js").read_text(encoding="utf-8"),
    )
