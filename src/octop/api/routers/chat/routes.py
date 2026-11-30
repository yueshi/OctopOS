"""Dashboard chat helpers: polish prompt and HITL resume (SSE)."""

from __future__ import annotations

import json
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse

from octop.api.common.agent import assert_agent_access
from octop.api.common.thread_access import shared_thread_role
from octop.api.deps import current_user, get_server
from octop.api.routers.chat.models import HitlResumeBody, PolishBody
from octop.api.routers.chat.sse import format_sse
from octop.i18n.domains.stream import format_stream_error
from octop.infra.agents.experts.catalog import (
    default_welcome_payload,
    display_task_examples_for_agent,
    parse_task_examples,
    read_workspace_manifest_data,
    welcome_payload_from_manifest_data,
    welcome_payload_has_content,
)
from octop.infra.agents.settings.profile import welcome_from_row
from octop.infra.agents.teams import is_team_agent
from octop.infra.agents.teams.welcome import team_host_welcome_payload
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.gateway.hitl.coordinator import (
    HitlChannelCoordinator,
    HitlStreamContext,
    decision_rejection_reason,
)
from octop.infra.gateway.hitl.format import format_hitl_card, normalize_hitl_request
from octop.infra.gateway.hitl.store import HitlPendingRecord
from octop.infra.gateway.threads import ThreadRegistry
from octop.infra.utils.llm_text import ainvoke_text
from octop.infra.utils.locale import normalize_locale, resolve_request_locale
from octop.infra.workspaces.access import AgentCapability

router = APIRouter()
logger = logging.getLogger(__name__)

_POLISH_SYSTEM_PROMPT = (
    "You are a prompt editor, not an assistant that answers questions.\n"
    "The user message is a DRAFT PROMPT they will later send to another AI. "
    "Your only job is to rewrite that draft so another AI can understand it more "
    "clearly — improve clarity, specificity, structure, and actionable detail.\n"
    "Hard rules:\n"
    "- Do NOT answer the draft, solve the task, or provide the requested content.\n"
    "- Do NOT add explanations, greetings, or meta commentary.\n"
    "- Preserve the user's original intent and language (e.g. keep Chinese if the "
    "draft is Chinese).\n"
    "- Output ONLY the rewritten prompt text — no preamble, labels, quotes, "
    "thinking blocks, or XML tags."
)


