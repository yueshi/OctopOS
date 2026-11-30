"""Workspace memory entries — the control-plane truth behind shared recall.

The FTS index (SQLite ``workspace_memory_fts`` / PostgreSQL ``search_vector``)
is rebuildable from this table. ``atom_id`` points at the optional
octop-memory semantic index and may stay NULL until reindexed.
"""

from __future__ import annotations

from dataclasses import dataclass

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow, map_rows, now_ts
from octop.infra.utils.ulid import new_ulid

MEMORY_STATUS_ACTIVE = "active"
MEMORY_STATUS_NEEDS_REVIEW = "needs_review"
MEMORY_STATUS_DEPRECATED = "deprecated"
MEMORY_STATUS_DELETED = "deleted"
MEMORY_STATUSES = (
    MEMORY_STATUS_ACTIVE,
    MEMORY_STATUS_NEEDS_REVIEW,
    MEMORY_STATUS_DEPRECATED,
    MEMORY_STATUS_DELETED,
)

SOURCE_KIND_MANUAL = "manual"
SOURCE_KIND_AGENT = "agent"
SOURCE_KIND_IMPORT = "import"
SOURCE_KIND_SYSTEM = "system"


def new_entry_id() -> str:
    return f"wmem_{new_ulid()}"


@dataclass(frozen=True)
class WorkspaceMemoryRow:
    pk: int
    entry_id: str
    workspace_id: str
    content: str
    summary: str
    source_kind: str
    source_ref: str | None
    author_user_id: int | None
    status: str
    pii: bool
    confidence: float | None
    meta_json: str
    atom_id: str | None
    dedupe_key: str | None
    created_at: int
    updated_at: int
    deleted_at: int | None

    @classmethod
    def from_row(cls, r: DbRow) -> WorkspaceMemoryRow:
        confidence = r["confidence"]
        return cls(
            pk=int(r["id"]),
            entry_id=str(r["entry_id"]),
            workspace_id=str(r["workspace_id"]),
            content=str(r["content"]),
            summary=str(r["summary"] or ""),
            source_kind=str(r["source_kind"] or SOURCE_KIND_MANUAL),
            source_ref=str(r["source_ref"]) if r["source_ref"] is not None else None,
            author_user_id=int(r["author_user_id"]) if r["author_user_id"] is not None else None,
            status=str(r["status"] or MEMORY_STATUS_ACTIVE),
            pii=bool(r["pii"]),
            confidence=float(confidence) if confidence is not None else None,
            meta_json=str(r["meta_json"] or "{}"),
            atom_id=str(r["atom_id"]) if r["atom_id"] is not None else None,
            dedupe_key=str(r["dedupe_key"]) if r["dedupe_key"] is not None else None,
            created_at=int(r["created_at"]),
            updated_at=int(r["updated_at"]),
            deleted_at=int(r["deleted_at"]) if r["deleted_at"] is not None else None,
        )


