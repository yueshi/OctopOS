"""Collaboration workspaces and membership.

P1 surfaces the workspace kernel: personal/team spaces, the four-role
membership matrix, archive/write guards, and the resource-transfer removal
flow. Shared files, invites, workspace memory and the entity center land in
later phases.
"""

from __future__ import annotations

import logging
from typing import Any, Literal, cast

from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel, Field

from octop.api.common.agent import agent_access
from octop.api.deps import current_user, get_server
from octop.infra.db.repos.workspaces import WORKSPACE_ROLE_OWNER
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.workspaces.members import WorkspaceMemberService
from octop.infra.workspaces.service import WorkspaceService

logger = logging.getLogger(__name__)
router = APIRouter()

WorkspaceRole = Literal["owner", "admin", "member", "viewer"]
InviteRole = Literal["admin", "member", "viewer"]


class WorkspaceOut(BaseModel):
    workspace_id: str = Field(description="Public workspace id (ws_u<user> or ws_<ulid>).")
    name: str = Field(description="Display name; empty for personal spaces.")
    kind: Literal["personal", "team"] = Field(description="Personal or team workspace.")
    status: Literal["active", "archived"] = Field(description="Archived spaces are read-only.")
    role: str | None = Field(
        default=None,
        description="Caller's role; null for a platform admin viewing a team space without membership.",
    )
    created_at: int = Field(description="Creation time, unix seconds.")
    updated_at: int = Field(description="Last metadata update, unix seconds.")


class WorkspaceDetail(WorkspaceOut):
    member_count: int = Field(description="Active members.")
    agent_count: int = Field(description="Agents assigned to this workspace.")
    app_count: int = Field(description="MiniApps assigned to this workspace.")


class WorkspaceMemberOut(BaseModel):
    user_id: int = Field(description="Platform user id.")
    username: str = Field(description="Login name.")
    display_name: str | None = Field(default=None, description="Display name, when set.")
    role: str = Field(description="owner | admin | member | viewer")
    status: str = Field(description="active | removed")
    joined_at: int = Field(description="When the member joined, unix seconds.")
    invited_by: int | None = Field(default=None, description="Inviting user id, when known.")


class CreateWorkspaceBody(BaseModel):
    name: str = Field(min_length=1, max_length=80, description="Team workspace name.")


class TransferAgentsBody(BaseModel):
    target_workspace_id: str = Field(description="Team workspace that receives the agents.")
    agent_ids: list[str] = Field(
        min_length=1,
        description="Agents currently assigned to the source workspace.",
    )


class WorkspaceTransferOut(BaseModel):
    moved: int = Field(description="Agents moved.")
    agent_ids: list[str] = Field(description="Moved agent ids.")


class WorkspacePurgeOut(BaseModel):
    threads_detached: int = Field(description="Threads returned to their owners as private.")
    boards_detached: int = Field(description="Shared boards returned to private.")


class UpdateWorkspaceBody(BaseModel):
    name: str = Field(min_length=1, max_length=80, description="New team workspace name.")


class AddWorkspaceMemberBody(BaseModel):
    username: str = Field(min_length=1, description="Existing platform member username.")
    role: InviteRole = Field(
        default="member",
        description="member | viewer | admin. Promoting to owner is a separate step.",
    )


class UpdateMemberRoleBody(BaseModel):
    role: WorkspaceRole = Field(description="New role.")


class RemovalPreviewOut(BaseModel):
    user_id: int = Field(description="Member being removed.")
    role: str = Field(description="Current workspace role.")
    counts: dict[str, int] = Field(
        description="Owned resources: agents, apps, rows, cron_jobs, channels."
    )
    requires_transfer: bool = Field(
        description="True when the member must name a transfer_to recipient."
    )


