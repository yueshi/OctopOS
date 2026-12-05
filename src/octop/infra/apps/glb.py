"""Structural GLB validation for MiniApp 3D artifacts.

This is deliberately a bounded, dependency-free parser: it validates the GLB
container, the glTF JSON chunk, accessor/bufferView bounds and the budgets the
host can actually render. It is not a full Khronos validator; Draco/KTX2
transcoding and the official validator run in a later host/preprocessing step.
"""

from __future__ import annotations

import json
import struct
from typing import Any

from octop.infra.errors import ErrorCode, OctopError

GLB_MAGIC = b"glTF"
GLB_VERSION = 2
CHUNK_JSON = 0x4E4F534A
CHUNK_BIN = 0x004E4942

MAX_GLB_JSON_BYTES = 8 * 1024 * 1024
MAX_GLB_TRIANGLES = 2_000_000
MAX_GLB_VERTICES = 4_000_000
MAX_GLB_NODES = 10_000
MAX_GLB_MESHES = 2_000
MAX_GLB_PRIMITIVES = 10_000
MAX_GLB_ACCESSORS = 100_000
MAX_GLB_BUFFER_VIEWS = 100_000
MAX_GLB_TEXTURES = 256
MAX_GLB_IMAGES = 256
MAX_GLB_ANIMATIONS = 256
MAX_GLB_MATERIALS = 1_000

UNSUPPORTED_EXTENSIONS = frozenset(
    {
        "KHR_draco_mesh_compression",
        "EXT_meshopt_compression",
        "KHR_texture_basisu",
        "EXT_texture_webp",
    }
)
"""P1 accepts uncompressed GLB with PNG/JPEG textures only."""

_COMPONENT_SIZES = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}
_TYPE_COMPONENTS = {
    "SCALAR": 1,
    "VEC2": 2,
    "VEC3": 3,
    "VEC4": 4,
    "MAT2": 4,
    "MAT3": 9,
    "MAT4": 16,
}


def _invalid(message: str) -> OctopError:
    return OctopError(ErrorCode.APP_ASSET_INVALID, message)


