"""HTTP-layer authorization wrapper around the infra memory client.

The cache and bridge live in :mod:`octop.infra.agents.memory.client`; this
module only checks that the caller may manage the agent before dispatching.
"""

from __future__ import annotations

from typing import Any

from octop.api.common.agent import require_agent_capability
from octop.infra.agents.memory.client import (
    call_memory_rpc as _call_memory_rpc,
)
from octop.infra.agents.memory.client import (
    invalidate_cached_memory,
    memory_db_path,
    memory_db_path_for_cfg,
    memory_namespace,
)
from octop.infra.workspaces.access import AgentCapability

__all__ = [
    "call_memory_rpc",
    "invalidate_cached_memory",
    "memory_db_path",
    "memory_db_path_for_cfg",
    "memory_namespace",
]


# Memory lives in the agent's system-scoped SQLite file, so even a workspace
# owner/admin may not read or mutate it (design §4.1).
_MEMORY_WRITE_METHODS = frozenset(
    {
        "create_atom",
        "deprecate_atom",
        "promote_candidate",
        "reject_candidate",
        "replace_atom",
    }
)


def call_memory_rpc(
    *,
    agent_id: str,
    method: str,
    params: dict[str, Any] | None,
    user: Any,
    as_user: int | None,
    server: Any,
) -> Any:
    capability = (
        AgentCapability.WRITE_SYSTEM
        if method in _MEMORY_WRITE_METHODS
        else AgentCapability.READ_SYSTEM
    )
    require_agent_capability(
        agent_id,
        capability,
        user=user,
        as_user=as_user,
        server=server,
    )
    return _call_memory_rpc(agent_id=agent_id, method=method, params=params, server=server)
