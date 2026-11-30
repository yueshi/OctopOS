"""Workspace memory: the control plane is truth, FTS is the search index.

Only team workspaces have shared memory. The optional octop-memory instance
under ``shared_workspaces/<id>/memory/memory.sqlite`` is a rebuildable
semantic index; rows keep working (and stay searchable through FTS) when it
is missing or reindexing fails.
"""

from __future__ import annotations

import hashlib
import json
import logging
import threading
import time
from collections import OrderedDict
from typing import Any, cast

from octop.infra.apps.pii import detect_text_pii, redact_text
from octop.infra.db.repos.workspace_memory import (
    MEMORY_STATUS_ACTIVE,
    MEMORY_STATUS_DELETED,
    MEMORY_STATUS_DEPRECATED,
    MEMORY_STATUS_NEEDS_REVIEW,
    MEMORY_STATUSES,
    SOURCE_KIND_AGENT,
    SOURCE_KIND_IMPORT,
    SOURCE_KIND_MANUAL,
    SOURCE_KIND_SYSTEM,
    WorkspaceMemoryRow,
)
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.workspaces.quotas import (
    MAX_WORKSPACE_MEMORY_ENTRIES,
    quota_error,
)

logger = logging.getLogger(__name__)

MAX_WORKSPACE_MEMORY_CHARS = 20_000
_MAX_INDEX_CACHED = 8
_INDEX_LOCK = threading.Lock()
_INDEX_CACHE: OrderedDict[str, Any] = OrderedDict()


def _dedupe_key(content: str) -> str:
    normalized = " ".join(content.split()).strip().casefold()
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()


def _index_for_workspace(services: Any, workspace_id: str) -> Any | None:
    """Return the optional semantic index, creating its SQLite file lazily."""
    with _INDEX_LOCK:
        cached = _INDEX_CACHE.get(workspace_id)
        if cached is not None:
            _INDEX_CACHE.move_to_end(workspace_id)
            return cached
    try:
        from octop_memory.core import Memory  # noqa: PLC0415

        root = services.paths.shared_workspaces_dir / workspace_id / "memory"
        root.mkdir(parents=True, exist_ok=True)
        memory = Memory(
            namespace=f"workspace_{workspace_id}",
            backend="sqlite",
            backend_config={"db_path": str(root / "memory.sqlite")},
        )
    except Exception:
        logger.warning(
            "workspace memory index unavailable workspace=%s", workspace_id, exc_info=True
        )
        return None
    with _INDEX_LOCK:
        _INDEX_CACHE[workspace_id] = memory
        while len(_INDEX_CACHE) > _MAX_INDEX_CACHED:
            _INDEX_CACHE.popitem(last=False)
    return memory


def invalidate_workspace_memory_index(workspace_id: str | None = None) -> None:
    with _INDEX_LOCK:
        if workspace_id is None:
            _INDEX_CACHE.clear()
        else:
            _INDEX_CACHE.pop(workspace_id, None)


