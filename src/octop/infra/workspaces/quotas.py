"""Workspace-level resource quotas (P5 hardening).

These are conservative built-in ceilings; they exist to stop accidental
runaway growth, not to model billing. A deployment that needs smaller or
larger limits can tune the module constants.
"""

from __future__ import annotations

from octop.infra.errors import ErrorCode, OctopError

MAX_SHARED_WORKSPACE_BYTES = 2 * 1024**3  # 2 GiB of indexed shared files
MAX_SHARED_WORKSPACE_FILES = 20_000
MAX_WORKSPACE_MEMORY_ENTRIES = 10_000
MAX_WORKSPACE_ENTITIES = 100_000


def quota_error(resource: str, *, limit: int, used: int = 0) -> OctopError:
    return OctopError(
        ErrorCode.WORKSPACE_QUOTA_EXCEEDED,
        f"workspace quota exceeded for {resource}",
        details={"resource": resource, "limit": limit, "used": used},
    )


__all__ = [
    "MAX_SHARED_WORKSPACE_BYTES",
    "MAX_SHARED_WORKSPACE_FILES",
    "MAX_WORKSPACE_ENTITIES",
    "MAX_WORKSPACE_MEMORY_ENTRIES",
    "quota_error",
]
