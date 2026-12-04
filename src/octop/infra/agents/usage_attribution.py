"""Token-usage attribution for shared versus personal agents.

The usage ledger records *where* a turn was consumed (``workspace_id``) and
*who* pays for it (``billing_subject``). Shared agents bill their workspace;
private agents bill the invoking user. Historical rows may keep both fields
NULL/unknown.
"""

from __future__ import annotations

from typing import Any

BILLING_USER = "user"
BILLING_WORKSPACE = "workspace"


def usage_attribution(row: Any | None) -> tuple[str | None, str]:
    """Return ``(workspace_id, billing_subject)`` for an agent row."""
    if row is None:
        return None, BILLING_USER
    workspace_id = getattr(row, "workspace_id", None)
    if not workspace_id:
        return None, BILLING_USER
    shared = bool(int(getattr(row, "workspace_shared", 0) or 0)) or bool(
        int(getattr(row, "is_shared", 0) or 0)
    )
    return str(workspace_id), BILLING_WORKSPACE if shared else BILLING_USER


def usage_attribution_for_agent(
    agents: Any | None,
    agent_id: str,
) -> tuple[str | None, str]:
    """Resolve attribution through an optional ``get_row`` provider."""
    getter = getattr(agents, "get_row", None)
    row = getter(agent_id) if callable(getter) else None
    return usage_attribution(row)


__all__ = [
    "BILLING_USER",
    "BILLING_WORKSPACE",
    "usage_attribution",
    "usage_attribution_for_agent",
]