class WorkspaceMemoryService:
    def __init__(self, services: Any, workspace: Any) -> None:
        if workspace.kind != "team":
            raise OctopError(
                ErrorCode.WORKSPACE_PERSONAL_IMMUTABLE,
                "workspace memory is only available in team workspaces",
            )
        self._services = services
        self._workspace = workspace
        self._repo = services.workspace_memory_repo
        from octop.infra.workspaces.service import WorkspaceService  # noqa: PLC0415

        self._workspaces = WorkspaceService(services)

    @property
    def workspace(self) -> Any:
        return self._workspace

    def _role(self, actor_user_id: int, *, write: bool) -> str:
        minimum = "member" if write else "viewer"
        member = self._workspaces.require_role(
            self._workspace.workspace_id,
            actor_user_id,
            minimum,
        )
        return member.role if member is not None else "owner"

    def _assert_writable(self) -> None:
        self._workspaces.assert_writable(self._workspaces.get(self._workspace.workspace_id))

    def _audit(
        self, actor_user_id: int, action: str, entry_id: str, payload: dict[str, Any]
    ) -> None:
        user = self._services.user_repo.get(actor_user_id)
        self._services.audit_repo.write(
            actor=user.username if user is not None else f"user:{actor_user_id}",
            action=action,
            target=entry_id,
            payload=json.dumps(payload, ensure_ascii=False),
            workspace_id=self._workspace.workspace_id,
        )

    def _present(self, row: WorkspaceMemoryRow, role: str) -> dict[str, Any] | None:
        data: dict[str, Any] = {
            "entry_id": row.entry_id,
            "workspace_id": row.workspace_id,
            "content": row.content,
            "summary": row.summary,
            "source_kind": row.source_kind,
            "source_ref": row.source_ref,
            "author_user_id": row.author_user_id,
            "status": row.status,
            "pii": row.pii,
            "pii_masked": False,
            "atom_id": row.atom_id,
            "created_at": row.created_at,
            "updated_at": row.updated_at,
        }
        if not row.pii:
            return data
        if role == "viewer":
            return None
        if role == "member":
            data["content"] = redact_text(row.content)
            data["summary"] = redact_text(row.summary)
            data["pii_masked"] = True
        return data

    def add(
        self,
        *,
        actor_user_id: int,
        content: str,
        summary: str = "",
        pii: bool | None = None,
        source_kind: str = SOURCE_KIND_MANUAL,
        source_ref: str | None = None,
        status: str | None = None,
        meta: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        role = self._role(actor_user_id, write=True)
        self._assert_writable()
        text = (content or "").strip()
        if not text:
            raise OctopError(ErrorCode.SLASH_BAD_ARGS, "memory content must not be empty")
        if len(text) > MAX_WORKSPACE_MEMORY_CHARS:
            raise OctopError(
                ErrorCode.SLASH_BAD_ARGS,
                f"memory content exceeds {MAX_WORKSPACE_MEMORY_CHARS} characters",
            )
        clean_source = (
            source_kind
            if source_kind
            in {SOURCE_KIND_MANUAL, SOURCE_KIND_AGENT, SOURCE_KIND_SYSTEM, SOURCE_KIND_IMPORT}
            else SOURCE_KIND_MANUAL
        )
        detected_pii = bool(detect_text_pii(text)) or bool(detect_text_pii(summary))
        has_pii = detected_pii if pii is None else bool(pii)
        clean_status = status or (
            MEMORY_STATUS_NEEDS_REVIEW if has_pii and role == "member" else MEMORY_STATUS_ACTIVE
        )
        if clean_status not in MEMORY_STATUSES or clean_status == MEMORY_STATUS_DELETED:
            raise OctopError(ErrorCode.SLASH_BAD_ARGS, "invalid memory status")
        key = _dedupe_key(text)
        existing = self._repo.find_by_dedupe(self._workspace.workspace_id, key)
        if existing is not None:
            presented = self._present(existing, role)
            assert presented is not None
            presented["deduplicated"] = True
            return presented
        if self._repo.count(self._workspace.workspace_id) >= MAX_WORKSPACE_MEMORY_ENTRIES:
            raise quota_error(
                "workspace_memory_entries",
                limit=MAX_WORKSPACE_MEMORY_ENTRIES,
                used=MAX_WORKSPACE_MEMORY_ENTRIES,
            )
        row = self._repo.insert(
            workspace_id=self._workspace.workspace_id,
            content=text,
            summary=(summary or "").strip(),
            source_kind=clean_source,
            source_ref=source_ref,
            author_user_id=actor_user_id,
            status=clean_status,
            pii=has_pii,
            dedupe_key=key,
            meta_json=json.dumps(meta or {}, ensure_ascii=False),
        )
        self._audit(
            actor_user_id,
            "workspace.memory.add",
            row.entry_id,
            {"source_kind": clean_source, "pii": has_pii, "status": clean_status},
        )
        if clean_status == MEMORY_STATUS_ACTIVE:
            self._index_entry(row)
        refreshed = self._repo.get(self._workspace.workspace_id, row.entry_id) or row
        presented = self._present(refreshed, role)
        assert presented is not None
        return presented

    def search(
        self,
        *,
        actor_user_id: int,
        query: str,
        limit: int = 10,
    ) -> list[dict[str, Any]]:
        role = self._role(actor_user_id, write=False)
        rows = self._repo.search(
            self._workspace.workspace_id,
            query,
            limit=min(max(limit, 1), 50),
            status=None,
        )
        seen = {row.entry_id for row in rows}
        for row in self._semantic_search(query, limit=limit):
            if row.entry_id not in seen:
                rows.append(row)
                seen.add(row.entry_id)
        visible_status = (
            {MEMORY_STATUS_ACTIVE}
            if role in {"member", "viewer"}
            else {MEMORY_STATUS_ACTIVE, MEMORY_STATUS_NEEDS_REVIEW}
        )
        out: list[dict[str, Any]] = []
        for row in rows:
            if row.status not in visible_status:
                continue
            presented = self._present(row, role)
            if presented is not None:
                out.append(presented)
        return out

    def list_entries(
        self,
        *,
        actor_user_id: int,
        limit: int = 50,
        offset: int = 0,
        status: str | None = MEMORY_STATUS_ACTIVE,
    ) -> tuple[list[dict[str, Any]], bool]:
        role = self._role(actor_user_id, write=False)
        if status is not None and status not in MEMORY_STATUSES:
            raise OctopError(ErrorCode.SLASH_BAD_ARGS, "invalid memory status")
        rows, has_more = self._repo.list_entries(
            self._workspace.workspace_id,
            limit=min(max(limit, 1), 100),
            offset=max(offset, 0),
            status=status,
        )
        out = [item for row in rows if (item := self._present(row, role)) is not None]
        return out, has_more

    def delete(self, *, actor_user_id: int, entry_id: str) -> None:
        role = self._role(actor_user_id, write=True)
        self._assert_writable()
        row = self._repo.get(self._workspace.workspace_id, entry_id)
        if row is None:
            raise OctopError(ErrorCode.NOT_FOUND, "workspace memory entry not found")
        if role == "member" and row.author_user_id != actor_user_id:
            raise OctopError(
                ErrorCode.WORKSPACE_FORBIDDEN,
                "members may only delete their own memory entries",
            )
        self._repo.set_status(entry_id, MEMORY_STATUS_DELETED)
        self._deprecate_atom(row.atom_id)
        self._audit(actor_user_id, "workspace.memory.delete", entry_id, {})

    def review(self, *, actor_user_id: int, entry_id: str, status: str) -> dict[str, Any]:
        self._workspaces.require_role(self._workspace.workspace_id, actor_user_id, "admin")
        self._assert_writable()
        if status not in {
            MEMORY_STATUS_ACTIVE,
            MEMORY_STATUS_NEEDS_REVIEW,
            MEMORY_STATUS_DEPRECATED,
        }:
            raise OctopError(ErrorCode.SLASH_BAD_ARGS, "invalid memory review status")
        row = self._repo.get(self._workspace.workspace_id, entry_id)
        if row is None:
            raise OctopError(ErrorCode.NOT_FOUND, "workspace memory entry not found")
        updated = self._repo.set_status(entry_id, status)
        if updated is None:
            raise OctopError(ErrorCode.NOT_FOUND, "workspace memory entry not found")
        if status == MEMORY_STATUS_DEPRECATED:
            self._deprecate_atom(updated.atom_id)
        elif status == MEMORY_STATUS_ACTIVE and updated.atom_id is None:
            self._index_entry(updated)
        self._audit(actor_user_id, "workspace.memory.review", entry_id, {"status": status})
        presented = self._present(updated, "owner")
        assert presented is not None
        return presented

    def reindex(self, *, actor_user_id: int, limit: int = 100) -> dict[str, int]:
        self._workspaces.require_role(self._workspace.workspace_id, actor_user_id, "admin")
        rows = self._repo.list_missing_atoms(
            self._workspace.workspace_id,
            limit=min(max(limit, 1), 500),
        )
        indexed = 0
        for row in rows:
            if self._index_entry(row):
                indexed += 1
        self._audit(
            actor_user_id,
            "workspace.memory.reindex",
            self._workspace.workspace_id,
            {"indexed": indexed, "candidates": len(rows)},
        )
        return {"indexed": indexed, "candidates": len(rows)}

    # ----- export / cleanup ----------------------------------------------

    def export_entries(
        self,
        *,
        actor_user_id: int,
        status: str | None = None,
    ) -> dict[str, Any]:
        role = self._role(actor_user_id, write=False)
        if status is not None and status not in MEMORY_STATUSES:
            raise OctopError(ErrorCode.SLASH_BAD_ARGS, "invalid memory status")
        rows = self._repo.list_export(self._workspace.workspace_id, status=status)
        entries = [item for row in rows if (item := self._present(row, role)) is not None]
        self._audit(
            actor_user_id,
            "workspace.memory.export",
            self._workspace.workspace_id,
            {"status": status, "entries": len(entries)},
        )
        return {
            "format": "octop-workspace-memory-v1",
            "workspace_id": self._workspace.workspace_id,
            "exported_at": int(time.time()),
            "entries": entries,
        }

    def cleanup(
        self,
        *,
        actor_user_id: int,
        older_than_days: int = 90,
        statuses: tuple[str, ...] = (MEMORY_STATUS_DEPRECATED,),
        dry_run: bool = True,
    ) -> dict[str, Any]:
        self._workspaces.require_role(self._workspace.workspace_id, actor_user_id, "admin")
        self._workspaces.assert_writable(self._workspaces.get(self._workspace.workspace_id))
        if older_than_days < 1:
            raise OctopError(ErrorCode.SLASH_BAD_ARGS, "older_than_days must be positive")
        invalid = [status for status in statuses if status not in MEMORY_STATUSES]
        if invalid or not statuses:
            raise OctopError(ErrorCode.SLASH_BAD_ARGS, "invalid cleanup statuses")
        if MEMORY_STATUS_DELETED in statuses:
            statuses = tuple(status for status in statuses if status != MEMORY_STATUS_DELETED)
        cutoff = int(time.time()) - older_than_days * 86_400
        rows = self._repo.list_older(
            self._workspace.workspace_id,
            statuses=statuses,
            before=cutoff,
        )
        ids = [row.entry_id for row in rows]
        if dry_run:
            return {"dry_run": True, "candidates": len(ids), "entry_ids": ids}
        for row in rows:
            self._repo.set_status(row.entry_id, MEMORY_STATUS_DELETED)
            self._deprecate_atom(row.atom_id)
        self._audit(
            actor_user_id,
            "workspace.memory.cleanup",
            self._workspace.workspace_id,
            {
                "older_than_days": older_than_days,
                "statuses": list(statuses),
                "deleted": len(ids),
            },
        )
        return {"dry_run": False, "deleted": len(ids), "entry_ids": ids}

    # ----- optional semantic index ---------------------------------------

    def _semantic_search(self, query: str, *, limit: int) -> list[WorkspaceMemoryRow]:
        memory = _index_for_workspace(self._services, self._workspace.workspace_id)
        if memory is None or not query.strip():
            return []
        try:
            atoms = memory.search_atoms(query.strip(), limit=min(max(limit, 1), 50))
        except Exception:
            logger.warning(
                "workspace memory semantic search failed workspace=%s",
                self._workspace.workspace_id,
                exc_info=True,
            )
            return []
        return cast(
            "list[WorkspaceMemoryRow]",
            self._repo.get_by_atom_ids(
                self._workspace.workspace_id,
                [str(atom.id) for atom in atoms],
            ),
        )

    def _index_entry(self, row: WorkspaceMemoryRow) -> bool:
        if row.atom_id:
            return True
        memory = _index_for_workspace(self._services, self._workspace.workspace_id)
        if memory is None:
            return False
        try:
            atom, _entity, _created = memory.create_atom(
                row.content,
                entity_name="workspace memory",
                note=row.entry_id,
                actor="user",
            )
        except Exception:
            logger.warning("workspace memory index failed entry=%s", row.entry_id, exc_info=True)
            return False
        self._repo.set_atom_id(row.entry_id, atom.id)
        return True

    def _deprecate_atom(self, atom_id: str | None) -> None:
        if not atom_id:
            return
        memory = _index_for_workspace(self._services, self._workspace.workspace_id)
        if memory is None:
            return
        try:
            memory.deprecate_atom(atom_id, note="workspace memory deleted")
        except Exception:
            logger.warning("workspace memory atom deprecate failed atom=%s", atom_id, exc_info=True)


__all__ = [
    "MAX_WORKSPACE_MEMORY_CHARS",
    "WorkspaceMemoryService",
    "invalidate_workspace_memory_index",
]
