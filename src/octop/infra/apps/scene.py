"""Declarative MiniApp 3D scene contract.

``scene.json`` is a bounded, host-validated description of a small 3D scene.
Agents write it; the injected engine runtime renders it. Arbitrary WebGL code
stays the escape hatch, not the default surface.
"""

from __future__ import annotations

import json
import math
import re
from collections.abc import Mapping
from typing import Any

from octop.infra.errors import ErrorCode, OctopError

MAX_SCENE_BYTES = 512 * 1024
MAX_SCENE_NODES = 500
MAX_SCENE_LIGHTS = 16
MAX_SCENE_INTERACTIONS = 200
MAX_SCENE_BINDINGS = 500
MAX_SCENE_VALUE = 1_000_000.0

NODE_TYPES = frozenset({"mesh", "model"})
GEOMETRY_KINDS = frozenset({"box", "plane", "cylinder", "sphere"})
LIGHT_TYPES = frozenset({"ambient", "directional", "hemisphere"})
INTERACTION_EVENTS = frozenset({"click", "hover"})

_ID_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_.-]{0,63}$")
_COLOR_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")


def _invalid(message: str) -> OctopError:
    return OctopError(ErrorCode.APP_ASSET_INVALID, message)


def _obj(value: object, field: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise _invalid(f"scene {field} must be an object")
    return value


def _list(value: object, field: str, *, maximum: int) -> list[Any]:
    if value is None:
        return []
    if not isinstance(value, list):
        raise _invalid(f"scene {field} must be a list")
    if len(value) > maximum:
        raise _invalid(f"scene {field} exceeds {maximum} entries")
    return value


def _number(value: object, field: str, *, minimum: float | None = None) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise _invalid(f"scene {field} must be a number")
    number = float(value)
    if not math.isfinite(number) or abs(number) > MAX_SCENE_VALUE:
        raise _invalid(f"scene {field} is out of range")
    if minimum is not None and number < minimum:
        raise _invalid(f"scene {field} is out of range")
    return number


def _vector(value: object, field: str, *, default: tuple[float, float, float]) -> list[float]:
    if value is None:
        return list(default)
    if not isinstance(value, list) or len(value) != 3:
        raise _invalid(f"scene {field} must be a 3-number array")
    return [_number(item, field) for item in value]


def _identifier(value: object, field: str) -> str:
    text = str(value or "").strip()
    if not _ID_RE.match(text):
        raise _invalid(f"scene {field} is invalid")
    return text


def _asset(value: object, field: str) -> str:
    text = str(value or "").strip()
    if (
        not text
        or len(text) > 512
        or "://" in text
        or text.startswith(("/", "\\"))
        or "\\" in text
        or ".." in text.split("/")
    ):
        raise _invalid(f"scene {field} must be an artifact id or workspace path")
    return text


def _material(value: object) -> dict[str, Any]:
    if value is None:
        return {}
    if isinstance(value, str):
        if not _COLOR_RE.match(value):
            raise _invalid("scene material color must be #rrggbb")
        return {"color": value}
    material = _obj(value, "material")
    unknown = set(material) - {"color", "opacity", "metalness", "roughness", "name"}
    if unknown:
        raise _invalid("scene material has unknown fields: " + ", ".join(sorted(unknown)))
    result: dict[str, Any] = {}
    if "color" in material:
        color = str(material["color"])
        if not _COLOR_RE.match(color):
            raise _invalid("scene material color must be #rrggbb")
        result["color"] = color
    for key in ("opacity", "metalness", "roughness"):
        if key in material:
            result[key] = _number(material[key], f"material.{key}", minimum=0)
            if result[key] > 1:
                raise _invalid(f"scene material.{key} must be <= 1")
    if "name" in material:
        result["name"] = str(material["name"])[:64]
    return result


def _transform(value: object) -> dict[str, list[float]]:
    if value is None:
        return {}
    transform = _obj(value, "transform")
    unknown = set(transform) - {"position", "rotation", "scale"}
    if unknown:
        raise _invalid("scene transform has unknown fields")
    result: dict[str, list[float]] = {}
    if "position" in transform:
        result["position"] = _vector(transform["position"], "transform.position", default=(0, 0, 0))
    if "rotation" in transform:
        result["rotation"] = _vector(transform["rotation"], "transform.rotation", default=(0, 0, 0))
    if "scale" in transform:
        result["scale"] = _vector(transform["scale"], "transform.scale", default=(1, 1, 1))
        if any(item <= 0 for item in result["scale"]):
            raise _invalid("scene transform.scale must be positive")
    return result


def _node(value: object, index: int) -> dict[str, Any]:
    node = _obj(value, f"nodes[{index}]")
    unknown = set(node) - {"id", "type", "geometry", "asset", "material", "transform"}
    if unknown:
        raise _invalid(f"scene nodes[{index}] has unknown fields")
    node_id = _identifier(node.get("id"), f"nodes[{index}].id")
    node_type = str(node.get("type") or "")
    if node_type not in NODE_TYPES:
        raise _invalid(f"scene nodes[{index}].type must be mesh or model")
    result: dict[str, Any] = {"id": node_id, "type": node_type}
    if node_type == "mesh":
        geometry = _obj(node.get("geometry"), f"nodes[{index}].geometry")
        kind = str(geometry.get("kind") or "")
        if kind not in GEOMETRY_KINDS:
            raise _invalid(f"scene nodes[{index}].geometry.kind is unsupported")
        size = geometry.get("size")
        if size is not None:
            result_geometry: dict[str, Any] = {
                "kind": kind,
                "size": _vector(size, f"nodes[{index}].geometry.size", default=(1, 1, 1)),
            }
            if any(item <= 0 for item in result_geometry["size"]):
                raise _invalid("scene geometry.size must be positive")
            result["geometry"] = result_geometry
        else:
            result["geometry"] = {"kind": kind}
        result["material"] = _material(node.get("material"))
    else:
        result["asset"] = _asset(node.get("asset"), f"nodes[{index}].asset")
    if "transform" in node:
        result["transform"] = _transform(node["transform"])
    return result


def _interaction(value: object, index: int, node_ids: set[str]) -> dict[str, Any]:
    item = _obj(value, f"interactions[{index}]")
    unknown = set(item) - {"on", "node", "action", "table_key", "row_id"}
    if unknown:
        raise _invalid(f"scene interactions[{index}] has unknown fields")
    event = str(item.get("on") or "")
    if event not in INTERACTION_EVENTS:
        raise _invalid(f"scene interactions[{index}].on is unsupported")
    node = _identifier(item.get("node"), f"interactions[{index}].node")
    if node not in node_ids:
        raise _invalid(f"scene interactions[{index}] references an unknown node")
    action = str(item.get("action") or "").strip()
    if not action or len(action) > 64:
        raise _invalid(f"scene interactions[{index}].action is invalid")
    result: dict[str, Any] = {"on": event, "node": node, "action": action}
    if "table_key" in item:
        result["table_key"] = str(item["table_key"])[:64]
    if "row_id" in item:
        result["row_id"] = str(item["row_id"])[:64]
    return result


def _binding(value: object, index: int, node_ids: set[str]) -> dict[str, Any]:
    item = _obj(value, f"bindings[{index}]")
    unknown = set(item) - {"node", "table_key", "row_id"}
    if unknown:
        raise _invalid(f"scene bindings[{index}] has unknown fields")
    node = _identifier(item.get("node"), f"bindings[{index}].node")
    if node not in node_ids:
        raise _invalid(f"scene bindings[{index}] references an unknown node")
    result: dict[str, Any] = {"node": node}
    if "table_key" in item:
        result["table_key"] = str(item["table_key"])[:64]
    if "row_id" in item:
        result["row_id"] = str(item["row_id"])[:64]
    return result


def validate_scene(raw: object) -> dict[str, Any]:
    """Return a canonical scene object or raise ``APP_ASSET_INVALID``."""
    scene = _obj(raw, "root")
    unknown = set(scene) - {"version", "camera", "lights", "nodes", "interactions", "bindings"}
    if unknown:
        raise _invalid("scene has unknown fields: " + ", ".join(sorted(unknown)))
    version = scene.get("version", 1)
    if version != 1:
        raise _invalid("scene version must be 1")
    nodes = [
        _node(item, index)
        for index, item in enumerate(_list(scene.get("nodes"), "nodes", maximum=MAX_SCENE_NODES))
    ]
    if not nodes:
        raise _invalid("scene must contain at least one node")
    node_ids = [node["id"] for node in nodes]
    if len(set(node_ids)) != len(node_ids):
        raise _invalid("scene node ids must be unique")
    node_id_set = set(node_ids)
    lights: list[dict[str, Any]] = []
    for index, raw_light in enumerate(
        _list(scene.get("lights"), "lights", maximum=MAX_SCENE_LIGHTS)
    ):
        light = _obj(raw_light, f"lights[{index}]")
        unknown_light = set(light) - {"type", "intensity", "color", "position"}
        if unknown_light:
            raise _invalid(f"scene lights[{index}] has unknown fields")
        light_type = str(light.get("type") or "")
        if light_type not in LIGHT_TYPES:
            raise _invalid(f"scene lights[{index}].type is unsupported")
        normalized = {
            "type": light_type,
            "intensity": _number(
                light.get("intensity", 1), f"lights[{index}].intensity", minimum=0
            ),
        }
        if "color" in light:
            color = str(light["color"])
            if not _COLOR_RE.match(color):
                raise _invalid(f"scene lights[{index}].color must be #rrggbb")
            normalized["color"] = color
        if "position" in light:
            normalized["position"] = _vector(
                light["position"], f"lights[{index}].position", default=(3, 5, 4)
            )
        lights.append(normalized)
    camera = _obj(scene.get("camera") or {"type": "orbit"}, "camera")
    unknown_camera = set(camera) - {"type", "target", "distance", "position"}
    if unknown_camera:
        raise _invalid("scene camera has unknown fields")
    camera_type = str(camera.get("type") or "orbit")
    if camera_type not in {"orbit", "perspective"}:
        raise _invalid("scene camera.type must be orbit or perspective")
    if "distance" in camera and _number(camera["distance"], "camera.distance", minimum=1) <= 0:
        raise _invalid("scene camera.distance must be positive")
    result: dict[str, Any] = {
        "version": 1,
        "camera": {
            "type": camera_type,
            "target": _vector(camera.get("target"), "camera.target", default=(0, 0, 0)),
            "distance": _number(camera.get("distance", 8000), "camera.distance", minimum=1),
        },
        "lights": lights,
        "nodes": nodes,
        "interactions": [
            _interaction(item, index, node_id_set)
            for index, item in enumerate(
                _list(scene.get("interactions"), "interactions", maximum=MAX_SCENE_INTERACTIONS)
            )
        ],
        "bindings": [
            _binding(item, index, node_id_set)
            for index, item in enumerate(
                _list(scene.get("bindings"), "bindings", maximum=MAX_SCENE_BINDINGS)
            )
        ],
    }
    encoded = json.dumps(result, ensure_ascii=False)
    if len(encoded.encode("utf-8")) > MAX_SCENE_BYTES:
        raise _invalid("scene is too large")
    return result


def parse_scene(raw: object) -> dict[str, Any] | None:
    """Lenient read for persisted scenes; invalid data returns ``None``."""
    if not raw:
        return None
    try:
        parsed = raw if isinstance(raw, Mapping) else json.loads(str(raw))
    except (TypeError, ValueError):
        return None
    try:
        return validate_scene(parsed)
    except OctopError:
        return None
