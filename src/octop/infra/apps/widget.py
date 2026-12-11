"""Validation for the app-level desktop widget template (``widget.json``).

The template is stored next to the app's HTML and preview image. It is plain
text plus ``{{column}}`` tokens over the app's main table; rendering happens on
the client, so this module only enforces the storage contract: the template
must not leak sensitive columns to the home screen, must not reference values
the client cannot resolve, and must stay small enough to hand to a widget.
"""

from __future__ import annotations

import json
import re
from collections.abc import Mapping
from typing import Any

from octop.infra.apps.models import Column, Schema
from octop.infra.errors import ErrorCode, OctopError

FILE_WIDGET = "widget.json"
"""Workspace file name of the app-level widget template."""

WIDGET_MAX_BYTES = 8 * 1024
"""Largest accepted template file, as stored and as uploaded."""

WIDGET_VERSION = 1
WIDGET_SLOT_MAX_CHARS = 800
"""Raw length limit per slot; the client truncates the rendered value to 160."""

WIDGET_MAX_PRESETS = 8
WIDGET_PRESET_NAME_MAX_CHARS = 20

WIDGET_SLOT_FIELDS = ("headline", "meta", "date")
WIDGET_PSEUDO_FIELDS = frozenset({"app_name"})
"""Fields that resolve from the app itself rather than a main-table column."""

_FIELD_NAME_RE = re.compile(r"[A-Za-z0-9_.-]+")
_CONTROL_CHARS_RE = re.compile(r"[\x00-\x1f\x7f]")


def _invalid(reason: str, *, status: int = 400) -> OctopError:
    return OctopError(ErrorCode.APP_SOURCE_INVALID, reason, status=status)


def _token_names(text: str) -> list[str]:
    """Extract ``{{name}}`` tokens; malformed placeholders are rejected."""
    names: list[str] = []
    index = 0
    while True:
        start = text.find("{{", index)
        if start < 0:
            return names
        end = text.find("}}", start + 2)
        if end < 0:
            raise _invalid("widget template has an unterminated {{ token")
        name = text[start + 2 : end]
        if not _FIELD_NAME_RE.fullmatch(name):
            raise _invalid(f"widget template has an invalid token: {{{{{name}}}}}")
        names.append(name)
        index = end + 2


def _check_slot(
    value: object,
    field: str,
    columns: Mapping[str, Column],
) -> str:
    if not isinstance(value, str):
        raise _invalid(f"{field} must be a string")
    if len(value) > WIDGET_SLOT_MAX_CHARS:
        raise _invalid(f"{field} must be at most {WIDGET_SLOT_MAX_CHARS} characters")
    if _CONTROL_CHARS_RE.search(value):
        raise _invalid(f"{field} may not contain line breaks or control characters")
    text = value.strip()
    for token in _token_names(text):
        if token in WIDGET_PSEUDO_FIELDS:
            continue
        column = columns.get(token)
        if column is None:
            raise _invalid(f"widget template references an unknown field: {token}")
        if column.pii:
            raise _invalid(f"widget template may not reference the sensitive field: {token}")
        if column.ref_table:
            raise _invalid(f"widget template may not reference the reference field: {token}")
    return text


def _normalize_template(
    raw: Mapping[str, Any],
    columns: Mapping[str, Column],
    *,
    label: str,
) -> dict[str, Any]:
    """Return a copy of *raw* with the three slots validated and trimmed.

    Unknown fields are intentionally preserved so a newer client or a future
    schema version can read them without the server dropping data.
    """
    result = dict(raw)
    for field in WIDGET_SLOT_FIELDS:
        if field not in raw:
            raise _invalid(f"{label}.{field} is required")
        result[field] = _check_slot(raw[field], f"{label}.{field}", columns)
    return result


def validate_widget_json(raw: bytes, main_schema: Schema) -> dict[str, Any]:
    """Validate one widget template against the main table schema.

    Raises ``OctopError`` with ``APP_SOURCE_INVALID`` for invalid content and a
    413 status when the file is too large. Returns the normalized object that
    should be stored and served.
    """
    if len(raw) > WIDGET_MAX_BYTES:
        raise _invalid(
            f"widget template exceeds the {WIDGET_MAX_BYTES // 1024} KB limit",
            status=413,
        )
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise _invalid("widget template must be a UTF-8 JSON object") from None
    if not isinstance(payload, dict):
        raise _invalid("widget template must be a JSON object")

    version = payload.get("version")
    if isinstance(version, bool) or not isinstance(version, int) or version != WIDGET_VERSION:
        raise _invalid(f"widget template version must be {WIDGET_VERSION}")

    columns = {column.name: column for column in main_schema.columns}
    result = _normalize_template(payload, columns, label="widget")
    result["version"] = WIDGET_VERSION

    presets = payload.get("presets")
    if presets is not None:
        if not isinstance(presets, list):
            raise _invalid("widget.presets must be a list")
        if len(presets) > WIDGET_MAX_PRESETS:
            raise _invalid(f"widget.presets may contain at most {WIDGET_MAX_PRESETS} items")
        normalized: list[dict[str, Any]] = []
        for index, preset in enumerate(presets):
            label = f"widget.presets[{index}]"
            if not isinstance(preset, dict):
                raise _invalid(f"{label} must be an object")
            item = _normalize_template(preset, columns, label=label)
            name = preset.get("name")
            if not isinstance(name, str) or not name.strip():
                raise _invalid(f"{label}.name is required")
            name = name.strip()
            if len(name) > WIDGET_PRESET_NAME_MAX_CHARS:
                raise _invalid(
                    f"{label}.name must be at most {WIDGET_PRESET_NAME_MAX_CHARS} characters"
                )
            item["name"] = name
            normalized.append(item)
        result["presets"] = normalized

    return result


__all__ = [
    "FILE_WIDGET",
    "WIDGET_MAX_BYTES",
    "WIDGET_PRESET_NAME_MAX_CHARS",
    "WIDGET_SLOT_FIELDS",
    "WIDGET_SLOT_MAX_CHARS",
    "WIDGET_VERSION",
    "validate_widget_json",
]
