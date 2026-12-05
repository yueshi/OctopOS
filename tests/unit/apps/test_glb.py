"""Unit tests for the bounded GLB validator."""

from __future__ import annotations

import pytest

from octop.infra.apps.glb import validate_glb
from octop.infra.errors import ErrorCode, OctopError
from tests.support.glb import minimal_glb


def _assert_invalid(data: bytes) -> None:
    with pytest.raises(OctopError) as exc:
        validate_glb(data)
    assert exc.value.code == ErrorCode.APP_ASSET_INVALID


def test_minimal_glb_reports_budget_metadata() -> None:
    meta = validate_glb(minimal_glb())
    assert meta["triangles"] == 1
    assert meta["vertices"] == 3
    assert meta["meshes"] == 1
    assert meta["nodes"] == 1
    assert meta["bin_bytes"] > 0
    assert meta["json_bytes"] > 0


def test_glb_rejects_bad_container() -> None:
    _assert_invalid(b"not a glb")
    valid = minimal_glb()
    _assert_invalid(valid[:-1])
    broken_magic = b"nope" + valid[4:]
    _assert_invalid(broken_magic)


def test_glb_rejects_external_references_and_compression() -> None:
    _assert_invalid(minimal_glb(external_uri=True))
    _assert_invalid(minimal_glb(compressed=True))


def test_glb_rejects_accessor_outside_buffer_view() -> None:
    _assert_invalid(
        minimal_glb(
            extra={
                "accessors": [
                    {
                        "bufferView": 0,
                        "componentType": 5126,
                        "count": 100,
                        "type": "VEC3",
                    }
                ]
            }
        )
    )


def test_glb_enforces_triangle_budget(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("octop.infra.apps.glb.MAX_GLB_TRIANGLES", 1)
    _assert_invalid(minimal_glb(triangles=2))
