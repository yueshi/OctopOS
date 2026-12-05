"""HTTP Range handling for in-memory artifact downloads."""

from __future__ import annotations

from fastapi import Response

_RANGE_PREFIX = "bytes="


def _parse_range(raw: str, length: int) -> tuple[int, int] | None:
    """Return an inclusive (start, end), or ``None`` for an unsatisfiable range."""
    value = (raw or "").strip()
    if not value:
        return None
    if not value.startswith(_RANGE_PREFIX):
        return None
    spec = value[len(_RANGE_PREFIX) :].strip()
    if "," in spec:
        return None
    if "-" not in spec:
        return None
    first, last = spec.split("-", 1)
    try:
        if first == "":
            suffix = int(last)
            if suffix <= 0:
                return None
            start = max(0, length - suffix)
            return start, length - 1
        start = int(first)
        end = int(last) if last else length - 1
    except ValueError:
        return None
    if start < 0 or end < start or start >= length:
        return None
    return start, min(end, length - 1)


def artifact_response(
    data: bytes,
    *,
    media_type: str,
    range_header: str = "",
    headers: dict[str, str] | None = None,
) -> Response:
    """Return a full or partial response with byte-range semantics."""
    base = dict(headers or {})
    base.setdefault("Accept-Ranges", "bytes")
    if not range_header:
        base.setdefault("Content-Length", str(len(data)))
        return Response(content=data, media_type=media_type, headers=base)
    parsed = _parse_range(range_header, len(data))
    if parsed is None:
        base["Content-Range"] = f"bytes */{len(data)}"
        return Response(
            content=b"",
            status_code=416,
            media_type=media_type,
            headers=base,
        )
    start, end = parsed
    body = data[start : end + 1]
    base["Content-Range"] = f"bytes {start}-{end}/{len(data)}"
    base["Content-Length"] = str(len(body))
    return Response(
        content=body,
        status_code=206,
        media_type=media_type,
        headers=base,
    )
