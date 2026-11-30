"""Shared caller-identity helpers for workspace-scoped agent tools.

The agent is only the executor: every tool resolves the human on whose behalf
the turn runs. Dashboard/CLI/API turns use ``configurable.user``; IM turns
must be a verified private-chat sender; cron turns are marked background and
may only read.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from langgraph.config import get_config

from octop.infra.agents.tool_scope import current_tool_context, current_tool_scope
from octop.infra.apps.im_guard import chat_type_from_session_key, tool_source_is_im
from octop.infra.workspaces.service import WorkspaceService

if TYPE_CHECKING:
    from octop.infra.db.repos.workspaces import WorkspaceRow
    from octop.infra.db.services import SharedServices


def tool_turn_config() -> dict[str, Any]:
    """Harness ``configurable`` plus the HITL-resume channel scope."""
    try:
        config = dict(get_config().get("configurable") or {})
    except RuntimeError:
        config = {}
    scope = current_tool_context()
    if scope is not None:
        if not str(config.get("octop_source") or "").strip() and scope.source:
            config["octop_source"] = scope.source
        if not str(config.get("session_key") or "").strip() and scope.session_key:
            config["session_key"] = scope.session_key
        if scope.identity_verified and not config.get("octop_identity_verified"):
            config["octop_identity_verified"] = True
        if scope.owner_verified and not config.get("octop_owner_verified"):
            config["octop_owner_verified"] = True
        if scope.sender_user_id is not None and not config.get("octop_sender_user_id"):
            config["octop_sender_user_id"] = str(scope.sender_user_id)
        if scope.chat_type and not config.get("octop_chat_type"):
            config["octop_chat_type"] = scope.chat_type
    return config


def _int_id(raw: object) -> int | None:
    try:
        value = int(str(raw)) if raw is not None else 0
    except (TypeError, ValueError):
        return None
    return value if value > 0 else None


def resolve_tool_actor() -> int:
    """Resolve the human on whose behalf this tool call runs."""
    cfg = tool_turn_config()
    source = str(cfg.get("octop_source") or "").strip()
    if tool_source_is_im(source):
        chat_type = str(cfg.get("octop_chat_type") or "").strip().lower()
        if not chat_type:
            chat_type = chat_type_from_session_key(str(cfg.get("session_key") or ""))
        if chat_type != "dm":
            raise ValueError("shared workspace tools are only available in private chats")
        if not (cfg.get("octop_identity_verified") or cfg.get("octop_owner_verified")):
            raise ValueError(
                "the IM sender is not verified; bind the account before using shared workspace tools"
            )
        actor = _int_id(cfg.get("octop_sender_user_id"))
    else:
        actor = _int_id(cfg.get("user"))
        if actor is None:
            scope = current_tool_scope()
            actor = scope[1] if scope is not None and scope[1] > 0 else None
    if actor is None:
        raise ValueError("cannot resolve the caller of this shared-workspace tool")
    return actor


def active_actor(services: SharedServices, actor_user_id: int) -> int:
    user = services.user_repo.get(actor_user_id)
    if user is None or user.disabled:
        raise ValueError("the caller is not an active platform user")
    return actor_user_id


def team_workspace(services: SharedServices, workspace_id: str | None) -> WorkspaceRow:
    if not workspace_id:
        raise ValueError("this agent has no workspace")
    workspace = WorkspaceService(services).get(workspace_id)
    if workspace.kind != "team":
        raise ValueError(
            "this agent belongs to a personal space; shared workspace tools require a team workspace"
        )
    return workspace


def is_background_turn() -> bool:
    """Cron/scheduled turns set ``octop_background``; writes default to denied."""
    return bool(tool_turn_config().get("octop_background"))


__all__ = [
    "active_actor",
    "is_background_turn",
    "resolve_tool_actor",
    "team_workspace",
    "tool_turn_config",
]
