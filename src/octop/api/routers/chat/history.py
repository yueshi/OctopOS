"""Dashboard thread list/history REST APIs."""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field

from octop.api.common.agent import (
    agent_is_shared,
    agent_is_workspace_shared,
    require_agent_capability,
)
from octop.api.common.agent_workspace import agent_facing_workspace_dir
from octop.api.common.thread_access import (
    can_post_thread,
    can_read_thread,
    require_thread_post,
    shared_thread_role,
)
from octop.api.deps import current_user, get_server
from octop.api.routers.chat.models import ForkThreadBody, RebindSessionBody, RenameThreadBody
from octop.api.routers.chat.serialize import (
    HISTORY_DEFAULT_LIMIT,
    _backfill_thread_projection,
    _clamp_history_limit,
    _load_projected_thread_messages,
)
from octop.i18n import tr
from octop.infra.agents.security.hitl_session import parse_hitl_session_policy
from octop.infra.agents.threads.artifact import thread_artifacts_payload
from octop.infra.agents.threads.context_breakdown import SEGMENT_KEYS, compute_context_breakdown
from octop.infra.agents.threads.fork import fork_dashboard_thread
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.gateway.hitl.coordinator import pending_hitl_payload
from octop.infra.gateway.threads import ThreadRegistry, thread_row_has_messages
from octop.infra.history.service import HistoryArchive
from octop.infra.history.trajectory.service import TrajectoryService
from octop.infra.notifications import create_notification
from octop.infra.utils.locale import resolve_request_locale, resolve_user_locale
from octop.infra.workspaces.access import AgentCapability

router = APIRouter()
logger = logging.getLogger(__name__)


def _agent_is_busy(server: Any, agent_id: str) -> bool:
    checker = getattr(server.app_runtime.agent_registry, "is_agent_active", None)
    return callable(checker) and checker(agent_id) is True


def _hitl_policy_payload(row: Any) -> dict[str, Any]:
    return parse_hitl_session_policy(getattr(row, "hitl_policy", None)).to_dict()


def _history_migration_payload(server: Any, *, agent_id: str, user_id: int) -> dict[str, Any]:
    repo = server.services.thread_message_repo
    summary = repo.migration_summary(
        agent_id=agent_id,
        user_id=user_id,
    )
    queue = server.app_runtime.gateway.history_backfill
    processing = any(
        queue.contains(thread_id)
        for thread_id in repo.migration_active_thread_ids(agent_id=agent_id, user_id=user_id)
    )
    agent_busy = _agent_is_busy(server, agent_id)
    return {
        "remaining": summary.remaining,
        "pending": summary.pending,
        "queued": summary.queued,
        "running": summary.running,
        "failed": summary.failed,
        "processing": processing,
        "agent_busy": agent_busy,
        "can_start": (
            not isinstance(getattr(server.app_runtime, "history_archive", None), HistoryArchive)
            and summary.remaining > 0
            and queue.available_slots > 0
            and not agent_busy
        ),
    }


def _effective_user_id(user: Any, as_user: int | None) -> int:
    return as_user if as_user is not None else user.id


def _is_platform_admin(user: Any, as_user: int | None) -> bool:
    return bool(getattr(user, "is_admin", False)) and as_user is None


def _load_thread(server: Any, agent_id: str, thread_id: str) -> Any:
    row = server.app_runtime.gateway.thread_registry.get_thread(thread_id)
    if row is None or row.agent_id != agent_id:
        raise OctopError(ErrorCode.AGENT_NOT_FOUND, f"thread {thread_id!r} not found")
    return row


def _thread_message_head(server: Any, thread_id: str) -> int:
    repo = getattr(getattr(server, "services", None), "thread_message_repo", None)
    return repo.head(thread_id) if repo is not None else 0


def _thread_role_for(server: Any, row: Any, user_id: int) -> str:
    if row.user_id == user_id:
        return "owner"
    return shared_thread_role(server, row, user_id) or "member"


def _join_thread_member(
    server: Any,
    row: Any,
    user_id: int,
    *,
    mark_read: bool = True,
) -> None:
    head = _thread_message_head(server, row.thread_id) if mark_read else None
    server.app_runtime.gateway.thread_registry.upsert_member(
        row.thread_id,
        user_id,
        role=_thread_role_for(server, row, user_id),
        last_read_seq=head,
    )