class SharedThreadOut(BaseModel):
    thread_id: str = Field(description="Thread id.")
    agent_id: str = Field(description="Hosting agent id.")
    agent_name: str = Field(description="Hosting agent display name.")
    owner_user_id: int = Field(description="Thread creator user id.")
    owner_username: str = Field(description="Thread creator username.")
    title: str | None = Field(default=None, description="Thread title, when set.")
    last_active: int = Field(description="Last activity, unix seconds.")
    created_at: int = Field(description="Creation time, unix seconds.")
    shared_by: int | None = Field(default=None, description="User who shared it.")
    shared_at: int | None = Field(default=None, description="When it was shared.")
    can_post: bool = Field(
        default=False,
        description="True when the caller may post turns (member+; viewers are read-only).",
    )
    participant_count: int = Field(
        default=1, description="Active dashboard/CLI sessions bound to this thread."
    )
    unread_count: int = Field(
        default=0, description="Unread assistant replies for the calling user."
    )


def _service(server: Any) -> WorkspaceService:
    return WorkspaceService(server.services)


def _members(server: Any) -> WorkspaceMemberService:
    return WorkspaceMemberService(_service(server))


def _workspace_out(workspace: Any, role: str | None) -> WorkspaceOut:
    return WorkspaceOut(
        workspace_id=workspace.workspace_id,
        name=workspace.name,
        kind=workspace.kind,
        status=workspace.status,
        role=role,
        created_at=workspace.created_at,
        updated_at=workspace.updated_at,
    )


def _workspace_detail(server: Any, workspace: Any, role: str | None) -> WorkspaceDetail:
    base = _workspace_out(workspace, role)
    return WorkspaceDetail(
        **base.model_dump(),
        member_count=len(server.services.workspace_repo.list_members(workspace.workspace_id)),
        agent_count=len(server.services.agent_repo.list_by_workspace(workspace.workspace_id)),
        app_count=len(server.services.light_app_repo.list_by_workspace(workspace.workspace_id)),
    )


def _member_out(server: Any, member: Any) -> WorkspaceMemberOut:
    user = server.services.user_repo.get(member.user_id)
    return WorkspaceMemberOut(
        user_id=member.user_id,
        username=user.username if user is not None else f"user:{member.user_id}",
        display_name=user.display_name if user is not None else None,
        role=member.role,
        status=member.status,
        joined_at=member.joined_at,
        invited_by=member.invited_by,
    )