def _obj(value: object, field: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise _invalid(f"GLB {field} must be an object")
    return value


def _list(value: object, field: str) -> list[Any]:
    if value is None:
        return []
    if not isinstance(value, list):
        raise _invalid(f"GLB {field} must be a list")
    return value


def _int(
    value: object,
    field: str,
    *,
    minimum: int = 0,
    maximum: int | None = None,
) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise _invalid(f"GLB {field} must be an integer")
    if value < minimum or (maximum is not None and value > maximum):
        raise _invalid(f"GLB {field} is out of range")
    return value


def _index(value: object, field: str, length: int) -> int:
    index = _int(value, field)
    if index >= length:
        raise _invalid(f"GLB {field} points outside its array")
    return index


def _uri(value: object, field: str) -> None:
    if not isinstance(value, str) or not value.strip():
        raise _invalid(f"GLB {field} must be a non-empty string")
    lowered = value.strip().lower()
    if lowered.startswith("data:"):
        return
    raise _invalid(f"GLB {field} must not reference an external URI")


def _check_extensions(doc: dict[str, Any]) -> None:
    used = set(_list(doc.get("extensionsUsed"), "extensionsUsed"))
    required = set(_list(doc.get("extensionsRequired"), "extensionsRequired"))
    unsupported = (used | required) & UNSUPPORTED_EXTENSIONS
    if unsupported:
        raise _invalid(
            "compressed GLB extensions are not supported in P1: "
            + ", ".join(sorted(str(item) for item in unsupported))
        )


def _parse_glb(data: bytes) -> tuple[dict[str, Any], bytes, int]:
    if len(data) < 20:
        raise _invalid("GLB is truncated")
    magic, version, total = struct.unpack_from("<4sII", data, 0)
    if magic != GLB_MAGIC:
        raise _invalid("artifact is not a GLB file")
    if version != GLB_VERSION:
        raise _invalid(f"unsupported GLB version: {version}")
    if total != len(data):
        raise _invalid("GLB header length does not match the file size")
    offset = 12
    chunks: list[tuple[int, bytes]] = []
    while offset < total:
        if offset + 8 > total:
            raise _invalid("GLB chunk header is truncated")
        length, kind = struct.unpack_from("<II", data, offset)
        offset += 8
        if length > total - offset:
            raise _invalid("GLB chunk exceeds the file size")
        chunks.append((kind, data[offset : offset + length]))
        offset += length
    if not chunks or chunks[0][0] != CHUNK_JSON:
        raise _invalid("GLB must start with a JSON chunk")
    json_bytes = chunks[0][1]
    if len(json_bytes) > MAX_GLB_JSON_BYTES:
        raise _invalid("GLB JSON chunk is too large")
    try:
        doc = json.loads(json_bytes.decode("utf-8").rstrip(" \t\r\n\x00"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise _invalid("GLB JSON chunk is not valid JSON") from None
    if not isinstance(doc, dict):
        raise _invalid("GLB JSON chunk must be an object")
    bin_chunks = [chunk for kind, chunk in chunks[1:] if kind == CHUNK_BIN]
    if len(bin_chunks) > 1:
        raise _invalid("GLB must contain at most one BIN chunk")
    return doc, bin_chunks[0] if bin_chunks else b"", len(json_bytes)


def _validate_buffers(doc: dict[str, Any], bin_bytes: bytes) -> list[int]:
    buffers = _list(doc.get("buffers"), "buffers")
    if len(buffers) > 16:
        raise _invalid("GLB has too many buffers")
    lengths: list[int] = []
    has_embedded_buffer = False
    for index, raw in enumerate(buffers):
        buffer = _obj(raw, f"buffers[{index}]")
        length = _int(buffer.get("byteLength"), f"buffers[{index}].byteLength")
        if "uri" in buffer:
            _uri(buffer.get("uri"), f"buffers[{index}].uri")
        else:
            if has_embedded_buffer:
                raise _invalid("GLB has more than one embedded buffer")
            has_embedded_buffer = True
            if length > len(bin_bytes):
                raise _invalid("GLB buffer exceeds the BIN chunk")
        lengths.append(length)
    if buffers and not has_embedded_buffer and bin_bytes:
        raise _invalid("GLB has a BIN chunk but no embedded buffer")
    return lengths


def _validate_buffer_views(
    doc: dict[str, Any],
    buffer_lengths: list[int],
) -> list[dict[str, Any]]:
    views = _list(doc.get("bufferViews"), "bufferViews")
    if len(views) > MAX_GLB_BUFFER_VIEWS:
        raise _invalid("GLB has too many bufferViews")
    result: list[dict[str, Any]] = []
    for index, raw in enumerate(views):
        view = _obj(raw, f"bufferViews[{index}]")
        buffer = _index(view.get("buffer"), f"bufferViews[{index}].buffer", len(buffer_lengths))
        offset = _int(view.get("byteOffset", 0), f"bufferViews[{index}].byteOffset")
        length = _int(view.get("byteLength"), f"bufferViews[{index}].byteLength")
        if length == 0:
            raise _invalid(f"GLB bufferViews[{index}] is empty")
        if offset + length > buffer_lengths[buffer]:
            raise _invalid(f"GLB bufferViews[{index}] exceeds its buffer")
        stride = view.get("byteStride")
        if stride is not None:
            _int(stride, f"bufferViews[{index}].byteStride", minimum=1)
        result.append({"buffer": buffer, "offset": offset, "length": length, "stride": stride})
    return result


def _validate_accessors(
    doc: dict[str, Any],
    views: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], int]:
    accessors = _list(doc.get("accessors"), "accessors")
    if len(accessors) > MAX_GLB_ACCESSORS:
        raise _invalid("GLB has too many accessors")
    result: list[dict[str, Any]] = []
    total_vertices = 0
    for index, raw in enumerate(accessors):
        accessor = _obj(raw, f"accessors[{index}]")
        if "sparse" in accessor:
            raise _invalid("GLB sparse accessors are not supported in P1")
        component = _int(accessor.get("componentType"), f"accessors[{index}].componentType")
        if component not in _COMPONENT_SIZES:
            raise _invalid(f"GLB accessors[{index}] has an unsupported componentType")
        type_name = str(accessor.get("type") or "")
        components = _TYPE_COMPONENTS.get(type_name)
        if components is None:
            raise _invalid(f"GLB accessors[{index}] has an unsupported type")
        count = _int(accessor.get("count"), f"accessors[{index}].count")
        view_index = accessor.get("bufferView")
        if view_index is None:
            if count:
                # Accessors without a bufferView are all-zero data; this is
                # legal but not useful for a real scene. Keep the budget.
                pass
        else:
            view = views[_index(view_index, f"accessors[{index}].bufferView", len(views))]
            offset = _int(accessor.get("byteOffset", 0), f"accessors[{index}].byteOffset")
            element_size = _COMPONENT_SIZES[component] * components
            stride = view["stride"]
            if stride is not None and stride < element_size:
                raise _invalid(f"GLB bufferViews[{index}] stride is too small")
            span = (
                (count - 1) * stride + element_size
                if stride is not None and count
                else count * element_size
            )
            if offset + span > view["length"]:
                raise _invalid(f"GLB accessors[{index}] exceeds its bufferView")
        if type_name == "VEC3" and component == 5126:
            total_vertices += count
        result.append({"count": count, "type": type_name})
    if total_vertices > MAX_GLB_VERTICES:
        raise _invalid(f"GLB exceeds the {MAX_GLB_VERTICES:,}-vertex budget")
    return result, total_vertices


def _validate_scene_graph(
    doc: dict[str, Any],
    accessors: list[dict[str, Any]],
) -> tuple[int, int]:
    meshes = _list(doc.get("meshes"), "meshes")
    if len(meshes) > MAX_GLB_MESHES:
        raise _invalid("GLB has too many meshes")
    primitive_count = 0
    triangles = 0
    for mesh_index, raw in enumerate(meshes):
        mesh = _obj(raw, f"meshes[{mesh_index}]")
        primitives = _list(mesh.get("primitives"), f"meshes[{mesh_index}].primitives")
        primitive_count += len(primitives)
        if primitive_count > MAX_GLB_PRIMITIVES:
            raise _invalid("GLB has too many primitives")
        for primitive_index, raw_primitive in enumerate(primitives):
            primitive = _obj(
                raw_primitive,
                f"meshes[{mesh_index}].primitives[{primitive_index}]",
            )
            mode = primitive.get("mode", 4)
            mode = _int(mode, f"meshes[{mesh_index}].primitives[{primitive_index}].mode")
            if mode != 4:
                continue
            attributes = _obj(
                primitive.get("attributes", {}),
                f"meshes[{mesh_index}].primitives[{primitive_index}].attributes",
            )
            for name, accessor_index in attributes.items():
                _index(
                    accessor_index,
                    f"meshes[{mesh_index}].primitives[{primitive_index}].attributes.{name}",
                    len(accessors),
                )
            if "indices" in primitive:
                accessor_index = _index(
                    primitive.get("indices"),
                    f"meshes[{mesh_index}].primitives[{primitive_index}].indices",
                    len(accessors),
                )
                vertex_count = accessors[accessor_index]["count"]
            else:
                position = attributes.get("POSITION")
                vertex_count = (
                    accessors[_index(position, "POSITION", len(accessors))]["count"]
                    if position is not None
                    else 0
                )
            triangles += vertex_count // 3
    if triangles > MAX_GLB_TRIANGLES:
        raise _invalid(f"GLB exceeds the {MAX_GLB_TRIANGLES:,}-triangle budget")

    nodes = _list(doc.get("nodes"), "nodes")
    if len(nodes) > MAX_GLB_NODES:
        raise _invalid("GLB has too many nodes")
    for index, raw in enumerate(nodes):
        node = _obj(raw, f"nodes[{index}]")
        for child in _list(node.get("children"), f"nodes[{index}].children"):
            _index(child, f"nodes[{index}].children", len(nodes))
        if "mesh" in node:
            _index(node.get("mesh"), f"nodes[{index}].mesh", len(meshes))
    for scene_index, raw in enumerate(_list(doc.get("scenes"), "scenes")):
        scene = _obj(raw, f"scenes[{scene_index}]")
        for root in _list(scene.get("nodes"), f"scenes[{scene_index}].nodes"):
            _index(root, f"scenes[{scene_index}].nodes", len(nodes))
    return len(meshes), triangles


def _validate_media(doc: dict[str, Any], views: list[dict[str, Any]]) -> tuple[int, int]:
    textures = _list(doc.get("textures"), "textures")
    if len(textures) > MAX_GLB_TEXTURES:
        raise _invalid("GLB has too many textures")
    images = _list(doc.get("images"), "images")
    if len(images) > MAX_GLB_IMAGES:
        raise _invalid("GLB has too many images")
    for index, raw in enumerate(images):
        image = _obj(raw, f"images[{index}]")
        if "uri" in image:
            _uri(image.get("uri"), f"images[{index}].uri")
        elif "bufferView" in image:
            _index(image.get("bufferView"), f"images[{index}].bufferView", len(views))
            mime = str(image.get("mimeType") or "").lower()
            if mime and mime not in {"image/png", "image/jpeg"}:
                raise _invalid("P1 GLB images must be PNG or JPEG")
        else:
            raise _invalid(f"GLB images[{index}] has no data")
    for index, raw in enumerate(textures):
        texture = _obj(raw, f"textures[{index}]")
        if "source" in texture:
            _index(texture.get("source"), f"textures[{index}].source", len(images))
    animations = _list(doc.get("animations"), "animations")
    if len(animations) > MAX_GLB_ANIMATIONS:
        raise _invalid("GLB has too many animations")
    if len(_list(doc.get("materials"), "materials")) > MAX_GLB_MATERIALS:
        raise _invalid("GLB has too many materials")
    return len(textures), len(images)


def validate_glb(data: bytes) -> dict[str, Any]:
    """Validate *data* as an uncompressed GLB and return its budget summary.

    Raises ``OctopError(APP_ASSET_INVALID)`` with an actionable message.
    """
    doc, bin_bytes, json_bytes = _parse_glb(data)
    asset = _obj(doc.get("asset"), "asset")
    version = asset.get("version")
    if not isinstance(version, str) or not version.startswith("2."):
        raise _invalid("GLB asset.version must be 2.x")
    _check_extensions(doc)
    buffer_lengths = _validate_buffers(doc, bin_bytes)
    views = _validate_buffer_views(doc, buffer_lengths)
    accessors, vertices = _validate_accessors(doc, views)
    meshes, triangles = _validate_scene_graph(doc, accessors)
    textures, images = _validate_media(doc, views)
    return {
        "triangles": triangles,
        "vertices": vertices,
        "meshes": meshes,
        "nodes": len(_list(doc.get("nodes"), "nodes")),
        "materials": len(_list(doc.get("materials"), "materials")),
        "textures": textures,
        "images": images,
        "animations": len(_list(doc.get("animations"), "animations")),
        "bin_bytes": len(bin_bytes),
        "json_bytes": json_bytes,
    }