def _member_unread(server: Any, thread_id: str, user_id: int) -> int | None:
    registry = server.app_runtime.gateway.thread_registry
    member = registry.member(thread_id, user_id)
    if member is None:
        return None
    repo = getattr(getattr(server, "services", None), "thread_message_repo", None)
    if repo is None:
        return 0
    return int(repo.count_after(thread_id, member.last_read_seq))


def _require_thread(
    server: Any,
    agent_id: str,
    thread_id: str,
    user: Any,
    as_user: int | None,
    *,
    capability: AgentCapability = AgentCapability.USE,
    allow_shared_post: bool = False,
) -> Any:
    """Owner-only guard for thread mutations and private reads.

    ``allow_shared_post`` lets an active workspace member rebind into a shared
    thread; rename/delete/share/export stay creator-only.
    """
    require_agent_capability(agent_id, capability, user=user, as_user=as_user, server=server)
    row = _load_thread(server, agent_id, thread_id)
    effective_uid = _effective_user_id(user, as_user)
    if row.user_id != effective_uid:
        if not allow_shared_post:
            raise OctopError(ErrorCode.FORBIDDEN, "thread not owned by user")
        require_thread_post(
            server,
            row,
            effective_uid,
            platform_admin=_is_platform_admin(user, as_user),
        )
    return row


def _require_thread_read(
    server: Any,
    agent_id: str,
    thread_id: str,
    user: Any,
    as_user: int | None,
    *,
    capability: AgentCapability = AgentCapability.READ_CONTENT,
) -> tuple[Any, bool]:
    """Return ``(row, shared)``; shared transcripts need a live workspace seat."""
    require_agent_capability(agent_id, capability, user=user, as_user=as_user, server=server)
    row = _load_thread(server, agent_id, thread_id)
    effective_uid = _effective_user_id(user, as_user)
    if row.user_id == effective_uid:
        return row, False
    if not can_read_thread(
        server,
        row,
        effective_uid,
        platform_admin=_is_platform_admin(user, as_user),
    ):
        raise OctopError(ErrorCode.FORBIDDEN, "thread not shared with this user")
    return row, True


def _thread_channel_chat_type(session_key: str) -> str:
    parts = str(session_key or "").split(":", 3)
    return parts[3] if len(parts) == 4 and parts[3] else "dm"


