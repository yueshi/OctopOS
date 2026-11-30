"""Derive session keys and user ids from octop-gateway InboundMessage."""

from __future__ import annotations

import time
from typing import Any

from octop_gateway.models import ImageContent, InboundMessage

from octop.infra.gateway.threads import ThreadRegistry
from octop.infra.utils.weixin_context import with_weixin_send_token

# Persisted on HumanMessage.additional_kwargs for dashboard history UI.
COMPOSER_CTX_KEY = "octop_composer_context"
INBOUND_ATTACHMENTS_KEY = "octop_inbound_attachments"
# P3b: who actually typed a user message in a shared thread.
AUTHOR_USER_ID_KEY = "octop_author_user_id"
AUTHOR_USERNAME_KEY = "octop_author_username"
AUTHOR_DISPLAY_NAME_KEY = "octop_author_display_name"
# Must match octop_harness.messages.CHECKPOINT_TS_KEY (epoch-ms).
CHECKPOINT_TS_KEY = "checkpoint_ts"
# Persisted on AIMessage.additional_kwargs when a stream fails mid-turn.
STREAM_ERROR_FLAG = "octop_stream_error"
STREAM_ERROR_CODE_KEY = "error_code"


def parse_checkpoint_ts_ms(raw: Any) -> int | None:
    """Normalize a checkpoint/created_at value to epoch milliseconds."""
    if isinstance(raw, bool) or not isinstance(raw, int | float) or raw <= 0:
        return None
    return int(raw) if raw > 1_000_000_000_000 else int(raw * 1000)


def stamp_message_author(
    kwargs: dict[str, Any],
    *,
    user_id: int,
    user_repo: Any,
    channel_type: str,
) -> None:
    """Attach the dashboard/CLI speaker for shared-thread history labels."""
    if user_id <= 0 or channel_type not in (
        ThreadRegistry.CHANNEL_DASHBOARD,
        ThreadRegistry.CHANNEL_CLI,
    ):
        return
    row = user_repo.get(user_id) if user_repo is not None else None
    if row is None:
        return
    kwargs[AUTHOR_USER_ID_KEY] = user_id
    kwargs[AUTHOR_USERNAME_KEY] = str(row.username)
    display = getattr(row, "display_name", None)
    if isinstance(display, str) and display.strip():
        kwargs[AUTHOR_DISPLAY_NAME_KEY] = display.strip()


def build_composer_context(
    *,
    mcp_servers: list[str] | None,
    skills: list[str] | None,
    target_agent_ids: list[str] | None,
    model_ref: str | None,
    default_model: str | None,
) -> dict[str, Any] | None:
    """Snapshot of per-turn composer selections for history display chips.

    Shared by dashboard chat and cron agent runs so MessageBubble can render
    connector / skill / model tags the same way.

    Only stamped on newly written HumanMessages — existing history is not
    backfilled when job/chat settings change.
    """
    ctx: dict[str, Any] = {}
    if mcp_servers:
        ctx["connectors"] = list(mcp_servers)
    if skills:
        ctx["skills"] = list(skills)
    if target_agent_ids:
        ctx["targetAgents"] = [str(x) for x in target_agent_ids]
    model = (model_ref or "").strip()
    default = (default_model or "").strip()
    if model and model != default:
        ctx["model"] = model
    return ctx or None


try:
    from octop_gateway.push_routing import EPHEMERAL_PUSH_META
except ImportError:  # pragma: no cover - older octop-gateway
    EPHEMERAL_PUSH_META = frozenset(
        {
            "msg_id",
            "message_id",
            "_frame",
            "_ws_client",
            "response_url",
            "context_token",
            "webhook_url",
        },
    )


def user_id_from_message(msg: InboundMessage) -> int:
    """Legacy helper — prefer :func:`resolve_user_id_for_message`."""
    return resolve_user_id_for_message(msg, agent_owner_id=None)


def resolve_user_id_for_message(
    msg: InboundMessage,
    *,
    agent_owner_id: int | None,
) -> int:
    """Resolve Octop ``users.id`` for thread/session persistence.

    Dashboard and CLI use numeric ``subject_id`` values as Octop user ids.
    External IM subject ids belong to a platform-specific identity domain and
    may also be numeric, so those sessions always belong to the agent owner.
    Browser cookies follow this same id (``user-<id>``): IM members of one
    agent share the owner's profile, they are not isolated from each other.
    """
    if msg.channel_type in (
        ThreadRegistry.CHANNEL_DASHBOARD,
        ThreadRegistry.CHANNEL_CLI,
        ThreadRegistry.CHANNEL_MCP,
    ):
        sid = subject_id_from_message(msg)
        try:
            uid = int(sid)
            if uid > 0:
                return uid
        except (ValueError, TypeError):
            pass
    if agent_owner_id is not None and agent_owner_id > 0:
        return agent_owner_id
    return 0


def subject_id_from_message(msg: InboundMessage) -> str:
    """Reply/conversation subject: the peer in a DM, the chat in a group."""
    if msg.channel_subject and msg.channel_subject.subject_id:
        return msg.channel_subject.subject_id
    return "0"


