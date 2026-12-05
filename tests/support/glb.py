"""Minimal GLB builders used by artifact/GLB validation tests."""

from __future__ import annotations

import json
import struct
from typing import Any


def minimal_glb(
    *,
    triangles: int = 1,
    external_uri: bool = False,
    compressed: bool = False,
    extra: dict[str, Any] | None = None,
) -> bytes:
    vertex_count = max(3, triangles * 3)
    bin_bytes = b"\x00" * (vertex_count * 12)
    doc: dict[str, Any] = {
        "asset": {"version": "2.0"},
        "buffers": [
            {
                "byteLength": len(bin_bytes),
                **({"uri": "https://evil.example/scene.bin"} if external_uri else {}),
            }
        ],
        "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": len(bin_bytes)}],
        "accessors": [
            {
                "bufferView": 0,
                "componentType": 5126,
                "count": vertex_count,
                "type": "VEC3",
            }
        ],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "mode": 4}]}],
        "nodes": [{"mesh": 0}],
        "scenes": [{"nodes": [0]}],
        "scene": 0,
    }
    if compressed:
        doc["extensionsUsed"] = ["KHR_draco_mesh_compression"]
        doc["extensionsRequired"] = ["KHR_draco_mesh_compression"]
    if extra:
        doc.update(extra)
    json_bytes = json.dumps(doc, separators=(",", ":")).encode("utf-8")
    json_bytes += b" " * ((4 - len(json_bytes) % 4) % 4)
    bin_padded = bin_bytes + b"\x00" * ((4 - len(bin_bytes) % 4) % 4)
    total = 12 + 8 + len(json_bytes) + 8 + len(bin_padded)
    header = struct.pack("<4sII", b"glTF", 2, total)
    json_chunk = struct.pack("<II", len(json_bytes), 0x4E4F534A) + json_bytes
    bin_chunk = struct.pack("<II", len(bin_padded), 0x004E4942) + bin_padded
    return header + json_chunk + bin_chunk
