"""Headless Chromium screenshots for declarative MiniApp scenes."""

from __future__ import annotations

import asyncio
import base64
import json
from collections.abc import Mapping
from typing import Any

from octop.infra.apps.sdk import engine_assets_source
from octop.infra.errors import ErrorCode, OctopError

DEFAULT_PREVIEW_WIDTH = 1200
DEFAULT_PREVIEW_HEIGHT = 800
MAX_PREVIEW_DIMENSION = 1920
MIN_PREVIEW_DIMENSION = 240
MAX_PREVIEW_ASSET_BYTES = 50 * 1024 * 1024


def _preview_html(
    scene: dict[str, Any],
    width: int,
    height: int,
    assets: Mapping[str, bytes] | None = None,
) -> str:
    three, runtime = engine_assets_source()
    scene_json = json.dumps(scene, ensure_ascii=False).replace("</", "<\\/")
    encoded_assets = {
        key: base64.b64encode(value).decode("ascii") for key, value in (assets or {}).items()
    }
    assets_json = json.dumps(encoded_assets, ensure_ascii=False).replace("</", "<\\/")
    return f"""<!doctype html>
<html><head><meta charset="utf-8">
<style>
  html, body {{ margin: 0; width: {width}px; height: {height}px; overflow: hidden; background: #f6f8fb; }}
  #scene {{ display: block; width: {width}px; height: {height}px; }}
</style></head>
<body>
<canvas id="scene" width="{width}" height="{height}" style="width:{width}px;height:{height}px"></canvas>
<script>{three}</script>
<script>window.__OCTOP_SCENE_ASSETS__ = {assets_json};</script>
<script>{runtime}</script>
<script>
(function () {{
  var scene = {scene_json};
  var canvas = document.getElementById("scene");
  if (!window.__OCTOP_ENGINE__) {{
    window.__OCTOP_SCENE_ERROR__ = "3D engine is unavailable";
    return;
  }}
  window.__OCTOP_ENGINE__.mount(canvas, scene, {{ quality: "medium" }})
    .then(function () {{
      requestAnimationFrame(function () {{
        window.__OCTOP_SCENE_READY__ = true;
      }});
    }})
    .catch(function (err) {{
      window.__OCTOP_SCENE_ERROR__ = String(err && err.message ? err.message : err);
    }});
}})();
</script>
</body></html>"""


def _render_sync(
    scene: dict[str, Any],
    width: int,
    height: int,
    assets: Mapping[str, bytes] | None = None,
) -> bytes:
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        raise OctopError(
            ErrorCode.APP_GENERATE_FAILED,
            "scene preview requires the optional browser extra (playwright)",
        ) from None
    html = _preview_html(scene, width, height, assets)
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(
                headless=True,
                args=[
                    "--no-sandbox",
                    "--disable-dev-shm-usage",
                    "--use-gl=angle",
                    "--use-angle=swiftshader",
                    "--enable-unsafe-swiftshader",
                ],
            )
            try:
                page = browser.new_page(
                    viewport={"width": width, "height": height},
                    device_scale_factor=1,
                )
                page.set_content(html, wait_until="load")
                page.wait_for_function(
                    "window.__OCTOP_SCENE_READY__ === true || "
                    "typeof window.__OCTOP_SCENE_ERROR__ === 'string'",
                    timeout=20_000,
                )
                error = page.evaluate("window.__OCTOP_SCENE_ERROR__ || ''")
                if error:
                    raise OctopError(ErrorCode.APP_GENERATE_FAILED, f"scene render failed: {error}")
                page.wait_for_timeout(250)
                return page.screenshot(type="png")
            finally:
                browser.close()
    except OctopError:
        raise
    except Exception as exc:  # noqa: BLE001 - browser launch/rendering failures are external
        raise OctopError(
            ErrorCode.APP_GENERATE_FAILED,
            f"scene preview failed: {exc}",
        ) from exc


async def render_scene_png(
    scene: dict[str, Any],
    *,
    width: int = DEFAULT_PREVIEW_WIDTH,
    height: int = DEFAULT_PREVIEW_HEIGHT,
    assets: Mapping[str, bytes] | None = None,
) -> bytes:
    """Render one scene to PNG in a headless Chromium page."""
    if not MIN_PREVIEW_DIMENSION <= width <= MAX_PREVIEW_DIMENSION:
        raise OctopError(ErrorCode.APP_ASSET_INVALID, "preview width is out of range")
    if not MIN_PREVIEW_DIMENSION <= height <= MAX_PREVIEW_DIMENSION:
        raise OctopError(ErrorCode.APP_ASSET_INVALID, "preview height is out of range")
    return await asyncio.to_thread(
        _render_sync,
        scene,
        int(width),
        int(height),
        assets,
    )