@router.get("/agents/{agent_id}/threads", summary="List threads")
async def list_threads(
    agent_id: str,
    limit: int = 50,
    as_user: int | None = None,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[dict[str, Any]]:
    """List conversation threads for an agent, including which thread is active for this user.

    ``turn_active`` is true while a turn is still streaming; ``awaiting_user``
    is true when the thread is paused on a HITL approval or question.
    """
    require_agent_capability(
        agent_id, AgentCapability.READ_CONTENT, user=user, as_user=as_user, server=server
    )
    thread_registry = server.app_runtime.gateway.thread_registry
    effective_uid = as_user if as_user is not None else user.id
    platform_admin = _is_platform_admin(user, as_user)
    rows = thread_registry.list_threads(agent_id=agent_id, user_id=effective_uid, limit=limit)
    # P3b: members see workspace-shared threads for this agent in the same
    # sidebar, so opening one from the shared page does not bounce back.
    agent_row = server.services.agent_repo.get(agent_id) if server.services is not None else None
    workspace_id = str(getattr(agent_row, "workspace_id", "") or "")
    if workspace_id and server.services is not None:
        from octop.infra.workspaces.service import WorkspaceService  # noqa: PLC0415

        if WorkspaceService(server.services).membership(workspace_id, effective_uid) is not None:
            by_id = {r.thread_id: r for r in rows}
            for shared_row in thread_registry.list_shared_threads(
                workspace_id=workspace_id, limit=limit
            ):
                if shared_row.agent_id == agent_id:
                    by_id.setdefault(shared_row.thread_id, shared_row)
            rows = sorted(
                by_id.values(),
                key=lambda r: (
                    r.pinned,
                    r.last_active if r.last_active > 0 else r.created_at,
                    r.thread_id,
                ),
                reverse=True,
            )[:limit]
    bound = thread_registry.get_bound_thread_id(
        ThreadRegistry.dashboard_key(agent_id=agent_id, user_id=effective_uid)
    )
    workspace_dir = agent_facing_workspace_dir(server, agent_id)
    hub = server.app_runtime.gateway.ws_hub
    awaiting_ids = server.app_runtime.gateway.processor.hitl_coordinator.store.pending_thread_ids(
        agent_id=agent_id, user_id=effective_uid
    )
    owner_ids = {r.user_id for r in rows if r.user_id != effective_uid}
    owner_names: dict[int, str] = {}
    if server.services is not None:
        for owner_id in owner_ids:
            owner = server.services.user_repo.get(owner_id)
            if owner is not None:
                owner_names[owner_id] = owner.username
    rows_out: list[dict[str, Any]] = []
    for r in rows:
        is_shared_row = r.user_id != effective_uid
        members = thread_registry.members_for_thread(r.thread_id)
        if members:
            participant_count = len(members)
        else:
            participants = {r.user_id}
            participants.update(
                session.user_id for session in thread_registry.sessions_for_thread(r.thread_id)
            )
            participant_count = len(participants)
        member_unread = _member_unread(server, r.thread_id, effective_uid)
        session_unread = int(thread_registry.unread_count_for_thread(r.thread_id, effective_uid))
        unread_count = (
            max(member_unread, session_unread) if member_unread is not None else session_unread
        )
        rows_out.append(
            {
                "thread_id": r.thread_id,
                "title": r.title,
                "channel_type": r.channel_type,
                "channel_chat_type": _thread_channel_chat_type(r.session_key),
                # The list is visible to every workspace member; keep the
                # creator's private session key/artifacts out of it. The
                # single-thread history endpoint does the same for shared rows.
                "session_key": None if is_shared_row else r.session_key,
                "last_active": r.last_active,
                "created_at": r.created_at,
                "is_active": r.thread_id == bound,
                "has_messages": thread_row_has_messages(r),
                "pinned": r.pinned,
                "model_ref": r.model_ref,
                "reasoning_mode": r.reasoning_mode,
                "reasoning_effort": r.reasoning_effort,
                "conversation_mode": "craft" if is_shared_row else (r.conversation_mode or "craft"),
                "pending_plan_path": None if is_shared_row else r.pending_plan_path,
                "hitl_policy": (
                    parse_hitl_session_policy(None).to_dict()
                    if is_shared_row
                    else _hitl_policy_payload(r)
                ),
                "shared": r.visibility == "workspace",
                "workspace_id": r.workspace_id,
                "owner_user_id": r.user_id,
                "owner_username": owner_names.get(r.user_id),
                "can_post": can_post_thread(
                    server,
                    r,
                    effective_uid,
                    platform_admin=platform_admin,
                ),
                "unread_count": unread_count,
                "participant_count": participant_count,
                "turn_active": hub.is_turn_active(r.thread_id),
                "awaiting_user": r.thread_id in awaiting_ids,
                **thread_artifacts_payload(
                    () if is_shared_row else r.artifacts,
                    workspace_dir,
                    default_agent_id=agent_id,
                ),
            }
        )
    return rows_out


@router.get(
    "/agents/{agent_id}/history-migration/status",
    summary="Legacy history migration status",
)
async def get_history_migration_status(
    agent_id: str,
    as_user: int | None = None,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    """Report old conversations awaiting the v10 dashboard history projection."""
    require_agent_capability(
        agent_id, AgentCapability.READ_SYSTEM, user=user, as_user=as_user, server=server
    )
    effective_uid = as_user if as_user is not None else user.id
    return _history_migration_payload(server, agent_id=agent_id, user_id=effective_uid)


@router.post(
    "/agents/{agent_id}/history-migration/start",
    summary="Start legacy history migration",
)
async def start_history_migration(
    agent_id: str,
    as_user: int | None = None,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    """Queue a bounded batch; the gateway decodes exactly one checkpoint at a time."""
    require_agent_capability(
        agent_id, AgentCapability.WRITE_SYSTEM, user=user, as_user=as_user, server=server
    )
    # Fail before changing persisted states when this agent is not actually available.
    server.app_runtime.agent_registry.get_agent(agent_id)
    effective_uid = as_user if as_user is not None else user.id
    if isinstance(
        getattr(server.app_runtime, "history_archive", None), HistoryArchive
    ) or _agent_is_busy(server, agent_id):
        return {
            **_history_migration_payload(server, agent_id=agent_id, user_id=effective_uid),
            "accepted": 0,
        }
    queue = server.app_runtime.gateway.history_backfill
    repo = server.services.thread_message_repo
    candidate_limit = queue.available_slots + queue.active_jobs
    candidates = repo.migration_candidates(
        agent_id=agent_id,
        user_id=effective_uid,
        limit=candidate_limit,
    )
    accepted = 0
    for candidate in candidates:
        if queue.contains(candidate.thread_id):
            continue

        async def _work(thread_id: str = candidate.thread_id) -> None:
            await _backfill_thread_projection(
                server,
                agent_id,
                thread_id,
                user=user,
            )

        if not queue.enqueue(candidate.thread_id, _work):
            break
        if candidate.status != "running":
            repo.mark_projection(candidate.thread_id, "queued")
        accepted += 1
    return {
        **_history_migration_payload(server, agent_id=agent_id, user_id=effective_uid),
        "accepted": accepted,
    }


@router.post("/agents/{agent_id}/threads", status_code=201, summary="New thread")
async def create_thread(
    agent_id: str,
    as_user: int | None = None,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    """Start a new conversation (/new equivalent for dashboard)."""
    require_agent_capability(
        agent_id, AgentCapability.USE, user=user, as_user=as_user, server=server
    )
    effective_uid = as_user if as_user is not None else user.id
    sk = ThreadRegistry.dashboard_key(agent_id=agent_id, user_id=effective_uid)
    tid = await server.app_runtime.gateway.thread_registry.reset(
        agent_id=agent_id,
        user_id=effective_uid,
        channel_type=ThreadRegistry.CHANNEL_DASHBOARD,
        channel_subject_id=str(effective_uid),
    )
    return {"thread_id": tid, "session_key": sk}


def _parse_csv_query(raw: str | None) -> list[str] | None:
    if raw is None:
        return None
    if not raw.strip():
        return []
    return [part.strip() for part in raw.split(",") if part.strip()]


@router.get(
    "/agents/{agent_id}/threads/{thread_id}/context-usage",
    summary="Context window usage breakdown",
)
async def get_thread_context_usage(
    agent_id: str,
    thread_id: str,
    max_tokens: int = 128_000,
    input_tokens: int | None = None,
    mcp_servers: str | None = None,
    skills: str | None = None,
    as_user: int | None = None,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    """Return persisted context-window usage for a thread (octop-harness snapshot)."""
    _require_thread(
        server, agent_id, thread_id, user, as_user, capability=AgentCapability.READ_CONTENT
    )
    registry = server.app_runtime.agent_registry
    effective_max = registry.resolve_context_max_tokens(agent_id, fallback=max_tokens)
    breakdown = await compute_context_breakdown(
        registry,
        agent_id=agent_id,
        thread_id=thread_id,
        max_tokens=effective_max,
        input_tokens=input_tokens,
        mcp_servers=_parse_csv_query(mcp_servers),
        skills=_parse_csv_query(skills),
        usage_repo=server.services.usage_repo,
    )
    return {
        "max_tokens": breakdown.max_tokens,
        "used_tokens": breakdown.used_tokens,
        "decision_saved": breakdown.decision_saved,
        "segments": [
            {"key": key, "tokens": breakdown.segments.get(key, 0)}
            for key in SEGMENT_KEYS
            if breakdown.segments.get(key, 0) > 0
        ],
    }


@router.get("/agents/{agent_id}/threads/{thread_id}/history", summary="Thread history")
async def get_thread_history(
    agent_id: str,
    thread_id: str,
    limit: int = HISTORY_DEFAULT_LIMIT,
    offset: int = 0,
    cursor: str | None = None,
    as_user: int | None = None,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    """Return recent messages for a thread, including tool calls and thinking blocks.

    ``turn_active`` reports whether a turn is still streaming server-side, so a
    client that reloaded (or navigated away) can re-subscribe over the chat
    WebSocket instead of inferring liveness from the message list.
    """
    row, shared = _require_thread_read(server, agent_id, thread_id, user, as_user)
    page_limit = _clamp_history_limit(limit)
    page_offset = max(0, offset)
    from langchain_core.messages import messages_from_dict  # noqa: PLC0415

    from octop.api.routers.chat.serialize import (  # noqa: PLC0415
        _enrich_history_tool_media,
        _sanitize_shared_history,
        _serialize_history_message,
    )
    from octop.infra.history.reader import read_page  # noqa: PLC0415

    archive = getattr(server.app_runtime, "history_archive", None)
    next_cursor = None
    if isinstance(archive, HistoryArchive):
        page = await read_page(
            archive,
            server.app_runtime.agent_registry,
            agent_id,
            thread_id,
            limit=page_limit,
            offset=page_offset,
            cursor=cursor,
        )
        has_more, next_cursor = page["has_more"], page["next_cursor"]
        messages = []
        for message in messages_from_dict(page["messages"]):
            item = _serialize_history_message(message, user=user)
            if item is None:
                raise ValueError("An archived history message could not be rendered")
            messages.append(item)
        messages = _enrich_history_tool_media(messages, agent_id=agent_id)
        history_loading = False
        projection_status = "ready"
    else:
        projection_repo = server.services.thread_message_repo
        projection_status = projection_repo.projection_status(thread_id)
        history_loading = projection_status != "ready"
        if history_loading:

            async def _work() -> None:
                await _backfill_thread_projection(
                    server,
                    agent_id,
                    thread_id,
                    user=user,
                )

            accepted = (
                False
                if _agent_is_busy(server, agent_id)
                else server.app_runtime.gateway.history_backfill.enqueue(thread_id, _work)
            )
            if accepted and projection_status not in ("queued", "running"):
                projection_repo.mark_projection(thread_id, "queued")
            messages = []
            has_more = False
            projection_status = (
                projection_status
                if accepted and projection_status in ("queued", "running")
                else "queued"
                if accepted
                else "pending"
            )
        else:
            messages, has_more = _load_projected_thread_messages(
                server,
                agent_id,
                thread_id,
                page_limit,
                offset=page_offset,
                user=user,
            )
    effective_uid = as_user if as_user is not None else user.id
    hitl_store = server.app_runtime.gateway.processor.hitl_coordinator.store
    hitl_pending = pending_hitl_payload(
        hitl_store,
        thread_id=thread_id,
        agent_id=agent_id,
        user_id=effective_uid,
    )
    if shared and hitl_pending is None:
        # Workspace owner/admin (and platform admins) may approve a pause the
        # member started; keep the card visible to them.
        approver = _is_platform_admin(user, as_user) or shared_thread_role(
            server, row, effective_uid
        ) in {"owner", "admin"}
        if approver:
            hitl_pending = pending_hitl_payload(
                hitl_store,
                thread_id=thread_id,
                agent_id=agent_id,
                user_id=None,
            )
    if shared:
        pending_ids = (
            {str(hitl_pending.get("pending_id") or "")} if isinstance(hitl_pending, dict) else set()
        )
        messages = _sanitize_shared_history(
            messages,
            keep_hitl_pending_ids={pid for pid in pending_ids if pid},
        )
    if hitl_pending and as_user is None and server.services is not None:
        # The pause itself lives in the harness store; mirror it into the
        # durable notification inbox so a reload does not lose the prompt.
        pending_id = str(hitl_pending.get("pending_id") or "")
        if pending_id:
            try:
                agent_row = server.services.agent_repo.get(agent_id)
                raw_name = getattr(agent_row, "name", None) if agent_row is not None else None
                agent_name = (
                    str(raw_name) if isinstance(raw_name, str) and raw_name.strip() else agent_id
                )
                locale = resolve_user_locale(
                    user_repo=server.services.user_repo,
                    user_id=user.id,
                )
                await create_notification(
                    server.services.notification_repo,
                    user_id=user.id,
                    kind="approval",
                    title=tr("notifications.hitl.title", locale),
                    body=tr("notifications.hitl.body", locale, name=agent_name),
                    path=f"/chat/{agent_id}/{thread_id}",
                    dedupe_key=f"approval:{pending_id}",
                )
            except Exception:  # noqa: BLE001 - history must still render
                logger.warning("failed to persist HITL notification", exc_info=True)
    workspace_dir = agent_facing_workspace_dir(server, agent_id)
    return {
        "thread_id": thread_id,
        "messages": messages,
        "has_more": has_more,
        "limit": page_limit,
        "offset": page_offset,
        "next_cursor": next_cursor,
        "history_loading": history_loading,
        "history_status": projection_status,
        "history_retry_after_ms": 1500 if history_loading else 0,
        "turn_active": server.app_runtime.gateway.ws_hub.is_turn_active(thread_id),
        "hitl_pending": hitl_pending,
        "shared": shared,
        "owner_user_id": row.user_id,
        "workspace_id": row.workspace_id if shared else None,
        **thread_artifacts_payload(
            () if shared else row.artifacts,
            workspace_dir,
            default_agent_id=agent_id,
        ),
        "conversation_mode": "craft" if shared else (row.conversation_mode or "craft"),
        "pending_plan_path": None if shared else row.pending_plan_path,
        "hitl_policy": (
            parse_hitl_session_policy(None).to_dict() if shared else _hitl_policy_payload(row)
        ),
    }


@router.post(
    "/agents/{agent_id}/threads/{thread_id}/read",
    status_code=204,
    summary="Mark thread read",
)
async def mark_thread_read(
    agent_id: str,
    thread_id: str,
    as_user: int | None = None,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> None:
    """Clear this member's unread marker for a thread."""
    row, _shared = _require_thread_read(server, agent_id, thread_id, user, as_user)
    effective_uid = as_user if as_user is not None else user.id
    _join_thread_member(server, row, effective_uid, mark_read=True)
    server.app_runtime.gateway.thread_registry.mark_thread_read(thread_id, user_id=effective_uid)


@router.post(
    "/agents/{agent_id}/threads/{thread_id}/fork",
    status_code=201,
    summary="Fork thread from an assistant message",
)
async def fork_thread(
    agent_id: str,
    thread_id: str,
    body: ForkThreadBody,
    request: Request,
    as_user: int | None = None,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    """Create a new dashboard thread with history through *message_id*.

    The original thread is left unchanged. History includes the selected
    assistant reply so the user can continue from that point.
    """
    if not (body.message_id or "").strip() and body.assistant_turns_from_end is None:
        raise OctopError(
            ErrorCode.SLASH_BAD_ARGS,
            "message_id or assistant_turns_from_end is required",
        )
    row, shared = _require_thread_read(
        server, agent_id, thread_id, user, as_user, capability=AgentCapability.USE
    )
    effective_uid = _effective_user_id(user, as_user)
    if shared:
        from octop.infra.workspaces.service import WorkspaceService  # noqa: PLC0415

        member = WorkspaceService(server.services).membership(str(row.workspace_id), effective_uid)
        if member is None or member.role == "viewer":
            raise OctopError(
                ErrorCode.FORBIDDEN,
                "viewers cannot fork a shared thread",
            )
    harness = server.app_runtime.agent_registry.get_agent(agent_id)
    return await fork_dashboard_thread(
        thread_registry=server.app_runtime.gateway.thread_registry,
        harness=harness,
        source=row,
        user_id=effective_uid,
        message_id=body.message_id,
        content=body.content,
        assistant_turns_from_end=body.assistant_turns_from_end,
        locale=resolve_request_locale(request),
        thread_message_repo=server.services.thread_message_repo,
        history_archive=getattr(server.app_runtime, "history_archive", None),
        shared_read=shared,
    )


@router.patch("/agents/{agent_id}/session", summary="Rebind dashboard session")
async def rebind_session(
    agent_id: str,
    body: RebindSessionBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    """Point the user's dashboard session at an existing thread."""
    row = _require_thread(
        server,
        agent_id,
        body.thread_id,
        user,
        as_user=None,
        allow_shared_post=True,
    )
    sk = ThreadRegistry.dashboard_key(agent_id=agent_id, user_id=user.id)
    await server.app_runtime.gateway.thread_registry.rebind(
        session_key=sk, thread_id=body.thread_id, agent_id=agent_id
    )
    _join_thread_member(server, row, user.id, mark_read=True)
    return {"session_key": sk, "thread_id": body.thread_id}


@router.get(
    "/agents/{agent_id}/threads/{thread_id}/history/export",
    summary="Export unrendered conversation history",
    description="Read-only JSON export of legacy and versioned messages with archive turn status.",
)
async def export_history(
    thread_id: str,
    agent_id: str,
    as_user: int | None = None,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> Any:
    from fastapi.responses import JSONResponse  # noqa: PLC0415

    from octop.infra.history.reader import export_messages  # noqa: PLC0415

    _require_thread(
        server, agent_id, thread_id, user, as_user, capability=AgentCapability.READ_CONTENT
    )
    archive = getattr(server.app_runtime, "history_archive", None)
    if not isinstance(archive, HistoryArchive):
        raise OctopError(ErrorCode.NOT_FOUND, "Versioned history is not enabled")

    messages = await export_messages(
        archive, server.app_runtime.agent_registry, agent_id, thread_id
    )
    return JSONResponse(
        {
            "format": "octop-history-v2",
            "thread_id": thread_id,
            "messages": messages,
            "latest_turn": await asyncio.to_thread(archive.store.turn, thread_id),
        },
        headers={"Content-Disposition": 'attachment; filename="history.json"'},
    )


class ShareThreadBody(BaseModel):
    workspace_id: str | None = Field(
        default=None,
        description=(
            "Target team workspace. Defaults to the agent's workspace; the caller "
            "must be an active member either way."
        ),
    )


@router.post(
    "/agents/{agent_id}/threads/{thread_id}/share",
    summary="Share a thread read-only with a workspace",
)
async def share_thread(
    agent_id: str,
    thread_id: str,
    body: ShareThreadBody,
    as_user: int | None = None,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    """Publish the caller's dashboard/CLI thread to a team workspace.

    Private threads stay private until their creator shares them. Every shared
    reader still needs access to the hosting agent and an active workspace seat.
    """
    row = _require_thread(server, agent_id, thread_id, user, as_user)
    if row.channel_type not in (ThreadRegistry.CHANNEL_DASHBOARD, ThreadRegistry.CHANNEL_CLI):
        raise OctopError(
            ErrorCode.FORBIDDEN,
            "only dashboard/CLI threads can be shared with a workspace",
        )
    agent_row = server.services.agent_repo.get(agent_id)
    if agent_row is None:
        raise OctopError(ErrorCode.AGENT_NOT_FOUND, f"agent {agent_id!r} not found")
    target = (body.workspace_id or "").strip() or str(agent_row.workspace_id or "")
    if not target:
        raise OctopError(ErrorCode.WORKSPACE_NOT_FOUND, "workspace_id is required")
    from octop.infra.workspaces.service import WorkspaceService  # noqa: PLC0415

    service = WorkspaceService(server.services)
    workspace = service.get(target)
    service.assert_team(workspace)
    service.assert_writable(workspace)
    effective_uid = _effective_user_id(user, as_user)
    service.require_member(target, effective_uid)
    platform_shared = agent_is_shared(agent_row)
    home_shared = agent_is_workspace_shared(agent_row) and agent_row.workspace_id == target
    if not (platform_shared or home_shared):
        raise OctopError(
            ErrorCode.FORBIDDEN,
            "the hosting agent is not shared with this workspace",
        )
    registry = server.app_runtime.gateway.thread_registry
    if not registry.share_thread(thread_id, workspace_id=target, shared_by=effective_uid):
        raise OctopError(ErrorCode.AGENT_NOT_FOUND, f"thread {thread_id!r} not found")
    updated = registry.get_thread(thread_id)
    if updated is not None:
        _join_thread_member(server, updated, effective_uid, mark_read=True)
    audit_user = server.services.user_repo.get(effective_uid)
    actor = audit_user.username if audit_user is not None else f"user:{effective_uid}"
    server.services.audit_repo.write(
        actor=actor,
        action="thread.share",
        target=thread_id,
        payload=json.dumps({"workspace_id": target}, ensure_ascii=False),
        workspace_id=target,
    )
    return {
        "thread_id": thread_id,
        "workspace_id": target,
        "visibility": "workspace",
        "shared_by": effective_uid,
        "shared_at": updated.shared_at if updated is not None else None,
    }


@router.delete(
    "/agents/{agent_id}/threads/{thread_id}/share",
    status_code=204,
    summary="Stop sharing a thread",
)
async def unshare_thread(
    agent_id: str,
    thread_id: str,
    as_user: int | None = None,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> Response:
    """Return the thread to private; audience fields stay for auditing."""
    row = _require_thread(server, agent_id, thread_id, user, as_user)
    registry = server.app_runtime.gateway.thread_registry
    registry.unshare_thread(thread_id)
    if row.workspace_id and server.services is not None:
        audit_user = server.services.user_repo.get(_effective_user_id(user, as_user))
        actor = (
            audit_user.username
            if audit_user is not None
            else f"user:{_effective_user_id(user, as_user)}"
        )
        server.services.audit_repo.write(
            actor=actor,
            action="thread.unshare",
            target=thread_id,
            payload=None,
            workspace_id=row.workspace_id,
        )
    return Response(status_code=204)


@router.patch("/agents/{agent_id}/threads/{thread_id}", summary="Update thread")
async def patch_thread(
    agent_id: str,
    thread_id: str,
    body: RenameThreadBody,
    as_user: int | None = None,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    """Update sidebar metadata or sticky composer settings for a thread."""
    row = _require_thread(server, agent_id, thread_id, user, as_user)
    composer_fields = {
        "model_ref",
        "reasoning_mode",
        "reasoning_effort",
        "conversation_mode",
        "hitl_policy",
    }
    if (
        body.title is None
        and body.pinned is None
        and not body.model_fields_set.intersection(composer_fields)
    ):
        return {
            "thread_id": thread_id,
            "title": row.title,
            "pinned": row.pinned,
            "model_ref": row.model_ref,
            "reasoning_mode": row.reasoning_mode,
            "reasoning_effort": row.reasoning_effort,
            "conversation_mode": row.conversation_mode or "craft",
            "pending_plan_path": row.pending_plan_path,
            "hitl_policy": _hitl_policy_payload(row),
        }
    registry = server.app_runtime.gateway.thread_registry
    if body.title is not None:
        registry.update_title(thread_id, body.title)
    if body.pinned is not None:
        registry.set_pinned(thread_id, body.pinned)
    model_ref: str | None | object = ...
    reasoning_mode: str | None | object = ...
    reasoning_effort: str | None | object = ...
    conversation_mode: str | None | object = ...
    pending_plan_path: str | None | object = ...
    if "model_ref" in body.model_fields_set:
        model_ref = (body.model_ref or "").strip() or None
        if (
            model_ref is not None
            and not server.app_runtime.agent_registry.providers.is_model_ref_usable(model_ref)
        ):
            raise OctopError(
                ErrorCode.SLASH_BAD_ARGS,
                "model_ref must reference an enabled model",
            )
    if "reasoning_mode" in body.model_fields_set:
        reasoning_mode = body.reasoning_mode
    if "reasoning_effort" in body.model_fields_set:
        reasoning_effort = (body.reasoning_effort or "").strip().lower() or None
    if "conversation_mode" in body.model_fields_set:
        conversation_mode = body.conversation_mode or "craft"
    if "hitl_policy" in body.model_fields_set:
        policy = parse_hitl_session_policy(
            body.hitl_policy.model_dump() if body.hitl_policy is not None else None
        )
        server.app_runtime.gateway.processor.hitl_coordinator.session_policies.set(
            thread_id,
            policy,
        )
    registry.update_composer(
        thread_id,
        model_ref=model_ref,
        reasoning_mode=reasoning_mode,
        reasoning_effort=reasoning_effort,
        conversation_mode=conversation_mode,
        pending_plan_path=pending_plan_path,
    )
    updated = registry.get_thread(thread_id)
    assert updated is not None
    return {
        "thread_id": thread_id,
        "title": updated.title,
        "pinned": updated.pinned,
        "model_ref": updated.model_ref,
        "reasoning_mode": updated.reasoning_mode,
        "reasoning_effort": updated.reasoning_effort,
        "conversation_mode": updated.conversation_mode or "craft",
        "pending_plan_path": updated.pending_plan_path,
        "hitl_policy": _hitl_policy_payload(updated),
    }


@router.delete("/agents/{agent_id}/threads/{thread_id}", status_code=204, summary="Delete thread")
async def delete_thread(
    agent_id: str,
    thread_id: str,
    as_user: int | None = None,
    compact: bool | None = Query(default=None),
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> Response:
    """Remove a conversation thread, its checkpoint data, and its metadata.

    Checkpoint deletion runs first. ``CHECKPOINT_DELETE_FAILED`` leaves
    the thread row in place so the caller can retry, instead of dropping
    the only handle to data that is still on disk.

    ``compact=true`` rebuilds the SQLite file before the response returns,
    so the file can shrink immediately. The expert pauses while that runs.
    ``compact=false`` only deletes the rows and compacts later, once the
    expert is idle. Omitting ``compact`` keeps the previous empty 204.
    """
    _require_thread(server, agent_id, thread_id, user, as_user)
    registry = server.app_runtime.agent_registry
    await registry.delete_thread_checkpoint(agent_id, thread_id)
    server.app_runtime.gateway.thread_registry.delete_thread(thread_id)
    runtime = getattr(server, "app_runtime", None)
    trajectory = getattr(runtime, "trajectory_service", None) if runtime is not None else None
    if isinstance(trajectory, TrajectoryService):
        try:
            trajectory.delete_for_thread(thread_id)
        except Exception:
            logger.exception("trajectory cascade delete failed thread=%s", thread_id)
    if compact is None:
        return Response(status_code=204)
    compacted = False
    scheduled = False
    if compact:
        compact_now = getattr(registry, "compact_agent_database", None)
        if callable(compact_now):
            compacted = bool(await compact_now(agent_id))
        scheduled = not compacted
    else:
        schedule = getattr(registry, "schedule_store_reclaim", None)
        if callable(schedule):
            schedule(agent_id)
            scheduled = True
    return JSONResponse({"compacted": compacted, "scheduled": scheduled})