@router.get("", response_model=list[WorkspaceOut], summary="List visible workspaces")
async def list_workspaces(
    include_personal: Literal["own", "all"] = Query(
        default="own",
        description=(
            "Platform admins only: 'own' lists all team spaces plus their own "
            "personal space; 'all' includes every user's personal space for support."
        ),
    ),
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[WorkspaceOut]:
    """Own personal space plus active team memberships (or all, for admins)."""
    return [
        _workspace_out(workspace, role)
        for workspace, role in _service(server).list_visible(
            user.id,
            platform_admin=user.is_admin,
            all_personal=user.is_admin and include_personal == "all",
        )
    ]


@router.post(
    "",
    status_code=201,
    response_model=WorkspaceDetail,
    summary="Create a team workspace",
)
async def create_workspace(
    body: CreateWorkspaceBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> WorkspaceDetail:
    workspace = _service(server).create_team(user.id, body.name)
    return _workspace_detail(server, workspace, WORKSPACE_ROLE_OWNER)


@router.get(
    "/{workspace_id}",
    response_model=WorkspaceDetail,
    summary="Get a workspace",
)
async def get_workspace(
    workspace_id: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> WorkspaceDetail:
    service = _service(server)
    member = service.require_member(workspace_id, user.id, platform_admin=user.is_admin)
    workspace = service.get(workspace_id)
    return _workspace_detail(server, workspace, member.role if member is not None else None)


@router.patch(
    "/{workspace_id}",
    response_model=WorkspaceOut,
    summary="Rename a team workspace",
)
async def update_workspace(
    workspace_id: str,
    body: UpdateWorkspaceBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> WorkspaceOut:
    workspace = _service(server).rename(
        workspace_id,
        actor_user_id=user.id,
        name=body.name,
        platform_admin=user.is_admin,
    )
    member = _service(server).membership(workspace_id, user.id)
    return _workspace_out(workspace, member.role if member is not None else None)


@router.post(
    "/{workspace_id}/archive",
    response_model=WorkspaceOut,
    summary="Archive a workspace",
    description="Archived spaces are read-only. Membership and ownership changes stay allowed.",
)
async def archive_workspace(
    workspace_id: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> WorkspaceOut:
    workspace = _service(server).archive(
        workspace_id, actor_user_id=user.id, platform_admin=user.is_admin
    )
    member = _service(server).membership(workspace_id, user.id)
    return _workspace_out(workspace, member.role if member is not None else None)


@router.post(
    "/{workspace_id}/restore",
    response_model=WorkspaceOut,
    summary="Restore an archived workspace",
)
async def restore_workspace(
    workspace_id: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> WorkspaceOut:
    workspace = _service(server).restore(
        workspace_id, actor_user_id=user.id, platform_admin=user.is_admin
    )
    member = _service(server).membership(workspace_id, user.id)
    return _workspace_out(workspace, member.role if member is not None else None)


@router.post(
    "/{workspace_id}/agents/transfer",
    response_model=WorkspaceTransferOut,
    summary="Move agents to another workspace",
    description=(
        "Owner/admin of both workspaces. Agents must not be referenced by MiniApps "
        "or shared threads; each agent owner must already be a member of the target."
    ),
)
async def transfer_workspace_agents(
    workspace_id: str,
    body: TransferAgentsBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> WorkspaceTransferOut:
    result = _service(server).transfer_agents(
        workspace_id,
        body.target_workspace_id,
        body.agent_ids,
        actor_user_id=user.id,
        platform_admin=user.is_admin,
    )
    agent_ids = cast("list[str]", result["agent_ids"])
    if server.app_runtime is not None:
        for agent_id in agent_ids:
            try:
                await server.app_runtime.agent_registry.reload(agent_id)
            except Exception:
                logger.exception("failed to reload transferred agent %s", agent_id)
    return WorkspaceTransferOut(moved=int(cast("int", result["moved"])), agent_ids=agent_ids)


@router.delete(
    "/{workspace_id}",
    response_model=WorkspacePurgeOut,
    summary="Permanently delete an archived workspace",
    description=(
        "Owner only. The workspace must be archived and must no longer own agents or "
        "MiniApps. Threads/boards return to private; files, memory, entities, invites, "
        "members and workspace connectors are deleted."
    ),
)
async def purge_workspace(
    workspace_id: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> WorkspacePurgeOut:
    result = _service(server).purge_archived(
        workspace_id,
        actor_user_id=user.id,
        platform_admin=user.is_admin,
    )
    return WorkspacePurgeOut(
        threads_detached=int(cast("int", result["threads_detached"])),
        boards_detached=int(cast("int", result["boards_detached"])),
    )


@router.get(
    "/{workspace_id}/members",
    response_model=list[WorkspaceMemberOut],
    summary="List workspace members",
)
async def list_workspace_members(
    workspace_id: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[WorkspaceMemberOut]:
    members = _members(server).list_members(
        workspace_id, actor_user_id=user.id, platform_admin=user.is_admin
    )
    return [_member_out(server, member) for member in members]


@router.post(
    "/{workspace_id}/members",
    status_code=201,
    response_model=WorkspaceMemberOut,
    summary="Add a workspace member",
    description="Owner/admin only. Admins may add member/viewer; only owners may add admins.",
)
async def add_workspace_member(
    workspace_id: str,
    body: AddWorkspaceMemberBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> WorkspaceMemberOut:
    target = server.services.user_repo.get_member_by_username(body.username)
    if target is None:
        raise OctopError(ErrorCode.NOT_FOUND, "user not found")
    member = _members(server).add_member(
        workspace_id,
        actor_user_id=user.id,
        target_user_id=target.id,
        role=body.role,
        platform_admin=user.is_admin,
    )
    return _member_out(server, member)


@router.patch(
    "/{workspace_id}/members/{user_id}",
    response_model=WorkspaceMemberOut,
    summary="Change a member role",
)
async def update_workspace_member_role(
    workspace_id: str,
    user_id: int,
    body: UpdateMemberRoleBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> WorkspaceMemberOut:
    member = _members(server).update_role(
        workspace_id,
        actor_user_id=user.id,
        target_user_id=user_id,
        role=body.role,
        platform_admin=user.is_admin,
    )
    return _member_out(server, member)


@router.get(
    "/{workspace_id}/members/{user_id}/removal-preview",
    response_model=RemovalPreviewOut,
    summary="Preview member removal",
    description="Counts resources that must be transferred before the member can be removed.",
)
async def preview_workspace_member_removal(
    workspace_id: str,
    user_id: int,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> RemovalPreviewOut:
    preview = _members(server).removal_preview(
        workspace_id,
        actor_user_id=user.id,
        target_user_id=user_id,
        platform_admin=user.is_admin,
    )
    return RemovalPreviewOut(
        user_id=user_id,
        role=str(preview["role"]),
        counts=cast("dict[str, int]", preview["counts"]),
        requires_transfer=bool(preview["requires_transfer"]),
    )


@router.get(
    "/{workspace_id}/threads",
    response_model=list[SharedThreadOut],
    summary="List shared conversations",
    description=(
        "Read-only conversations shared with this workspace. Each row also requires "
        "that the caller can currently access the hosting agent."
    ),
)
async def list_workspace_threads(
    workspace_id: str,
    limit: int = Query(default=100, ge=1, le=200, description="Maximum rows."),
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[SharedThreadOut]:
    workspace = _service(server).get(workspace_id)
    _service(server).require_member(workspace.workspace_id, user.id)
    registry = server.app_runtime.gateway.thread_registry
    member = _service(server).membership(workspace.workspace_id, user.id)
    can_post = bool(user.is_admin) or (
        member is not None and member.role in ("owner", "admin", "member")
    )
    out: list[SharedThreadOut] = []
    for row in registry.list_shared_threads(workspace_id=workspace.workspace_id, limit=limit):
        agent_row = server.services.agent_repo.get(row.agent_id)
        if agent_row is None:
            continue
        if not agent_access(agent_row, user=user, server=server).capabilities:
            continue
        owner = server.services.user_repo.get(row.user_id)
        members = registry.members_for_thread(row.thread_id)
        if members:
            participant_count = len(members)
        else:
            participants = {row.user_id}
            participants.update(
                session.user_id for session in registry.sessions_for_thread(row.thread_id)
            )
            participant_count = len(participants)
        member = registry.member(row.thread_id, user.id)
        session_unread = int(
            server.services.session_repo.unread_count_for_thread_user(row.thread_id, user.id)
        )
        if member is not None:
            unread_count = max(
                server.services.thread_message_repo.count_after(
                    row.thread_id, member.last_read_seq
                ),
                session_unread,
            )
        else:
            unread_count = session_unread
        out.append(
            SharedThreadOut(
                thread_id=row.thread_id,
                agent_id=row.agent_id,
                agent_name=str(agent_row.name),
                owner_user_id=row.user_id,
                owner_username=owner.username if owner is not None else f"user:{row.user_id}",
                title=row.title,
                last_active=row.last_active,
                created_at=row.created_at,
                shared_by=row.shared_by,
                shared_at=row.shared_at,
                can_post=can_post,
                participant_count=participant_count,
                unread_count=unread_count,
            )
        )
    return out


@router.delete(
    "/{workspace_id}/members/{user_id}",
    status_code=204,
    summary="Remove a workspace member",
    description=(
        "Members with owned agents/apps must name transfer_to. Bound cron jobs and "
        "channels are disabled; running agents block the removal."
    ),
)
async def remove_workspace_member(
    workspace_id: str,
    user_id: int,
    transfer_to: int | None = Query(
        default=None, description="Member who receives the removed member's resources."
    ),
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> Response:
    running = {
        row.agent_id
        for row in server.services.agent_repo.list_by_workspace(workspace_id)
        if row.user_id == user_id and str(row.last_state or "").strip().lower() == "running"
    }
    _members(server).remove_member(
        workspace_id,
        actor_user_id=user.id,
        target_user_id=user_id,
        transfer_to=transfer_to,
        running_agent_ids=running,
        platform_admin=user.is_admin,
    )
    return Response(status_code=204)
