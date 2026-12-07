"""Offline workspace operations for the local CLI."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from octop.cli.support.db import open_cli_services, resolve_cli_user_id
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.workspaces.members import WorkspaceMemberService
from octop.infra.workspaces.service import WorkspaceService


def _acting_user(services: Any, as_user: str | None) -> Any:
    try:
        uid = resolve_cli_user_id(as_user, services=services)
    except ValueError as exc:
        raise OctopError(ErrorCode.NOT_FOUND, str(exc)) from exc
    if uid is None:
        raise OctopError(
            ErrorCode.NOT_FOUND,
            "user required (--user or CLI default_user)",
        )
    row = services.user_repo.get(uid)
    if row is None:
        raise OctopError(ErrorCode.NOT_FOUND, f"user {uid} not found")
    return row


def _is_admin(user: Any) -> bool:
    return str(getattr(user, "role", "") or "") == "admin"


def _workspace_dict(row: Any, role: str | None) -> dict[str, Any]:
    return {
        "workspace_id": row.workspace_id,
        "name": row.name,
        "kind": row.kind,
        "status": row.status,
        "role": role,
        "created_by_user_id": row.created_by_user_id,
    }


def list_workspaces_offline(
    *,
    as_user: str | None = None,
    home: Path | None = None,
) -> list[dict[str, Any]]:
    """List workspaces visible to the acting user (personal + team)."""
    with open_cli_services(home) as services:
        user = _acting_user(services, as_user)
        service = WorkspaceService(services)
        rows = service.list_visible(user.id, platform_admin=_is_admin(user))
        return [_workspace_dict(row, role) for row, role in rows]


def show_workspace_offline(
    workspace_id: str,
    *,
    as_user: str | None = None,
    home: Path | None = None,
) -> dict[str, Any]:
    """Show one workspace with role, members, and resource counts."""
    with open_cli_services(home) as services:
        user = _acting_user(services, as_user)
        service = WorkspaceService(services)
        workspace = service.get(workspace_id)
        member = service.require_member(
            workspace_id,
            user.id,
            platform_admin=_is_admin(user),
        )
        member_service = WorkspaceMemberService(service)
        members = member_service.list_members(
            workspace_id,
            actor_user_id=user.id,
            platform_admin=_is_admin(user),
        )
        out = _workspace_dict(workspace, member.role if member is not None else None)
        out.update(
            {
                "members": [
                    {
                        "user_id": row.user_id,
                        "username": getattr(services.user_repo.get(row.user_id), "username", None),
                        "role": row.role,
                        "status": row.status,
                        "joined_at": row.joined_at,
                    }
                    for row in members
                ],
                "agent_count": len(services.agent_repo.list_by_workspace(workspace_id)),
                "app_count": len(services.light_app_repo.list_by_workspace(workspace_id)),
            }
        )
        return out


def create_workspace_offline(
    name: str,
    *,
    as_user: str | None = None,
    home: Path | None = None,
) -> dict[str, Any]:
    """Create a team workspace owned by the acting user."""
    with open_cli_services(home) as services:
        user = _acting_user(services, as_user)
        workspace = WorkspaceService(services).create_team(user.id, name)
        return _workspace_dict(workspace, "owner")


def list_members_offline(
    workspace_id: str,
    *,
    as_user: str | None = None,
    home: Path | None = None,
) -> list[dict[str, Any]]:
    """List active members of a workspace visible to the acting user."""
    with open_cli_services(home) as services:
        user = _acting_user(services, as_user)
        service = WorkspaceService(services)
        members = WorkspaceMemberService(service).list_members(
            workspace_id,
            actor_user_id=user.id,
            platform_admin=_is_admin(user),
        )
        out: list[dict[str, Any]] = []
        for row in members:
            owner = services.user_repo.get(row.user_id)
            out.append(
                {
                    "user_id": row.user_id,
                    "username": getattr(owner, "username", None),
                    "role": row.role,
                    "status": row.status,
                    "joined_at": row.joined_at,
                }
            )
        return out


__all__ = [
    "create_workspace_offline",
    "list_members_offline",
    "list_workspaces_offline",
    "show_workspace_offline",
]
