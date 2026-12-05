"""Unit tests for the declarative scene contract."""

from __future__ import annotations

import pytest

from octop.infra.apps.scene import parse_scene, validate_scene
from octop.infra.errors import ErrorCode, OctopError

SCENE = {
    "version": 1,
    "camera": {"type": "orbit", "target": [0, 0, 0], "distance": 8000},
    "lights": [{"type": "ambient", "intensity": 0.6}],
    "nodes": [
        {
            "id": "wall-1",
            "type": "mesh",
            "geometry": {"kind": "box", "size": [3600, 2800, 120]},
            "material": "#d9d9d9",
            "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0]},
        },
        {
            "id": "sofa-1",
            "type": "model",
            "asset": "art_sofa",
            "transform": {"position": [1200, 0, 800], "rotation": [0, 90, 0]},
        },
    ],
    "interactions": [{"on": "click", "node": "sofa-1", "action": "open_row", "row_id": "row_1"}],
    "bindings": [{"node": "wall-1", "table_key": "main", "row_id": "row_2"}],
}


def test_minimal_scene_is_canonical() -> None:
    scene = validate_scene(SCENE)
    assert scene["version"] == 1
    assert [node["id"] for node in scene["nodes"]] == ["wall-1", "sofa-1"]
    assert scene["nodes"][0]["material"] == {"color": "#d9d9d9"}
    assert scene["interactions"][0]["action"] == "open_row"


def test_parse_scene_is_lenient_for_stored_data() -> None:
    assert parse_scene("") is None
    assert parse_scene("not-json") is None
    assert parse_scene('{"version": 2}') is None
    assert parse_scene(SCENE) == validate_scene(SCENE)


@pytest.mark.parametrize(
    "scene",
    [
        {**SCENE, "version": 2},
        {**SCENE, "nodes": []},
        {
            **SCENE,
            "nodes": [
                {
                    "id": "x",
                    "type": "model",
                    "asset": "https://evil.example/scene.glb",
                }
            ],
        },
        {
            **SCENE,
            "nodes": [{"id": "x", "type": "mesh", "geometry": {"kind": "torus"}}],
        },
        {
            **SCENE,
            "nodes": [
                {"id": "x", "type": "mesh", "geometry": {"kind": "box"}},
                {"id": "x", "type": "mesh", "geometry": {"kind": "box"}},
            ],
        },
        {
            **SCENE,
            "interactions": [{"on": "click", "node": "missing", "action": "x"}],
        },
    ],
)
def test_invalid_scenes_are_rejected(scene: dict[str, object]) -> None:
    with pytest.raises(OctopError) as exc:
        validate_scene(scene)
    assert exc.value.code == ErrorCode.APP_ASSET_INVALID
