"""Workspace lifecycle: personal spaces, team spaces, roles and write guards.

P1 keeps the platform audience model unchanged: ``agents.is_shared`` plus any
user-group grants still decide platform-level visibility. Workspace membership
is a separate collaboration boundary; it never widens a group-restricted expert.
"""

from __future__ import annotations

import json
import shutil
from collections.abc import Sequence

from octop.infra.db.repos.workspaces import (
    MEMBER_STATUS_ACTIVE,
    WORKSPACE_KIND_TEAM,
    WORKSPACE_ROLE_ADMIN,
    WORKSPACE_ROLE_MEMBER,
    WORKSPACE_ROLE_OWNER,
    WORKSPACE_ROLE_RANK,
    WORKSPACE_ROLE_VIEWER,
    WORKSPACE_ROLES,
    WORKSPACE_STATUS_ACTIVE,
    WORKSPACE_STATUS_ARCHIVED,
    WorkspaceMemberRow,
    WorkspaceRepo,
    WorkspaceRow,
    new_team_workspace_id,
    personal_workspace_id,
)
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError

TEAM_WORKSPACE_LIMIT = 20
MAX_WORKSPACE_NAME_LENGTH = 80


def validate_workspace_name(name: str | None) -> str:
    text = " ".join((name or "").split())
    if not text or len(text) > MAX_WORKSPACE_NAME_LENGTH:
        raise OctopError(
            ErrorCode.WORKSPACE_NAME_INVALID,
            f"workspace name must be 1–{MAX_WORKSPACE_NAME_LENGTH} characters",
        )
    return text


def validate_workspace_role(role: str) -> str:
    if role not in WORKSPACE_ROLES:
        raise OctopError(ErrorCode.WORKSPACE_ROLE_INVALID, f"unknown role {role!r}")
    return role


