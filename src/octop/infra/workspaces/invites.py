"""Workspace invite links: create, revoke, accept.

Only a SHA-256 hash of the bearer token is stored. An invite is a one-time (or
bounded) path into a team workspace; archived spaces and guests are rejected.
"""

from __future__ import annotations

import hashlib
import json
import secrets
import time

from octop.infra.db.repos.workspace_invites import (
    INVITE_STATUS_ACTIVE,
    WorkspaceInviteRow,
)
from octop.infra.db.repos.workspaces import (
    MEMBER_STATUS_ACTIVE,
    WORKSPACE_ROLE_ADMIN,
    WORKSPACE_ROLE_OWNER,
    WORKSPACE_ROLE_RANK,
    WORKSPACE_ROLES,
    WorkspaceMemberRow,
    WorkspaceRow,
)
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.workspaces.service import WorkspaceService

MAX_INVITE_USES = 1000
MAX_INVITE_LIFETIME_SECONDS = 365 * 24 * 60 * 60
_INVITE_ROLES = frozenset({"admin", "member", "viewer"})


def hash_invite_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


class WorkspaceInviteService:
    def __init__(self, workspaces: WorkspaceService) -> None:
        self._workspaces = workspaces
        self._services = workspaces.services

    def create(
        self,
        workspace_id: str,
        *,
        actor_user_id: int,
        role: str = "member",
        expires_in_seconds: int | None = None,
        max_uses: int = 1,
        platform_admin: bool = False,
    ) -> tuple[WorkspaceInviteRow, str]:
        workspace = self._workspaces.get(workspace_id)
        self._workspaces.assert_team(workspace)
        self._workspaces.assert_writable(workspace)
        role = self._validate_invite_role(role)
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
                ErrorCode.WORKSPACE_INVITE_FORBIDDEN,
                "only an owner can invite another admin",
            )
        if max_uses < 1 or max_uses > MAX_INVITE_USES:
            raise OctopError(
                ErrorCode.WORKSPACE_INVITE_INVALID,
                f"max_uses must be between 1 and {MAX_INVITE_USES}",
            )
        if expires_in_seconds is not None and expires_in_seconds < 0:
            raise OctopError(ErrorCode.WORKSPACE_INVITE_INVALID, "expiry must be positive")
        now = int(time.time())
        expires_at = None
        if expires_in_seconds:
            expires_at = now + min(expires_in_seconds, MAX_INVITE_LIFETIME_SECONDS)
        token = secrets.token_urlsafe(32)
        row = self._services.workspace_invite_repo.create(
            workspace_id=workspace_id,
            token_hash=hash_invite_token(token),
            role=role,
            created_by=actor_user_id,
            expires_at=expires_at,
            max_uses=max_uses,
        )
        self._audit(
            actor_user_id,
            "workspace.invite.create",
            workspace_id,
            {"invite_id": row.invite_id, "role": role, "max_uses": max_uses},
        )
        return row, token

    def list(
        self,
        workspace_id: str,
        *,
        actor_user_id: int,
        platform_admin: bool = False,
    ) -> list[WorkspaceInviteRow]:
        self._workspaces.require_role(
            workspace_id,
            actor_user_id,
            WORKSPACE_ROLE_ADMIN,
            platform_admin=platform_admin,
        )
        return self._services.workspace_invite_repo.list_for_workspace(workspace_id)

    def revoke(
        self,
        workspace_id: str,
        invite_id: str,
        *,
        actor_user_id: int,
        platform_admin: bool = False,
    ) -> WorkspaceInviteRow:
        self._workspaces.require_role(
            workspace_id,
            actor_user_id,
            WORKSPACE_ROLE_ADMIN,
            platform_admin=platform_admin,
        )
        existing = self._services.workspace_invite_repo.get(invite_id)
        if existing is None or existing.workspace_id != workspace_id:
            raise OctopError(ErrorCode.WORKSPACE_INVITE_INVALID, "invite not found")
        updated = self._services.workspace_invite_repo.revoke(invite_id)
        if updated is None:
            raise OctopError(ErrorCode.WORKSPACE_INVITE_INVALID, "invite not found")
        self._audit(
            actor_user_id,
            "workspace.invite.revoke",
            workspace_id,
            {"invite_id": invite_id},
        )
        return updated

    def accept(self, token: str, *, user_id: int) -> tuple[WorkspaceRow, WorkspaceMemberRow]:
        cleaned = (token or "").strip()
        if not cleaned:
            raise OctopError(ErrorCode.WORKSPACE_INVITE_INVALID, "invite token required")
        invite = self._services.workspace_invite_repo.get_by_hash(hash_invite_token(cleaned))
        if invite is None:
            raise OctopError(ErrorCode.WORKSPACE_INVITE_INVALID, "invite not found")
        now = int(time.time())
        if (
            invite.status != INVITE_STATUS_ACTIVE
            or invite.used_count >= invite.max_uses
            or (invite.expires_at is not None and invite.expires_at <= now)
        ):
            raise OctopError(ErrorCode.WORKSPACE_INVITE_EXPIRED, "invite expired or exhausted")
        workspace = self._workspaces.get(invite.workspace_id)
        self._workspaces.assert_team(workspace)
        if workspace.status == "archived":
            raise OctopError(ErrorCode.WORKSPACE_ARCHIVED, "workspace is archived and read-only")
        user = self._services.user_repo.get(user_id)
        if user is None or user.disabled:
            raise OctopError(ErrorCode.WORKSPACE_INVITE_FORBIDDEN, "user is not active")
        if str(user.kind or "member") != "member":
            raise OctopError(
                ErrorCode.WORKSPACE_INVITE_FORBIDDEN,
                "guests cannot join a workspace",
            )
        existing = self._services.workspace_repo.get_member(invite.workspace_id, user_id)
        effective_role = invite.role
        if (
            existing is not None
            and existing.status == MEMBER_STATUS_ACTIVE
            and WORKSPACE_ROLE_RANK.get(existing.role, 0)
            > WORKSPACE_ROLE_RANK.get(effective_role, 0)
        ):
            effective_role = existing.role
        with self._services.db.transaction() as conn:
            if not self._services.workspace_invite_repo.consume_conn(
                conn, invite.invite_id, now=now
            ):
                raise OctopError(
                    ErrorCode.WORKSPACE_INVITE_EXPIRED,
                    "invite expired or exhausted",
                )
            self._services.workspace_repo.upsert_member_conn(
                conn,
                workspace_id=invite.workspace_id,
                user_id=user_id,
                role=effective_role,
                invited_by=invite.created_by,
            )
        member = self._services.workspace_repo.get_member(invite.workspace_id, user_id)
        if member is None:
            raise OctopError(ErrorCode.INTERNAL_ERROR, "workspace membership missing")
        self._audit(
            user_id,
            "workspace.invite.accept",
            invite.workspace_id,
            {"invite_id": invite.invite_id, "role": effective_role},
        )
        return workspace, member

    @staticmethod
    def _validate_invite_role(role: str) -> str:
        if role not in _INVITE_ROLES or role not in WORKSPACE_ROLES:
            raise OctopError(
                ErrorCode.WORKSPACE_ROLE_INVALID,
                "invites may only grant admin, member or viewer",
            )
        if role == WORKSPACE_ROLE_OWNER:
            raise OctopError(
                ErrorCode.WORKSPACE_ROLE_INVALID, "ownership cannot be granted by invite"
            )
        return role

    def _audit(
        self,
        actor_user_id: int,
        action: str,
        workspace_id: str,
        payload: dict[str, object],
    ) -> None:
        user = self._services.user_repo.get(actor_user_id)
        self._services.audit_repo.write(
            actor=user.username if user is not None else f"user:{actor_user_id}",
            action=action,
            target=workspace_id,
            payload=json.dumps(payload, ensure_ascii=False),
            workspace_id=workspace_id,
        )


__all__ = [
    "MAX_INVITE_LIFETIME_SECONDS",
    "MAX_INVITE_USES",
    "WorkspaceInviteService",
    "hash_invite_token",
]
