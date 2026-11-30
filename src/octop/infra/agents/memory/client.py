"""Per-agent ``Memory`` instance management (infra layer).

Owns a tiny LRU cache of ``octop_memory.core.Memory`` instances keyed by
memory namespace. The HTTP layer performs authorization before calling these
helpers; nothing here imports ``octop.api``.
"""

from __future__ import annotations

import json
import logging
import threading
from collections import OrderedDict
from pathlib import Path
from typing import Any

from octop.infra.agents.memory.backend import open_memory_kwargs
from octop.infra.agents.workspace.dir import host_system_dir
from octop.infra.errors import ErrorCode, OctopError

logger = logging.getLogger(__name__)

_MEMORY_NS_PREFIX = "agent_"


def memory_namespace(agent_id: str) -> str:
    """Return the memory namespace octop-memory uses for ``agent_id``."""
    return f"{_MEMORY_NS_PREFIX}{agent_id}"


def memory_db_path(workspace_dir: Path) -> Path:
    """Return the default SQLite file path within an agent workspace.

    Prefer an explicit on-disk file. When neither exists, treat a populated
    ``.octop/_builtin_skills`` tree as the new-layout signal (empty ``.octop/``
    alone is not enough for legacy agents).
    """
    nested = workspace_dir / ".octop" / "memory.sqlite"
    root = workspace_dir / "memory.sqlite"
    if nested.exists():
        return nested
    if root.exists():
        return root
    if (workspace_dir / ".octop" / "_builtin_skills").is_dir():
        return nested
    return root


def memory_db_path_for_cfg(workspace_dir: Path, cfg: dict[str, Any] | None) -> Path:
    """Return the default SQLite file path for a specific agent config."""
    return host_system_dir(workspace_dir, cfg) / "memory.sqlite"


_MAX_CACHED = 16


class _MemoryCache:
    """Thread-safe LRU of ``namespace -> (memory, bridge, fingerprint)``."""

    def __init__(self, max_size: int = _MAX_CACHED) -> None:
        self._max_size = max_size
        self._lock = threading.Lock()
        self._entries: OrderedDict[str, tuple[Any, Any, str]] = OrderedDict()

    def get_or_open(
        self,
        namespace: str,
        *,
        backend: str,
        backend_config: dict[str, Any] | None,
        fingerprint: str,
    ) -> tuple[Any, Any]:
        from octop_memory.adapters.bridge.handlers import Bridge  # noqa: PLC0415
        from octop_memory.core import Memory  # noqa: PLC0415

        with self._lock:
            cached = self._entries.get(namespace)
            if cached is not None and cached[2] == fingerprint:
                self._entries.move_to_end(namespace)
                return cached[0], cached[1]

            memory = Memory(
                namespace=namespace,
                backend=backend,
                backend_config=backend_config,
            )
            bridge = Bridge(memory)
            self._entries[namespace] = (memory, bridge, fingerprint)
            while len(self._entries) > self._max_size:
                _, evicted = self._entries.popitem(last=False)
                logger.debug("memory dashboard cache evicted namespace=%s", evicted)
            return memory, bridge

    def invalidate(self, namespace: str | None = None) -> None:
        with self._lock:
            if namespace is None:
                self._entries.clear()
            else:
                self._entries.pop(namespace, None)


_CACHE = _MemoryCache()


def _workspace_dir_for_agent(server: Any, agent_id: str) -> Path:
    runtime = getattr(server, "app_runtime", None)
    registry = getattr(runtime, "agent_registry", None) if runtime is not None else None
    if registry is not None and hasattr(registry, "resolve_workspace_dir"):
        return Path(registry.resolve_workspace_dir(agent_id))
    paths = getattr(server, "paths", None) or server.services.paths
    return Path(paths.ensure_agent_workspace(agent_id))