@router.get("/agents/{agent_id}/chat/welcome", summary="Chat welcome quick cards")
async def get_chat_welcome(
    agent_id: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    """Welcome copy for the empty chat screen.

    Resolution order:
    1. Agent row ``welcome_message`` (instance-owned; set at create/edit).
    2. Agent workspace ``.octop/manifest.json`` (seeded at create; quick cards + fallback copy).
    3. Default quick cards (``general-assistant`` or a small built-in set).

    Team hosts keep the team intro and show members' own quick cards — the host
    is not turned into cards.
    """
    assert_agent_access(server, agent_id, user, capability=AgentCapability.USE)
    assert server.app_runtime is not None
    registry = server.app_runtime.agent_registry
    catalog = server.expert_catalog
    row = registry.get_row(agent_id)
    if is_team_agent(row):
        team_payload = await team_host_welcome_payload(row, registry, catalog)
        return {**team_payload, "task_examples": None}

    workspace = registry.workspace_for_agent(agent_id)
    payload: dict[str, Any] | None = None
    parsed_examples = None
    if workspace is not None:
        manifest = await read_workspace_manifest_data(workspace)
        if manifest is not None:
            welcome = welcome_payload_from_manifest_data(manifest)
            if welcome_payload_has_content(welcome):
                payload = welcome
            parsed_examples = parse_task_examples(manifest)

    if payload is None:
        payload = default_welcome_payload(catalog)

    db_welcome = welcome_from_row(row) if row is not None else None
    if db_welcome is not None:
        payload = {**payload, "welcome_message": {"zh": db_welcome, "en": db_welcome}}
    task_examples = display_task_examples_for_agent(
        parsed=parsed_examples,
        catalog=catalog,
        row=row,
    )
    return {**payload, "task_examples": task_examples}


async def iter_dashboard_hitl_resume_sse(
    *,
    server: Any,
    processor: Any,
    hitl_coordinator: HitlChannelCoordinator,
    agent_id: str,
    thread_id: str,
    user_id: int,
    decisions: list[dict[str, Any]],
    pending: HitlPendingRecord | None,
    session_key: str,
    channel_type: str,
    locale: str,
    is_disconnected: Callable[[], Awaitable[bool]],
    policy: dict[str, Any] | None = None,
) -> AsyncIterator[str]:
    """Stream dashboard HITL resume chunks and persist any nested ``hitl_required``.

    Follow-up interrupts during resume must land in the pending store so history
    reload / refresh can reinject the approval card (same as the initial turn).
    """
    rejected = any(isinstance(d, dict) and d.get("type") == "reject" for d in decisions)
    decision_status: Literal["approved", "rejected"] = "rejected" if rejected else "approved"
    if pending is not None and pending.resume_agent_id:
        from octop.i18n.domains.slash import tr as slash_tr  # noqa: PLC0415

        teams = getattr(processor, "teams", None)
        deliver = getattr(teams, "deliver_member_hitl", None) if teams is not None else None
        handed = hitl_coordinator.hand_member_pause(
            pending,
            decisions,
            deliver=deliver if callable(deliver) else None,
            rejected=rejected,
        )
        if handed:
            await processor.record_hitl_decision(
                thread_id=thread_id,
                record=pending,
                decisions=decisions,
                status=decision_status,
                policy=policy,
            )
            # The member job keeps streaming on the room socket. A normal
            # ``done`` makes the dashboard reload history immediately, which
            # drops the live member answer before fan-in has saved it.
            yield format_sse(
                "chunk",
                {"type": "done", "team_member_continuing": True},
            )
            return
        yield format_sse(
            "chunk",
            {"type": "error", "message": slash_tr("hitl.expired", normalize_locale(locale))},
        )
        return
    hitl_ctx = HitlStreamContext(
        thread_id=thread_id,
        agent_id=agent_id,
        user_id=user_id,
        session_key=session_key,
        channel_type=channel_type,
    )
    disconnected = False
    followup_pause = False
    followup_record: HitlPendingRecord | None = None
    im_origin = not ThreadRegistry.is_virtual_channel(channel_type)
    answer_parts: list[str] = []
    # Clear the in-memory pause before the (possibly long) resume stream so
    # history reload cannot reinject the same card while the turn continues.
    if pending is not None:
        hitl_coordinator.store.mark_resolved(
            pending.pending_id,
            decision_status,
        )
        await processor.record_hitl_decision(
            thread_id=thread_id,
            record=pending,
            decisions=decisions,
            status=decision_status,
            policy=policy,
        )
    try:
        async for chunk in processor.iter_hitl_resume_chunks(
            agent_id=agent_id,
            thread_id=thread_id,
            user_id=user_id,
            decisions=decisions,
        ):
            if not disconnected:
                disconnected = await is_disconnected()
            if isinstance(chunk, dict):
                ctype = chunk.get("type")
                if ctype == "tool_call_chunk":
                    # Text before a tool call is lead-in narration; only what
                    # follows the last tool call is the user-visible answer.
                    answer_parts.clear()
                elif ctype == "token":
                    content = chunk.get("content")
                    if isinstance(content, str) and content:
                        answer_parts.append(content)
                elif ctype == "hitl_required":
                    followup_pause = True
                    request_payload = chunk.get("request")
                    if isinstance(request_payload, dict):
                        request_payload = normalize_hitl_request(request_payload)
                        followup_record = hitl_coordinator.register_from_request(
                            request_payload, ctx=hitl_ctx
                        )
                        request_payload["pending_id"] = followup_record.pending_id
                        chunk["request"] = request_payload
            if not disconnected:
                yield format_sse("chunk", chunk)
        # A new approval card is still pending. Draining now would start a
        # turn that expires that card. Keep the queue until a resume finishes
        # without another pause. A plain ``done`` would also make the
        # dashboard flush locally queued messages and reload history.
        if followup_pause:
            if not disconnected:
                yield format_sse("chunk", {"type": "done", "hitl_paused": True})
            if im_origin and followup_record is not None:
                loc = normalize_locale(locale)
                from octop.i18n.domains.slash import tr as slash_tr  # noqa: PLC0415

                await processor.deliver_resumed_reply_to_origin(
                    agent_id=agent_id,
                    session_key=session_key,
                    channel_type=channel_type,
                    text=(
                        f"{slash_tr('hitl.followup_pending', loc)}\n\n"
                        f"{format_hitl_card(followup_record.action_requests, pending_id=followup_record.pending_id, locale=loc)}"
                    ),
                )
            return
        if not disconnected:
            yield format_sse("chunk", {"type": "done"})
        if im_origin:
            # The originating IM turn ended at the pause; send it the answer
            # the Dashboard client just received over SSE.
            await processor.deliver_resumed_reply_to_origin(
                agent_id=agent_id,
                session_key=session_key,
                channel_type=channel_type,
                text="".join(answer_parts),
            )
        # Steers parked across the HITL pause drain at this
        # boundary and continue through a normal WS turn — also when the SSE
        # client disconnected, because the resume itself completed here.
        from octop.infra.gateway.ws.ws_channel import resume_parked_steers  # noqa: PLC0415

        try:
            await resume_parked_steers(
                server,
                agent_id=agent_id,
                thread_id=thread_id,
                session_key=session_key,
                channel_type=channel_type,
                user_id=user_id,
            )
        except Exception:
            logging.getLogger(__name__).exception("steer resume drain failed thread=%s", thread_id)
    except Exception as exc:
        # Resume failed after we cleared the pause for reinject safety — do not
        # leave the record looking like a successful approve/reject.
        if pending is not None:
            hitl_coordinator.store.mark_resolved(pending.pending_id, "expired")
        if im_origin:
            from octop.i18n.domains.slash import tr as slash_tr  # noqa: PLC0415

            await processor.deliver_resumed_reply_to_origin(
                agent_id=agent_id,
                session_key=session_key,
                channel_type=channel_type,
                text=slash_tr(
                    "hitl.resume_failed",
                    normalize_locale(locale),
                    error=str(exc),
                ),
            )
        yield format_sse(
            "chunk",
            {"type": "error", "message": format_stream_error(exc, locale)},
        )


def _dashboard_hitl_stream_context(
    server: Any,
    *,
    agent_id: str,
    thread_id: str,
    user_id: int,
    pending: HitlPendingRecord | None,
) -> tuple[str, str]:
    if pending is not None:
        return pending.session_key, pending.channel_type
    row = server.app_runtime.gateway.thread_registry.get_thread(thread_id)
    if row is not None:
        return row.session_key, row.channel_type or "dashboard"
    return f"{agent_id}:dashboard:{user_id}:dm", "dashboard"


@router.post("/agents/{agent_id}/chat/hitl/resume", summary="Resume HITL approval (SSE)")
async def resume_hitl(
    agent_id: str,
    body: HitlResumeBody,
    request: Request,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> StreamingResponse:
    """Resume a paused human-in-the-loop tool approval and stream subsequent chunks."""
    assert_agent_access(server, agent_id, user, capability=AgentCapability.USE)
    processor = server.app_runtime.gateway.processor
    hitl_coordinator = processor.hitl_coordinator
    requested_id = (body.pending_id or "").strip()
    thread_row = server.app_runtime.gateway.thread_registry.get_thread(body.thread_id)
    pending = hitl_coordinator.store.resolve_pending_for_thread(
        body.thread_id,
        agent_id=agent_id,
        user_id=user.id,
        pending_id=requested_id or None,
    )
    overridden = False
    if pending is None:
        # Another member may own the pause. Workspace owner/admin (and platform
        # admins) can approve it; resume still runs as the initiator so model,
        # connectors and audit stay with the member who started the turn.
        candidate = hitl_coordinator.store.resolve_pending_for_thread(
            body.thread_id,
            agent_id=agent_id,
            pending_id=requested_id or None,
        )
        if candidate is not None:
            approver = bool(user.is_admin) or (
                thread_row is not None
                and shared_thread_role(server, thread_row, user.id) in {"owner", "admin"}
            )
            if not approver:
                raise HTTPException(
                    status_code=403,
                    detail="only the initiator or a workspace admin may resume this approval",
                )
            pending = candidate
            overridden = True
    if (
        pending is None
        and thread_row is not None
        and thread_row.visibility == "workspace"
        and thread_row.user_id != user.id
    ):
        raise HTTPException(status_code=403, detail="only the initiator may resume this approval")
    if requested_id and pending is None:
        from octop.i18n.domains.slash import tr as slash_tr  # noqa: PLC0415
        from octop.infra.utils.locale import normalize_locale  # noqa: PLC0415

        locale = normalize_locale(resolve_request_locale(request))

        async def missing() -> AsyncIterator[str]:
            yield format_sse(
                "chunk",
                {"type": "error", "message": slash_tr("hitl.expired", locale)},
            )

        return StreamingResponse(missing(), media_type="text/event-stream")
    runtime_user_id = pending.user_id if pending is not None else user.id
    if overridden and pending is not None and server.services is not None:
        actor = server.services.user_repo.get(user.id)
        try:
            server.services.audit_repo.write(
                actor=actor.username if actor is not None else f"user:{user.id}",
                action="hitl.resume_override",
                target=body.thread_id,
                payload=json.dumps(
                    {
                        "pending_id": pending.pending_id,
                        "initiator_user_id": pending.user_id,
                    }
                ),
                workspace_id=thread_row.workspace_id if thread_row is not None else None,
            )
        except Exception:  # noqa: BLE001 - audit must not block approval
            logging.getLogger(__name__).warning("failed to audit HITL override", exc_info=True)
    session_key, channel_type = _dashboard_hitl_stream_context(
        server,
        agent_id=agent_id,
        thread_id=body.thread_id,
        user_id=runtime_user_id,
        pending=pending,
    )
    if pending is not None:
        reason = decision_rejection_reason(pending, body.decisions)
        if reason is not None:
            raise HTTPException(status_code=400, detail=reason)

    if body.hitl_policy is not None:
        hitl_coordinator.session_policies.set(body.thread_id, body.hitl_policy.model_dump())

    async def gen() -> AsyncIterator[str]:
        async for frame in iter_dashboard_hitl_resume_sse(
            server=server,
            processor=processor,
            hitl_coordinator=hitl_coordinator,
            agent_id=agent_id,
            thread_id=body.thread_id,
            user_id=runtime_user_id,
            decisions=body.decisions,
            pending=pending,
            session_key=session_key,
            channel_type=channel_type,
            locale=resolve_request_locale(request),
            is_disconnected=request.is_disconnected,
            policy=(body.hitl_policy.model_dump() if body.hitl_policy is not None else None),
        ):
            yield frame

    return StreamingResponse(gen(), media_type="text/event-stream")


@router.post("/agents/{agent_id}/chat/polish", summary="Polish prompt")
async def polish_prompt(
    agent_id: str,
    body: PolishBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, str]:
    """One-shot prompt refinement without touching thread history."""
    from langchain_core.messages import HumanMessage, SystemMessage  # noqa: PLC0415

    assert_agent_access(server, agent_id, user, capability=AgentCapability.USE)

    draft = body.text.strip()
    if not draft:
        raise OctopError(ErrorCode.SLASH_BAD_ARGS, "text is required")

    harness = server.app_runtime.agent_registry.get_agent(agent_id)
    model_ref = (body.default_model or "").strip() or harness.config.pick_default_model_ref()
    llm = harness.model_factory.get(model_ref)
    try:
        polished = await ainvoke_text(
            llm,
            [
                SystemMessage(content=_POLISH_SYSTEM_PROMPT),
                HumanMessage(
                    content=(
                        "Rewrite the following draft prompt. Do not answer it.\n\n"
                        f"---\n{draft}\n---"
                    ),
                ),
            ],
            timeout=30.0,
        )
    except TimeoutError:
        raise OctopError(ErrorCode.INTERNAL_ERROR, "polish request timed out") from None
    except Exception:
        logger.exception("polish failed agent=%s model=%s", agent_id, model_ref)
        raise OctopError(ErrorCode.INTERNAL_ERROR, "polish request failed") from None

    if not polished:
        raise OctopError(ErrorCode.INTERNAL_ERROR, "model returned empty polish result")
    return {"text": polished}