class WorkspaceService:
    """Read and manage collaboration workspaces.

    ``platform_admin`` on read/manage helpers is an explicit override for
    platform administrators. It is never inferred from a workspace role and
    never passed for workspace admins (they are ordinary members with the
    ``admin`` role).
    """

    def __init__(self, services: SharedServices) -> None:
        self._services = services
        self._repo = services.workspace_repo

    @property
    def services(self) -> SharedServices:
        return self._services

    # ----- read -----------------------------------------------------------

    def get(self, workspace_id: str) -> WorkspaceRow:
        row = self._repo.get(workspace_id)
        if row is None:
            raise OctopError(ErrorCode.WORKSPACE_NOT_FOUND, "workspace not found")
        return row

    def ensure_personal_workspace(self, user_id: int) -> WorkspaceRow | None:
        return self._repo.ensure_personal_workspace(user_id)

    def personal_workspace_id(self, user_id: int) -> str:
        return personal_workspace_id(user_id)

    def list_visible(
        self,
        user_id: int,
        *,
        platform_admin: bool = False,
        all_personal: bool = False,
    ) -> Sequence[tuple[WorkspaceRow, str | None]]:
        """List workspaces for the switcher.

        Platform admins see all team spaces plus their **own** personal space
        by default; other users' personal spaces are private compatibility
        scopes, not collaboration targets. ``all_personal=True`` is the
        explicit support/audit escape hatch.
        """
        if platform_admin:
            if all_personal:
                return [(row, None) for row in self._repo.list_all()]
            own = personal_workspace_id(user_id)
            return [
                (row, WORKSPACE_ROLE_OWNER if row.workspace_id == own else None)
                for row in self._repo.list_all()
                if row.kind == WORKSPACE_KIND_TEAM or row.workspace_id == own
            ]
        # Repair paths that created a member without the personal-space hook
        # (old backups, direct SQL) before the next boot repairs it.
        self._repo.ensure_personal_workspace(user_id)
        return self._repo.list_for_user(user_id)

    def membership(self, workspace_id: str, user_id: int) -> WorkspaceMemberRow | None:
        member = self._repo.get_member(workspace_id, user_id)
        if member is None or member.status != MEMBER_STATUS_ACTIVE:
            return None
        return member

    def require_member(
        self,
        workspace_id: str,
        user_id: int,
        *,
        platform_admin: bool = False,
    ) -> WorkspaceMemberRow | None:
        """Return the active membership; platform admins get ``None`` (override)."""
        self.get(workspace_id)
        if platform_admin:
            return None
        member = self.membership(workspace_id, user_id)
        if member is None:
            raise OctopError(
                ErrorCode.WORKSPACE_FORBIDDEN,
                "not an active member of this workspace",
            )
        return member

    def require_role(
        self,
        workspace_id: str,
        user_id: int,
        minimum: str,
        *,
        platform_admin: bool = False,
    ) -> WorkspaceMemberRow | None:
        """Require at least ``minimum`` (owner > admin > member > viewer)."""
        if minimum not in WORKSPACE_ROLES:
            raise OctopError(ErrorCode.WORKSPACE_ROLE_INVALID, f"unknown role {minimum!r}")
        member = self.require_member(workspace_id, user_id, platform_admin=platform_admin)
        if member is None:
            return None
        if WORKSPACE_ROLE_RANK[member.role] < WORKSPACE_ROLE_RANK[minimum]:
            raise OctopError(
                ErrorCode.WORKSPACE_FORBIDDEN,
                f"workspace role {member.role!r} cannot perform this action",
            )
        return member

    # ----- lifecycle ------------------------------------------------------

    def create_team(self, creator_user_id: int, name: str) -> WorkspaceRow:
        creator = self._services.user_repo.get(creator_user_id)
        if creator is None or str(creator.kind or "member") != "member":
            raise OctopError(ErrorCode.WORKSPACE_FORBIDDEN, "member not found")
        if creator.disabled:
            raise OctopError(ErrorCode.WORKSPACE_FORBIDDEN, "user is disabled")
        clean_name = validate_workspace_name(name)
        # Every member has a personal space; create it here as well so the
        # first team creation cannot leave the creator without one.
        self._repo.ensure_personal_workspace(creator_user_id)
        if self._repo.count_team_workspaces_for_user(creator_user_id) >= TEAM_WORKSPACE_LIMIT:
            raise OctopError(
                ErrorCode.WORKSPACE_LIMIT_EXCEEDED,
                f"at most {TEAM_WORKSPACE_LIMIT} team workspaces per user",
                details={"limit": TEAM_WORKSPACE_LIMIT},
            )
        workspace = self._repo.create(
            workspace_id=new_team_workspace_id(),
            name=clean_name,
            kind=WORKSPACE_KIND_TEAM,
            created_by_user_id=creator_user_id,
        )
        try:
            self._repo.upsert_member(
                workspace_id=workspace.workspace_id,
                user_id=creator_user_id,
                role=WORKSPACE_ROLE_OWNER,
            )
        except Exception:
            self._repo.delete(workspace.workspace_id)
            raise
        self._audit(
            creator_user_id,
            "workspace.create",
            workspace.workspace_id,
            {"name": clean_name},
            workspace.workspace_id,
        )
        return workspace

    def rename(
        self,
        workspace_id: str,
        *,
        actor_user_id: int,
        name: str,
        platform_admin: bool = False,
    ) -> WorkspaceRow:
        workspace = self.get(workspace_id)
        self.assert_team(workspace)
        self.require_role(
            workspace_id,
            actor_user_id,
            WORKSPACE_ROLE_ADMIN,
            platform_admin=platform_admin,
        )
        clean_name = validate_workspace_name(name)
        updated = self._repo.update(workspace_id, name=clean_name)
        assert updated is not None
        self._audit(
            actor_user_id,
            "workspace.rename",
            workspace_id,
            {"name": clean_name},
            workspace_id,
        )
        return updated

    def archive(
        self,
        workspace_id: str,
        *,
        actor_user_id: int,
        platform_admin: bool = False,
    ) -> WorkspaceRow:
        workspace = self.get(workspace_id)
        self.assert_team(workspace)
        self.require_role(
            workspace_id,
            actor_user_id,
            WORKSPACE_ROLE_ADMIN,
            platform_admin=platform_admin,
        )
        updated = self._repo.update(workspace_id, status=WORKSPACE_STATUS_ARCHIVED)
        assert updated is not None
        self._audit(actor_user_id, "workspace.archive", workspace_id, None, workspace_id)
        return updated

    def restore(
        self,
        workspace_id: str,
        *,
        actor_user_id: int,
        platform_admin: bool = False,
    ) -> WorkspaceRow:
        workspace = self.get(workspace_id)
        self.assert_team(workspace)
        self.require_role(
            workspace_id,
            actor_user_id,
            WORKSPACE_ROLE_ADMIN,
            platform_admin=platform_admin,
        )
        updated = self._repo.update(workspace_id, status=WORKSPACE_STATUS_ACTIVE)
        assert updated is not None
        self._audit(actor_user_id, "workspace.restore", workspace_id, None, workspace_id)
        return updated

    def transfer_agents(
        self,
        workspace_id: str,
        target_workspace_id: str,
        agent_ids: Sequence[str],
        *,
        actor_user_id: int,
        platform_admin: bool = False,
    ) -> dict[str, object]:
        """Move agents to another team workspace the actor manages.

        The source may be archived (drain before purge); the target must be
        active. Every moved agent's owner must be an active target member, and
        shared threads or MiniApps that reference a moving agent block the
        transfer so they are not silently broken.
        """
        source = self.get(workspace_id)
        target = self.get(target_workspace_id)
        self.assert_team(source)
        self.assert_team(target)
        if source.workspace_id == target.workspace_id:
            raise OctopError(
                ErrorCode.WORKSPACE_OP_UNSUPPORTED,
                "source and target workspaces are the same",
            )
        self.assert_writable(target)
        self.require_role(
            workspace_id,
            actor_user_id,
            WORKSPACE_ROLE_ADMIN,
            platform_admin=platform_admin,
        )
        self.require_role(
            target_workspace_id,
            actor_user_id,
            WORKSPACE_ROLE_ADMIN,
            platform_admin=platform_admin,
        )
        wanted = list(dict.fromkeys(agent_ids))
        if not wanted:
            raise OctopError(ErrorCode.WORKSPACE_OP_UNSUPPORTED, "agent_ids is required")
        by_id = {
            row.agent_id: row for row in self._services.agent_repo.list_by_workspace(workspace_id)
        }
        missing = sorted(set(wanted) - set(by_id))
        if missing:
            raise OctopError(
                ErrorCode.NOT_FOUND,
                "agent not found in the source workspace",
                details={"agent_ids": missing},
            )
        from octop.infra.agents.teams.service import is_team_agent

        for agent_id in wanted:
            agent = by_id[agent_id]
            if agent.user_id is None or is_team_agent(agent):
                raise OctopError(
                    ErrorCode.WORKSPACE_FORBIDDEN,
                    "team/shared agents cannot be transferred between workspaces",
                    details={"agent_id": agent_id},
                )
            if str(agent.last_state or "").strip().lower() == "running":
                raise OctopError(
                    ErrorCode.WORKSPACE_AGENT_RUNNING,
                    "stop the agent before transferring it",
                    details={"agent_id": agent_id},
                )
            if self.membership(target_workspace_id, agent.user_id) is None:
                raise OctopError(
                    ErrorCode.WORKSPACE_FORBIDDEN,
                    "the agent owner must be a member of the target workspace",
                    details={"agent_id": agent_id, "user_id": agent.user_id},
                )
        blocking_apps = sorted(
            app.app_id
            for app in self._services.light_app_repo.list_by_workspace(workspace_id)
            if app.agent_id in set(wanted)
        )
        if blocking_apps:
            raise OctopError(
                ErrorCode.WORKSPACE_RESOURCE_CONFLICT,
                "MiniApps reference these agents; delete or move them first",
                details={"app_ids": blocking_apps},
            )
        blocking_threads = sorted(
            thread.thread_id
            for thread in self._services.thread_repo.list_by_workspace(workspace_id)
            if thread.visibility != "private" and thread.agent_id in set(wanted)
        )
        if blocking_threads:
            raise OctopError(
                ErrorCode.WORKSPACE_RESOURCE_CONFLICT,
                "shared threads reference these agents; unshare them first",
                details={"thread_ids": blocking_threads},
            )
        moved = self._repo.transfer_agents(
            workspace_id,
            target_workspace_id,
            wanted,
        )
        if moved != len(wanted):
            raise OctopError(
                ErrorCode.WORKSPACE_RESOURCE_CONFLICT,
                "some agents changed workspace during the transfer",
            )
        self._audit(
            actor_user_id,
            "workspace.agent.transfer",
            workspace_id,
            {"target_workspace_id": target_workspace_id, "agent_ids": wanted},
            workspace_id,
        )
        return {"moved": moved, "agent_ids": wanted}

    def purge_archived(
        self,
        workspace_id: str,
        *,
        actor_user_id: int,
        platform_admin: bool = False,
    ) -> dict[str, object]:
        """Physically delete an archived, empty team workspace.

        Agents and MiniApps must be migrated/deleted first. Threads and shared
        boards are returned to their owners as private rows; files, memory,
        ontology/entities, invites, members and workspace connectors cascade.
        """
        workspace = self.get(workspace_id)
        self.assert_team(workspace)
        if workspace.status != WORKSPACE_STATUS_ARCHIVED:
            raise OctopError(
                ErrorCode.WORKSPACE_ARCHIVED,
                "archive the workspace before deleting it",
            )
        self.require_role(
            workspace_id,
            actor_user_id,
            WORKSPACE_ROLE_OWNER,
            platform_admin=platform_admin,
        )
        agents = self._services.agent_repo.list_by_workspace(workspace_id)
        apps = self._services.light_app_repo.list_by_workspace(workspace_id)
        if agents or apps:
            raise OctopError(
                ErrorCode.WORKSPACE_NOT_EMPTY,
                "workspace still owns agents or MiniApps",
                details={"agents": len(agents), "apps": len(apps)},
            )
        threads = self._services.thread_repo.detach_workspace(workspace_id)
        boards = self._services.light_app_board_repo.detach_workspace(workspace_id)
        self._repo.delete(workspace_id)
        shutil.rmtree(
            self._services.paths.shared_workspaces_dir / workspace_id,
            ignore_errors=True,
        )
        self._audit(
            actor_user_id,
            "workspace.purge",
            workspace_id,
            {"threads_detached": threads, "boards_detached": boards},
            None,
        )
        return {"threads_detached": threads, "boards_detached": boards}

    def assert_team(self, workspace: WorkspaceRow) -> None:
        if workspace.kind != WORKSPACE_KIND_TEAM:
            raise OctopError(
                ErrorCode.WORKSPACE_PERSONAL_IMMUTABLE,
                "personal workspaces do not support collaboration features",
            )

    def assert_writable(self, workspace: WorkspaceRow | str) -> WorkspaceRow:
        """Reject content writes to archived workspaces (read-only gate)."""
        row = self.get(workspace) if isinstance(workspace, str) else workspace
        if row.status == WORKSPACE_STATUS_ARCHIVED:
            raise OctopError(ErrorCode.WORKSPACE_ARCHIVED, "workspace is archived and read-only")
        return row

    def resolve_agent_creation_workspace(
        self,
        user_id: int,
        workspace_id: str | None,
        *,
        is_shared: bool = False,
    ) -> str | None:
        """Resolve and authorize the target workspace for a new agent.

        ``None`` means the caller's personal space. Team viewers cannot create,
        team spaces cannot combine with platform-level sharing, personal spaces
        must belong to the caller, and archived spaces are read-only.
        """
        if workspace_id is None:
            personal = self.ensure_personal_workspace(user_id)
            return personal.workspace_id if personal is not None else None
        workspace = self.get(workspace_id)
        self.assert_writable(workspace)
        member = self.require_member(workspace_id, user_id)
        if workspace.kind == WORKSPACE_KIND_TEAM:
            if member is not None and member.role == WORKSPACE_ROLE_VIEWER:
                raise OctopError(
                    ErrorCode.WORKSPACE_FORBIDDEN,
                    "viewers cannot create agents",
                )
            if is_shared:
                raise OctopError(
                    ErrorCode.TEAM_NOT_SHAREABLE,
                    "team workspaces do not support platform-level sharing",
                )
        elif workspace_id != self.personal_workspace_id(user_id):
            raise OctopError(
                ErrorCode.WORKSPACE_FORBIDDEN,
                "cannot create an agent in another user's personal workspace",
            )
        return workspace_id

    # ----- user lifecycle guards -----------------------------------------

    def assert_user_removable(self, user_id: int) -> None:
        """Refuse deleting a user who is the last owner of a team workspace."""
        for workspace, role in self._repo.list_for_user(user_id):
            if (
                workspace.kind == WORKSPACE_KIND_TEAM
                and role == WORKSPACE_ROLE_OWNER
                and self._repo.count_active_owners(workspace.workspace_id) <= 1
            ):
                raise OctopError(
                    ErrorCode.WORKSPACE_LAST_OWNER,
                    "transfer ownership of the workspace before deleting this user",
                    details={"workspace_id": workspace.workspace_id},
                )

    def remove_personal_workspace(self, user_id: int) -> None:
        self._repo.delete_personal_workspace(user_id)

    # ----- helpers --------------------------------------------------------

    def actor_name(self, user_id: int) -> str:
        row = self._services.user_repo.get(user_id)
        return row.username if row is not None else f"user:{user_id}"

    def _audit(
        self,
        actor_user_id: int,
        action: str,
        target: str,
        payload: dict[str, object] | None,
        workspace_id: str | None,
    ) -> None:
        self._services.audit_repo.write(
            actor=self.actor_name(actor_user_id),
            action=action,
            target=target,
            payload=json.dumps(payload, ensure_ascii=False) if payload else None,
            workspace_id=workspace_id,
        )

    @property
    def repo(self) -> WorkspaceRepo:
        return self._repo

    # Convenience aliases used by callers that only need role constants.
    ROLE_OWNER = WORKSPACE_ROLE_OWNER
    ROLE_ADMIN = WORKSPACE_ROLE_ADMIN
    ROLE_MEMBER = WORKSPACE_ROLE_MEMBER