class WorkspaceMemoryRepo:
    def __init__(self, db: DatabasePool) -> None:
        self._db = db

    def get(self, workspace_id: str, entry_id: str) -> WorkspaceMemoryRow | None:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM workspace_memory_entries "
                "WHERE workspace_id = ? AND entry_id = ? AND deleted_at IS NULL",
                (workspace_id, entry_id),
            ).fetchone()
        return WorkspaceMemoryRow.from_row(row) if row else None

    def find_by_dedupe(self, workspace_id: str, dedupe_key: str) -> WorkspaceMemoryRow | None:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM workspace_memory_entries "
                "WHERE workspace_id = ? AND dedupe_key = ? AND deleted_at IS NULL",
                (workspace_id, dedupe_key),
            ).fetchone()
        return WorkspaceMemoryRow.from_row(row) if row else None

    def insert(
        self,
        *,
        workspace_id: str,
        content: str,
        summary: str,
        source_kind: str,
        source_ref: str | None,
        author_user_id: int | None,
        status: str,
        pii: bool,
        dedupe_key: str | None,
        meta_json: str = "{}",
        entry_id: str | None = None,
    ) -> WorkspaceMemoryRow:
        eid = entry_id or new_entry_id()
        stamp = now_ts()
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO workspace_memory_entries("
                "entry_id, workspace_id, content, summary, source_kind, source_ref, "
                "author_user_id, status, pii, meta_json, dedupe_key, created_at, updated_at"
                ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    eid,
                    workspace_id,
                    content,
                    summary,
                    source_kind,
                    source_ref,
                    author_user_id,
                    status,
                    1 if pii else 0,
                    meta_json,
                    dedupe_key,
                    stamp,
                    stamp,
                ),
            )
            row = conn.execute(
                "SELECT * FROM workspace_memory_entries WHERE entry_id = ?",
                (eid,),
            ).fetchone()
        if row is None:
            raise RuntimeError(f"workspace memory insert failed: {eid}")
        return WorkspaceMemoryRow.from_row(row)

    def get_by_atom_ids(self, workspace_id: str, atom_ids: list[str]) -> list[WorkspaceMemoryRow]:
        if not atom_ids:
            return []
        placeholders = ", ".join("?" for _ in atom_ids)
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM workspace_memory_entries "
                f"WHERE workspace_id = ? AND deleted_at IS NULL AND atom_id IN ({placeholders})",
                [workspace_id, *atom_ids],
            ).fetchall()
        return map_rows(rows, WorkspaceMemoryRow)

    def list_entries(
        self,
        workspace_id: str,
        *,
        limit: int = 50,
        offset: int = 0,
        status: str | None = MEMORY_STATUS_ACTIVE,
    ) -> tuple[list[WorkspaceMemoryRow], bool]:
        sql = "SELECT * FROM workspace_memory_entries WHERE workspace_id = ? AND deleted_at IS NULL"
        params: list[object] = [workspace_id]
        if status is not None:
            sql += " AND status = ?"
            params.append(status)
        sql += " ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?"
        params.extend([limit + 1, max(0, offset)])
        with self._db.connect() as conn:
            rows = conn.execute(sql, params).fetchall()
        has_more = len(rows) > limit
        return map_rows(rows[:limit], WorkspaceMemoryRow), has_more

    def _search_like(
        self,
        workspace_id: str,
        query: str,
        *,
        limit: int,
        status: str | None,
    ) -> list[WorkspaceMemoryRow]:
        sql = (
            "SELECT * FROM workspace_memory_entries WHERE workspace_id = ? "
            "AND deleted_at IS NULL AND (content LIKE ? OR summary LIKE ?)"
        )
        params: list[object] = [workspace_id, f"%{query}%", f"%{query}%"]
        if status is not None:
            sql += " AND status = ?"
            params.append(status)
        sql += " ORDER BY updated_at DESC, id DESC LIMIT ?"
        params.append(limit)
        with self._db.connect() as conn:
            rows = conn.execute(sql, params).fetchall()
        return map_rows(rows, WorkspaceMemoryRow)

    def search(
        self,
        workspace_id: str,
        query: str,
        *,
        limit: int = 10,
        status: str | None = MEMORY_STATUS_ACTIVE,
    ) -> list[WorkspaceMemoryRow]:
        """FTS search with a LIKE fallback for short terms and odd dialects."""
        term = query.strip()
        if not term:
            return []
        rows: list[WorkspaceMemoryRow] = []
        if len(term) >= 3:
            try:
                if self._db.dialect == "postgresql":
                    status_sql = " AND e.status = ?" if status is not None else ""
                    sql = (
                        "SELECT e.* FROM workspace_memory_entries e "
                        "WHERE e.workspace_id = ? AND e.deleted_at IS NULL "
                        "AND e.search_vector @@ plainto_tsquery('simple', ?)"
                    )
                    params: list[object] = [workspace_id, term]
                    if status is not None:
                        sql += status_sql
                        params.append(status)
                    sql += (
                        " ORDER BY ts_rank_cd(e.search_vector, "
                        "plainto_tsquery('simple', ?)) DESC, e.id DESC LIMIT ?"
                    )
                    params.extend([term, limit])
                else:
                    phrase = '"' + term.replace('"', '""') + '"'
                    sql = (
                        "SELECT e.* FROM workspace_memory_fts f "
                        "JOIN workspace_memory_entries e ON e.id = f.rowid "
                        "WHERE e.workspace_id = ? AND e.deleted_at IS NULL AND f MATCH ?"
                    )
                    params = [workspace_id, phrase]
                    if status is not None:
                        sql += " AND e.status = ?"
                        params.append(status)
                    sql += " ORDER BY rank LIMIT ?"
                    params.append(limit)
                with self._db.connect() as conn:
                    rows = map_rows(conn.execute(sql, params).fetchall(), WorkspaceMemoryRow)
            except Exception:
                rows = []
        return rows or self._search_like(
            workspace_id,
            term,
            limit=limit,
            status=status,
        )

    def set_status(self, entry_id: str, status: str) -> WorkspaceMemoryRow | None:
        stamp = now_ts()
        deleted_at = stamp if status == MEMORY_STATUS_DELETED else None
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE workspace_memory_entries SET status = ?, updated_at = ?, "
                "deleted_at = ? WHERE entry_id = ?",
                (status, stamp, deleted_at, entry_id),
            )
            row = conn.execute(
                "SELECT * FROM workspace_memory_entries WHERE entry_id = ?",
                (entry_id,),
            ).fetchone()
        return WorkspaceMemoryRow.from_row(row) if row else None

    def set_atom_id(self, entry_id: str, atom_id: str) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE workspace_memory_entries SET atom_id = ?, updated_at = ? "
                "WHERE entry_id = ?",
                (atom_id, now_ts(), entry_id),
            )

    def list_export(
        self,
        workspace_id: str,
        *,
        status: str | None = None,
        limit: int = 10_000,
    ) -> list[WorkspaceMemoryRow]:
        sql = "SELECT * FROM workspace_memory_entries WHERE workspace_id = ? AND deleted_at IS NULL"
        params: list[object] = [workspace_id]
        if status is not None:
            sql += " AND status = ?"
            params.append(status)
        sql += " ORDER BY id ASC LIMIT ?"
        params.append(limit)
        with self._db.connect() as conn:
            rows = conn.execute(sql, params).fetchall()
        return map_rows(rows, WorkspaceMemoryRow)

    def list_older(
        self,
        workspace_id: str,
        *,
        statuses: tuple[str, ...],
        before: int,
        limit: int = 1000,
    ) -> list[WorkspaceMemoryRow]:
        if not statuses:
            return []
        placeholders = ", ".join("?" for _ in statuses)
        with self._db.connect() as conn:
            rows = conn.execute(
                f"SELECT * FROM workspace_memory_entries WHERE workspace_id = ? "
                f"AND deleted_at IS NULL AND status IN ({placeholders}) "
                f"AND updated_at < ? ORDER BY id ASC LIMIT ?",
                (workspace_id, *statuses, before, limit),
            ).fetchall()
        return map_rows(rows, WorkspaceMemoryRow)

    def list_missing_atoms(
        self, workspace_id: str, *, limit: int = 100
    ) -> list[WorkspaceMemoryRow]:
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM workspace_memory_entries "
                "WHERE workspace_id = ? AND deleted_at IS NULL AND atom_id IS NULL "
                "AND status IN (?, ?) ORDER BY id ASC LIMIT ?",
                (workspace_id, MEMORY_STATUS_ACTIVE, MEMORY_STATUS_NEEDS_REVIEW, limit),
            ).fetchall()
        return map_rows(rows, WorkspaceMemoryRow)

    def count(self, workspace_id: str, *, status: str | None = None) -> int:
        sql = (
            "SELECT COUNT(*) FROM workspace_memory_entries "
            "WHERE workspace_id = ? AND deleted_at IS NULL"
        )
        params: list[object] = [workspace_id]
        if status is not None:
            sql += " AND status = ?"
            params.append(status)
        with self._db.connect() as conn:
            return int(conn.execute(sql, params).fetchone()[0])


__all__ = [
    "MEMORY_STATUSES",
    "MEMORY_STATUS_ACTIVE",
    "MEMORY_STATUS_DELETED",
    "MEMORY_STATUS_DEPRECATED",
    "MEMORY_STATUS_NEEDS_REVIEW",
    "SOURCE_KIND_AGENT",
    "SOURCE_KIND_IMPORT",
    "SOURCE_KIND_MANUAL",
    "SOURCE_KIND_SYSTEM",
    "WorkspaceMemoryRepo",
    "WorkspaceMemoryRow",
    "new_entry_id",
]
