"""Shared agent ownership / existence checks for HTTP routers.

Authorization is resolved by ``infra.workspaces.access``: platform admins and
creators keep full control; workspace owner/admin gain management and ordinary
content access; members/viewers gain use/read only when the agent is shared to
the workspace. Platform-level ``is_shared`` still applies outside workspaces.
"""

from __future__ import annotations

from typing import Any

from octop.infra.errors import ErrorCode, OctopError
from octop.infra.workspaces.access import (
    AgentAccess,
    AgentCapability,
    resolve_agent_access,
)


def agent_is_shared(row: Any) -> bool:
    return int(getattr(row, "is_shared", 0) or 0) == 1


def agent_is_workspace_shared(row: Any) -> bool:
    return int(getattr(row, "workspace_shared", 0) or 0) == 1


def user_owns_agent(row: Any, user: Any) -> bool:
    return row.user_id is not None and row.user_id == user.id


_WRITE_CAPABILITIES = frozenset(
    {
        AgentCapability.USE,
        AgentCapability.WRITE_CONTENT,
        AgentCapability.WRITE_ROLE_FILES,
        AgentCapability.WRITE_SYSTEM,
        AgentCapability.WRITE_USER_MEMORY,
        AgentCapability.MANAGE,
    }
)


def assert_agent_workspace_active(row: Any, server: Any) -> None:
    """Archived workspaces are read-only for chat, starts and content writes."""
    workspace_id = getattr(row, "workspace_id", None)
    if not workspace_id or getattr(server, "services", None) is None:
        return
    workspace = server.services.workspace_repo.get(str(workspace_id))
    if workspace is not None and workspace.status == "archived":
        raise OctopError(ErrorCode.WORKSPACE_ARCHIVED, "workspace is archived and read-only")


def _workspace_role(server: Any, row: Any, user_id: int) -> str | None:
    if server is None or getattr(server, "services", None) is None:
        return None
    workspace_id = getattr(row, "workspace_id", None)
    if not workspace_id:
        return None
    from octop.infra.workspaces.service import WorkspaceService  # noqa: PLC0415

    member = WorkspaceService(server.services).membership(workspace_id, user_id)
    return member.role if member is not None else None


def agent_access(
    row: Any,
    *,
    user: Any,
    server: Any,
    as_user: int | None = None,
) -> AgentAccess:
    """Capability set for *user* (or the admin's ``as_user`` target) on *row*."""
    effective_id = user.id
    platform_admin = bool(getattr(user, "is_admin", False))
    if as_user is not None and as_user != user.id:
        effective_id = as_user
        # Impersonation shows the target's own permissions, not admin bypass.
        platform_admin = False
    return resolve_agent_access(
        row,
        user_id=effective_id,
        is_platform_admin=platform_admin,
        workspace_role=_workspace_role(server, row, effective_id),
    )


def assert_agent_owner(row: Any, user: Any, server: Any | None = None) -> None:
    """Raise if the user may not mutate this agent row."""
    if server is None:
        if user.is_admin:
            return
        if row.user_id is None or row.user_id != user.id:
            raise OctopError(ErrorCode.FORBIDDEN, "agent not owned by user")
        return
    if not agent_access(row, user=user, server=server).can_manage:
        raise OctopError(ErrorCode.FORBIDDEN, "agent is not manageable by user")


def _user_may_access(row: Any, user: Any) -> bool:
    if user.is_admin:
        return True
    if row.user_id is not None and row.user_id == user.id:
        return True
    return agent_is_shared(row)


def assert_agent_access_row(row: Any, user: Any, server: Any | None = None) -> None:
    if server is None:
        if not _user_may_access(row, user):
            raise OctopError(ErrorCode.FORBIDDEN, "agent not accessible to user")
        return
    if not agent_access(row, user=user, server=server).capabilities:
        raise OctopError(ErrorCode.FORBIDDEN, "agent not accessible to user")


def require_agent_row(
    agent_id: str,
    *,
    user: Any,
    as_user: int | None,
    server: Any,
) -> Any:
    """Load an agent row after workspace / platform / admin ``as_user`` checks."""
    assert server.app_runtime is not None
    row = server.app_runtime.agent_registry.get_row(agent_id)
    if row is None:
        raise OctopError(ErrorCode.AGENT_NOT_FOUND, f"agent {agent_id!r} not found")
    if as_user is not None and as_user != user.id:
        if not user.is_admin:
            raise OctopError(ErrorCode.FORBIDDEN, "as_user requires admin")
        target = server.user_manager.get_by_id(as_user)
        if target is None:
            raise OctopError(ErrorCode.NOT_FOUND, f"user {as_user} not found")
        if not agent_access(row, user=user, server=server, as_user=as_user).capabilities:
            raise OctopError(ErrorCode.FORBIDDEN, "agent not accessible to as_user")
    else:
        assert_agent_access_row(row, user, server)
    return row


def require_agent_capability(
    agent_id: str,
    capability: AgentCapability,
    *,
    user: Any,
    as_user: int | None,
    server: Any,
) -> Any:
    """Load an agent row and require one explicit capability."""
    row = require_agent_row(agent_id, user=user, as_user=as_user, server=server)
    if not agent_access(row, user=user, server=server, as_user=as_user).allows(capability):
        raise OctopError(
            ErrorCode.FORBIDDEN,
            f"agent capability {capability.value!r} is not granted",
        )
    if capability in _WRITE_CAPABILITIES:
        assert_agent_workspace_active(row, server)
    return row


def require_agent_owner_row(
    agent_id: str,
    *,
    user: Any,
    as_user: int | None,
    server: Any,
) -> Any:
    """Load an agent row and require management-level access."""
    return require_agent_capability(
        agent_id,
        AgentCapability.MANAGE,
        user=user,
        as_user=as_user,
        server=server,
    )


def assert_agent_access(
    server: Any,
    agent_id: str,
    user: Any,
    *,
    capability: AgentCapability | None = None,
) -> None:
    """Ensure agent exists and is usable by the current user."""
    if capability is None:
        require_agent_row(agent_id, user=user, as_user=None, server=server)
    else:
        require_agent_capability(agent_id, capability, user=user, as_user=None, server=server)
