"""Workspace invite links: create/revoke (owner/admin) and accept (member)."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field

from octop.api.deps import current_user, get_server
from octop.infra.db.repos.workspace_invites import WorkspaceInviteRow
from octop.infra.workspaces.invites import WorkspaceInviteService
from octop.infra.workspaces.service import WorkspaceService

router = APIRouter()

InviteRole = Literal["admin", "member", "viewer"]


class CreateWorkspaceInviteBody(BaseModel):
    role: InviteRole = Field(default="member", description="admin | member | viewer.")
    expires_in_seconds: int | None = Field(
        default=None,
        ge=0,
        description="Link lifetime; omit for no expiry. Capped at one year.",
    )
    max_uses: int = Field(default=1, ge=1, le=1000, description="Maximum redemptions.")


class WorkspaceInviteOut(BaseModel):
    invite_id: str
    workspace_id: str
    role: str
    created_by: int
    expires_at: int | None
    max_uses: int
    used_count: int
    status: str
    created_at: int
    updated_at: int


class CreatedWorkspaceInviteOut(WorkspaceInviteOut):
    token: str = Field(description="Plaintext invite token. Shown once; only its hash is stored.")


class AcceptWorkspaceInviteOut(BaseModel):
    workspace_id: str
    name: str
    role: str


def _service(server: Any) -> WorkspaceInviteService:
    return WorkspaceInviteService(WorkspaceService(server.services))


def _invite_out(row: WorkspaceInviteRow) -> WorkspaceInviteOut:
    return WorkspaceInviteOut(
        invite_id=row.invite_id,
        workspace_id=row.workspace_id,
        role=row.role,
        created_by=row.created_by,
        expires_at=row.expires_at,
        max_uses=row.max_uses,
        used_count=row.used_count,
        status=row.status,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


@router.post(
    "/workspaces/{workspace_id}/invites",
    status_code=201,
    response_model=CreatedWorkspaceInviteOut,
    summary="Create a workspace invite link",
    description=(
        "Owner/admin only. Admins may invite member/viewer; only owners may "
        "invite another admin. The plaintext token is returned once."
    ),
)
async def create_workspace_invite(
    workspace_id: str,
    body: CreateWorkspaceInviteBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> CreatedWorkspaceInviteOut:
    row, token = _service(server).create(
        workspace_id,
        actor_user_id=user.id,
        role=body.role,
        expires_in_seconds=body.expires_in_seconds,
        max_uses=body.max_uses,
        platform_admin=user.is_admin,
    )
    return CreatedWorkspaceInviteOut(**_invite_out(row).model_dump(), token=token)


@router.get(
    "/workspaces/{workspace_id}/invites",
    response_model=list[WorkspaceInviteOut],
    summary="List workspace invite links",
)
async def list_workspace_invites(
    workspace_id: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[WorkspaceInviteOut]:
    rows = _service(server).list(workspace_id, actor_user_id=user.id, platform_admin=user.is_admin)
    return [_invite_out(row) for row in rows]


@router.delete(
    "/workspaces/{workspace_id}/invites/{invite_id}",
    status_code=204,
    summary="Revoke a workspace invite link",
)
async def revoke_workspace_invite(
    workspace_id: str,
    invite_id: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> Response:
    _service(server).revoke(
        workspace_id,
        invite_id,
        actor_user_id=user.id,
        platform_admin=user.is_admin,
    )
    return Response(status_code=204)


@router.post(
    "/workspace-invites/{token}/accept",
    response_model=AcceptWorkspaceInviteOut,
    summary="Accept a workspace invite",
    description=(
        "Redeems the token for the authenticated member. Archived workspaces, "
        "disabled accounts, guests and exhausted/expired links are rejected."
    ),
)
async def accept_workspace_invite(
    token: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> AcceptWorkspaceInviteOut:
    workspace, member = _service(server).accept(token, user_id=user.id)
    return AcceptWorkspaceInviteOut(
        workspace_id=workspace.workspace_id,
        name=workspace.name,
        role=member.role,
    )
