"""Workspace membership: roles, removal guards, and resource transfer.

Role rules (design §3.2):
  * owner: manage everyone, grant admin/owner, transfer ownership.
  * admin: manage member/viewer; cannot touch owners or other admins.
  * member/viewer: no membership management.
  * every team workspace keeps at least one active owner.
"""

from __future__ import annotations

import json

from octop.infra.db.repos.workspaces import (
    MEMBER_STATUS_ACTIVE,
    MEMBER_STATUS_REMOVED,
    WORKSPACE_ROLE_ADMIN,
    WORKSPACE_ROLE_MEMBER,
    WORKSPACE_ROLE_OWNER,
    WORKSPACE_ROLE_VIEWER,
    WorkspaceMemberRow,
)
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.workspaces.service import (
    WorkspaceService,
    validate_workspace_role,
)


class WorkspaceMemberService:
    def __init__(self, workspaces: WorkspaceService) -> None:
        self._workspaces = workspaces
        self._services = workspaces.services
        self._repo = workspaces.repo

    # ----- read -----------------------------------------------------------

    def list_members(
        self,
        workspace_id: str,
        *,
        actor_user_id: int,
        platform_admin: bool = False,
    ) -> list[WorkspaceMemberRow]:
        self._workspaces.require_member(workspace_id, actor_user_id, platform_admin=platform_admin)
        return self._repo.list_members(workspace_id)

    # ----- add / update ---------------------------------------------------

    def add_member(
        self,
        workspace_id: str,
        *,
        actor_user_id: int,
        target_user_id: int,
        role: str = WORKSPACE_ROLE_MEMBER,
        platform_admin: bool = False,
    ) -> WorkspaceMemberRow:
        workspace = self._workspaces.get(workspace_id)
        self._workspaces.assert_team(workspace)
        role = validate_workspace_role(role)
        if role == WORKSPACE_ROLE_OWNER:
            # Ownership is granted by promoting an existing member, not by
            # adding someone straight in as owner.
            raise OctopError(
                ErrorCode.WORKSPACE_ROLE_INVALID,
                "add the member first, then promote them to owner",
            )
        actor = self._workspaces.require_role(
            workspace_id,
            actor_user_id,
            WORKSPACE_ROLE_ADMIN,
            platform_admin=platform_admin,
        )
        if (
            actor is not None
            and actor.role == WORKSPACE_ROLE_ADMIN
            and role == WORKSPACE_ROLE_ADMIN
        ):
            raise OctopError(
                ErrorCode.WORKSPACE_FORBIDDEN,
                "only an owner can add another admin",
            )
        target = self._services.user_repo.get(target_user_id)
        if target is None:
            raise OctopError(ErrorCode.NOT_FOUND, "user not found")
        if str(target.kind or "member") != "member":
            raise OctopError(
                ErrorCode.WORKSPACE_FORBIDDEN, "guests cannot become workspace members"
            )
        if target.disabled:
            raise OctopError(ErrorCode.WORKSPACE_FORBIDDEN, "user is disabled")
        existing = self._repo.get_member(workspace_id, target_user_id)
        if existing is not None and existing.status == MEMBER_STATUS_ACTIVE:
            raise OctopError(
                ErrorCode.WORKSPACE_MEMBER_EXISTS,
                "user is already a member of this workspace",
            )
        member = self._repo.upsert_member(
            workspace_id=workspace_id,
            user_id=target_user_id,
            role=role,
            invited_by=actor_user_id,
        )
        self._audit(
            actor_user_id,
            "workspace.member.add",
            workspace_id,
            {"user_id": target_user_id, "role": role},
            workspace_id,
        )
        return member

    def update_role(
        self,
        workspace_id: str,
        *,
        actor_user_id: int,
        target_user_id: int,
        role: str,
        platform_admin: bool = False,
    ) -> WorkspaceMemberRow:
        workspace = self._workspaces.get(workspace_id)
        self._workspaces.assert_team(workspace)
        role = validate_workspace_role(role)
        actor = self._workspaces.require_role(
            workspace_id,
            actor_user_id,
            WORKSPACE_ROLE_ADMIN,
            platform_admin=platform_admin,
        )
        target = self._active_member(workspace_id, target_user_id)
        owner_operation = target.role == WORKSPACE_ROLE_OWNER or role == WORKSPACE_ROLE_OWNER
        if owner_operation and actor is not None and actor.role != WORKSPACE_ROLE_OWNER:
            raise OctopError(
                ErrorCode.WORKSPACE_FORBIDDEN,
                "only an owner can grant or revoke ownership",
            )
        if (
            actor is not None
            and actor.role == WORKSPACE_ROLE_ADMIN
            and (
                target.role in (WORKSPACE_ROLE_OWNER, WORKSPACE_ROLE_ADMIN)
                or role in (WORKSPACE_ROLE_OWNER, WORKSPACE_ROLE_ADMIN)
            )
        ):
            raise OctopError(
                ErrorCode.WORKSPACE_FORBIDDEN,
                "an admin cannot manage owners or other admins",
            )
        if (
            target.role == WORKSPACE_ROLE_OWNER
            and role != WORKSPACE_ROLE_OWNER
            and self._repo.count_active_owners(workspace_id) <= 1
        ):
            raise OctopError(
                ErrorCode.WORKSPACE_LAST_OWNER,
                "the workspace must keep at least one owner",
            )
        updated = self._repo.update_member_role(workspace_id, target_user_id, role)
        if updated is None:
            raise OctopError(ErrorCode.NOT_FOUND, "workspace member not found")
        self._audit(
            actor_user_id,
            "workspace.member.role",
            workspace_id,
            {"user_id": target_user_id, "from": target.role, "to": role},
            workspace_id,
        )
        return updated

    # ----- removal --------------------------------------------------------

    def removal_preview(
        self,
        workspace_id: str,
        *,
        actor_user_id: int,
        target_user_id: int,
        platform_admin: bool = False,
    ) -> dict[str, object]:
        workspace = self._workspaces.get(workspace_id)
        self._workspaces.assert_team(workspace)
        self._workspaces.require_role(
            workspace_id,
            actor_user_id,
            WORKSPACE_ROLE_ADMIN,
            platform_admin=platform_admin,
        )
        target = self._active_member(workspace_id, target_user_id)
        counts = self._repo.removal_counts(workspace_id, target_user_id)
        return {
            "user_id": target.user_id,
            "role": target.role,
            "counts": counts,
            "requires_transfer": any(counts.values()),
        }

    def remove_member(
        self,
        workspace_id: str,
        *,
        actor_user_id: int,
        target_user_id: int,
        transfer_to: int | None = None,
        running_agent_ids: set[str] | None = None,
        platform_admin: bool = False,
    ) -> dict[str, int]:
        workspace = self._workspaces.get(workspace_id)
        self._workspaces.assert_team(workspace)
        actor = self._workspaces.require_role(
            workspace_id,
            actor_user_id,
            WORKSPACE_ROLE_ADMIN,
            platform_admin=platform_admin,
        )
        target = self._active_member(workspace_id, target_user_id)
        if target.user_id == actor_user_id:
            raise OctopError(ErrorCode.WORKSPACE_FORBIDDEN, "leave-workspace is not available yet")
        if (
            target.role in (WORKSPACE_ROLE_OWNER, WORKSPACE_ROLE_ADMIN)
            and actor is not None
            and actor.role != WORKSPACE_ROLE_OWNER
        ):
            raise OctopError(
                ErrorCode.WORKSPACE_FORBIDDEN,
                "an admin cannot remove owners or other admins",
            )
        if (
            target.role == WORKSPACE_ROLE_OWNER
            and self._repo.count_active_owners(workspace_id) <= 1
        ):
            raise OctopError(
                ErrorCode.WORKSPACE_LAST_OWNER,
                "the workspace must keep at least one owner",
            )

        owned_agents = set(self._repo.list_owned_agent_ids(workspace_id, target_user_id))
        running = owned_agents & set(running_agent_ids or ())
        if running:
            raise OctopError(
                ErrorCode.WORKSPACE_AGENT_RUNNING,
                "stop the member's running agents before removing them",
                details={"agent_ids": sorted(running)},
            )

        counts = self._repo.removal_counts(workspace_id, target_user_id)
        has_resources = any(counts.values())
        if has_resources:
            if transfer_to is None or transfer_to == target_user_id:
                raise OctopError(
                    ErrorCode.WORKSPACE_MEMBER_HAS_RESOURCES,
                    "transfer the member's resources before removing them",
                    details={"counts": counts},
                )
            recipient = self._active_member(workspace_id, transfer_to)
            if recipient.role == WORKSPACE_ROLE_VIEWER:
                raise OctopError(
                    ErrorCode.WORKSPACE_FORBIDDEN,
                    "a viewer cannot receive workspace resources",
                )
            conflict = self._repo.agent_name_conflict(workspace_id, target_user_id, transfer_to)
            if conflict is not None:
                raise OctopError(
                    ErrorCode.WORKSPACE_RESOURCE_CONFLICT,
                    "the recipient already owns an agent with this name",
                    details={"name": conflict, "transfer_to": transfer_to},
                )
            self._repo.transfer_owned_resources(workspace_id, target_user_id, transfer_to)

        self._repo.set_member_status(workspace_id, target_user_id, MEMBER_STATUS_REMOVED)
        self._audit(
            actor_user_id,
            "workspace.member.remove",
            workspace_id,
            {
                "user_id": target_user_id,
                "transfer_to": transfer_to,
                "counts": counts,
                "connectors_cleared": bool(counts.get("agents")),
            },
            workspace_id,
        )
        return counts

    # ----- helpers --------------------------------------------------------

    def _active_member(self, workspace_id: str, user_id: int) -> WorkspaceMemberRow:
        member = self._repo.get_member(workspace_id, user_id)
        if member is None or member.status != MEMBER_STATUS_ACTIVE:
            raise OctopError(ErrorCode.NOT_FOUND, "workspace member not found")
        return member

    def _audit(
        self,
        actor_user_id: int,
        action: str,
        target: str,
        payload: dict[str, object] | None,
        workspace_id: str | None,
    ) -> None:
        self._services.audit_repo.write(
            actor=self._workspaces.actor_name(actor_user_id),
            action=action,
            target=target,
            payload=json.dumps(payload, ensure_ascii=False) if payload else None,
            workspace_id=workspace_id,
        )
