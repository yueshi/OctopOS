"""Shared-thread access checks for dashboard/CLI collaboration.

P3a only exposed shared threads read-only. P3b lets active workspace members
post into the same thread while the thread keeps a single creator. The creator
still owns rename/delete/share/export; members may read, rebind their dashboard
session, post turns and fork. Viewers stay read-only.
"""

from __future__ import annotations

from typing import Any

from octop.infra.errors import ErrorCode, OctopError
from octop.infra.workspaces.service import WorkspaceService

_POST_ROLES = frozenset({"owner", "admin", "member"})


def shared_thread_role(server: Any, row: Any, user_id: int) -> str | None:
    """Role in the thread's audience workspace, or ``None`` when not shared."""
    workspace_id = getattr(row, "workspace_id", None)
    if not workspace_id or getattr(row, "visibility", "private") != "workspace":
        return None
    if getattr(server, "services", None) is None:
        return None
    try:
        member = WorkspaceService(server.services).membership(str(workspace_id), user_id)
    except OctopError:
        return None
    return member.role if member is not None else None


def can_read_thread(
    server: Any,
    row: Any,
    user_id: int,
    *,
    platform_admin: bool = False,
) -> bool:
    if platform_admin or row.user_id == user_id:
        return True
    return shared_thread_role(server, row, user_id) is not None


def can_post_thread(
    server: Any,
    row: Any,
    user_id: int,
    *,
    platform_admin: bool = False,
) -> bool:
    if row.user_id == user_id:
        return True
    # Admins may post into a shared thread for support, but not into someone
    # else's private thread.
    if platform_admin and getattr(row, "visibility", "private") == "workspace":
        return True
    role = shared_thread_role(server, row, user_id)
    return role in _POST_ROLES


def require_thread_read(
    server: Any,
    row: Any,
    user_id: int,
    *,
    platform_admin: bool = False,
) -> Any:
    if not can_read_thread(server, row, user_id, platform_admin=platform_admin):
        raise OctopError(ErrorCode.FORBIDDEN, "thread not accessible to user")
    return row


def require_thread_post(
    server: Any,
    row: Any,
    user_id: int,
    *,
    platform_admin: bool = False,
) -> Any:
    if not can_post_thread(server, row, user_id, platform_admin=platform_admin):
        raise OctopError(ErrorCode.FORBIDDEN, "thread is read-only for user")
    if row.user_id != user_id:
        if getattr(server, "services", None) is None:
            raise OctopError(ErrorCode.FORBIDDEN, "thread workspace is unavailable")
        # Archived workspaces are read-only; the creator may still clean up.
        service = WorkspaceService(server.services)
        service.assert_writable(service.get(str(row.workspace_id)))
    return row


__all__ = [
    "can_post_thread",
    "can_read_thread",
    "require_thread_post",
    "require_thread_read",
    "shared_thread_role",
]