def sender_id_from_message(msg: InboundMessage) -> str:
    """Stable platform sender id.

    Group adapters keep the author in ``metadata.sender_id``; in a DM the
    channel subject is the sender. Fall back to the subject when an adapter
    does not provide the explicit field.
    """
    raw = str((msg.metadata or {}).get("sender_id") or "").strip()
    return raw or subject_id_from_message(msg)


def account_key_from_message(msg: InboundMessage) -> str:
    """Bot/account dimension for an IM identity.

    Adapters may pass the platform app/bot id in ``metadata.account_key``.
    Until every adapter provides it, the Octop channel instance id is the
    stable fallback: one channel row is one bot, so two bots never share an
    identity by accident.
    """
    raw = str((msg.metadata or {}).get("account_key") or "").strip()
    return raw or str(msg.channel_id or "").strip()


def chat_type_from_message(msg: InboundMessage) -> str:
    """Normalize adapter vocabularies to ``dm``/``group``.

    Adapters differ: Feishu uses ``p2p``/``group``, WeCom ``single``/``group``,
    DingTalk ``conversation_type`` ("1"/"2"), and some put the value on the
    channel subject rather than metadata.
    """
    meta = msg.metadata or {}
    ct = str(meta.get("chat_type") or "").strip().lower()
    if ct == ThreadRegistry.CHAT_TYPE_GROUP or bool(meta.get("is_group")):
        return ThreadRegistry.CHAT_TYPE_GROUP
    if ct in {ThreadRegistry.CHAT_TYPE_DM, "direct", "single", "p2p", "private"}:
        return ThreadRegistry.CHAT_TYPE_DM
    subject_chat = str(getattr(msg.channel_subject, "chat_type", "") or "").strip().lower()
    if subject_chat == ThreadRegistry.CHAT_TYPE_GROUP:
        return ThreadRegistry.CHAT_TYPE_GROUP
    conversation_type = str(
        meta.get("conversation_type") or meta.get("conversationType") or ""
    ).strip()
    if conversation_type in {"2", "group"}:
        return ThreadRegistry.CHAT_TYPE_GROUP
    return ThreadRegistry.CHAT_TYPE_DM


def session_key_from_message(msg: InboundMessage, *, agent_id: str) -> str:
    meta = msg.metadata or {}
    explicit = meta.get("session_key")
    if isinstance(explicit, str) and explicit.strip():
        return explicit.strip()
    return ThreadRegistry.make_key(
        agent_id=agent_id,
        channel_type=msg.channel_type or "unknown",
        channel_subject_id=subject_id_from_message(msg),
        channel_chat_type=chat_type_from_message(msg),
    )


def images_from_message(msg: InboundMessage) -> list[ImageContent]:
    return [part for part in msg.content if isinstance(part, ImageContent)]


_EPHEMERAL_SESSION_META = EPHEMERAL_PUSH_META
EPHEMERAL_IM_META = _EPHEMERAL_SESSION_META
_PERSISTED_META_KEYS = (
    "msg_type",
    "message_type",
    "chat_type",
    "chat_id",
    "chatid",
    "conversation_id",
    "user_openid",
    "group_openid",
    "to_handle",
    "event_type",
    "guild_id",
    "channel_id_native",
    "group_id",
    "account_id",
    "from_user_id",
    "ilink_user_id",
    "ws_connection_id",
    "session_id",
    "task_id",
    "account_key",
    "sender_id",
    "sender_name",
)


def session_metadata_from_message(msg: InboundMessage) -> dict[str, object]:
    """Durable routing fields for a session row.

    ``context_token`` stays ephemeral for every channel. WeChat also keeps a
    separate copy so a later cron push can still address the conversation.
    """
    meta = sanitize_im_metadata(msg)
    if (msg.channel_type or "") != "weixin":
        return meta
    token = str((msg.metadata or {}).get("context_token") or "").strip()
    if not token:
        return meta
    return with_weixin_send_token(meta, token, int(time.time() * 1000))


def sanitize_im_metadata(msg: InboundMessage) -> dict[str, object]:
    """Extract durable IM routing fields from an inbound message for session storage.

    Persists fields needed for proactive push (msg_type, openids, chat_id, …).
    Strips ephemeral passive-reply context (msg_id, response_url, _frame, …).
    """
    raw = dict(msg.metadata or {})
    out: dict[str, object] = {}
    for key in _PERSISTED_META_KEYS:
        if key in raw and raw[key] not in (None, ""):
            out[key] = raw[key]
    if "chatid" in out and "chat_id" not in out:
        out["chat_id"] = out.pop("chatid")
    chat_type = out.get("chat_type")
    if chat_type == "single":
        out["chat_type"] = ThreadRegistry.CHAT_TYPE_DM
    for key in _EPHEMERAL_SESSION_META:
        out.pop(key, None)
    out.setdefault("channel_type", msg.channel_type or "unknown")
    return out
