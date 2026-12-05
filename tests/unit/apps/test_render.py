"""Unit tests for the MiniApp render profile contract."""

from __future__ import annotations

import pytest

from octop.infra.apps.render import (
    dump_render_profile,
    normalize_render_profile,
    parse_render_profile,
)
from octop.infra.errors import ErrorCode, OctopError


def _assert_code(exc: pytest.ExceptionInfo[OctopError], code: ErrorCode) -> None:
    assert exc.value.code == code
    assert str(exc.value)


def test_empty_profile_means_legacy_html2d() -> None:
    assert normalize_render_profile(None) == {}
    assert normalize_render_profile({}) == {}


def test_minimal_profile_is_canonicalized() -> None:
    profile = normalize_render_profile(
        {"default": "svg2.5d", "tiers": ["html2d", "svg2.5d"], "fallback": "html2d"}
    )
    assert profile == {
        "default": "svg2.5d",
        "tiers": ["html2d", "svg2.5d"],
        "fallback": "html2d",
    }
    assert parse_render_profile(dump_render_profile(profile)) == profile


def test_engine_quality_scene_and_assets_are_kept() -> None:
    profile = normalize_render_profile(
        {
            "default": "webgl2",
            "tiers": ["html2d", "webgl2"],
            "fallback": "html2d",
            "engine": {"name": "three", "version": "0.180.0"},
            "quality": {"mobile": "medium", "desktop": "high"},
            "scene": "scene.json",
            "assets": ["scene.glb", "textures.png"],
        }
    )
    assert profile["engine"] == {"name": "three", "version": "0.180.0"}
    assert profile["quality"] == {"mobile": "medium", "desktop": "high"}
    assert profile["scene"] == "scene.json"
    assert profile["assets"] == ["scene.glb", "textures.png"]


@pytest.mark.parametrize(
    "payload",
    [
        {"default": "native3d", "tiers": ["html2d"]},
        {"default": "webgl2", "tiers": ["html2d"]},
        {"default": "html2d", "tiers": []},
        {"default": "html2d", "tiers": ["html2d"], "fallback": "webgl2"},
    ],
)
def test_invalid_profiles_are_rejected(payload: dict[str, object]) -> None:
    with pytest.raises(OctopError) as exc:
        normalize_render_profile(payload)
    _assert_code(exc, ErrorCode.APP_RENDER_INVALID)


def test_unknown_fields_are_rejected() -> None:
    with pytest.raises(OctopError) as exc:
        normalize_render_profile({"default": "html2d", "tiers": ["html2d"], "colour": "red"})
    _assert_code(exc, ErrorCode.APP_RENDER_INVALID)


def test_remote_assets_are_rejected() -> None:
    with pytest.raises(OctopError) as exc:
        normalize_render_profile(
            {
                "default": "html2d",
                "tiers": ["html2d"],
                "fallback": "html2d",
                "assets": ["https://evil.example/scene.glb"],
            }
        )
    _assert_code(exc, ErrorCode.APP_RENDER_INVALID)


def test_parse_invalid_json_degrades_to_legacy() -> None:
    assert parse_render_profile("not-json") == {}
    assert parse_render_profile('{"default": "native3d"}') == {}