def _agent_config(server: Any, agent_id: str) -> dict[str, Any]:
    row = server.services.agent_repo.get(agent_id)
    if row is None or not row.config_json:
        return {}
    try:
        parsed = json.loads(row.config_json)
    except json.JSONDecodeError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def open_agent_memory(server: Any, agent_id: str) -> tuple[Any, Any]:
    """Return ``(memory, bridge)`` for one agent, reusing the cached instance."""
    workspace = _workspace_dir_for_agent(server, agent_id)
    cfg = _agent_config(server, agent_id)
    ns, backend, backend_config = open_memory_kwargs(
        agent_id=agent_id,
        cfg=cfg,
        octop_config=server.services.config,
        workspace_dir=workspace,
    )
    fingerprint = f"{ns}:{backend}:{backend_config}"
    runtime = getattr(server, "app_runtime", None)
    if runtime is not None:
        status = runtime.agent_registry.memory_slim.status(agent_id)
        if isinstance(status, dict) and status.get("operation") == "restore":
            fingerprint += f":restore:{status.get('job_id')}:{status.get('phase')}"
    if backend == "sqlite":
        db_path = Path(
            (backend_config or {}).get("db_path") or memory_db_path_for_cfg(workspace, cfg)
        )
        if not db_path.exists():
            logger.debug(
                "memory db not yet created for agent %s; opening will create empty schema",
                agent_id,
            )
    return _CACHE.get_or_open(
        ns,
        backend=backend,
        backend_config=backend_config,
        fingerprint=fingerprint,
    )


def call_memory_rpc(
    *,
    agent_id: str,
    method: str,
    params: dict[str, Any] | None,
    server: Any,
) -> Any:
    """Dispatch one dashboard memory RPC; the caller performs authorization."""
    runtime = getattr(server, "app_runtime", None)
    coordinator = runtime.agent_registry.memory_slim if runtime is not None else None
    if coordinator is not None:
        status = coordinator.status(agent_id)
        if isinstance(status, dict) and status.get("phase") in {
            "backing_up",
            "inspecting",
            "cleaning",
            "deduplicating",
            "compacting",
            "draining",
            "validating",
            "backing_up_current",
            "restoring",
            "restarting",
        }:
            # Avoid synchronous dashboard writes holding the event loop in a
            # SQLite busy wait while maintenance status needs to remain visible.
            raise OctopError.localized(ErrorCode.AGENT_BUSY)
    memory, bridge = open_agent_memory(server, agent_id)
    if method == "promote_candidate":
        candidate = memory.get_candidate((params or {}).get("candidate_id", ""))
        if candidate is not None and candidate.payload.get("manual_revision"):
            if runtime is None:
                raise OctopError.localized(ErrorCode.AGENT_BUSY)
            workspace = runtime.agent_registry.workspace_for_agent(agent_id)
            if workspace is None:
                raise OctopError.localized(ErrorCode.AGENT_BUSY)
            params = {
                **(params or {}),
                "manual_documents": {
                    name: (workspace.download_bytes(name) or b"").decode("utf-8")
                    for name in ("USER.md", "MEMORY.md")
                },
            }
    payload = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": method,
        "params": params or {},
    }
    response = bridge.handle(payload)
    if "error" in response:
        err = response["error"]
        code = err.get("code")
        message = err.get("message", "memory bridge error")
        if code == -32010:  # ERR_PATH_NOT_FOUND
            raise OctopError(ErrorCode.NOT_FOUND, message)
        if code == -32602:  # ERR_INVALID_PARAMS
            raise OctopError(ErrorCode.INTERNAL_ERROR, message, status=400)
        if code == -32601:  # ERR_METHOD_NOT_FOUND
            raise OctopError(
                ErrorCode.INTERNAL_ERROR,
                f"unknown memory dashboard method: {method!r}",
            )
        raise OctopError(ErrorCode.INTERNAL_ERROR, message)
    return response["result"]


def invalidate_cached_memory(agent_id: str | None = None) -> None:
    _CACHE.invalidate(memory_namespace(agent_id) if agent_id is not None else None)


__all__ = [
    "call_memory_rpc",
    "invalidate_cached_memory",
    "memory_db_path",
    "memory_db_path_for_cfg",
    "memory_namespace",
    "open_agent_memory",
]
