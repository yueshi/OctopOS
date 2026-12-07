"""Metadata for historical versions of shared workspace files."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow, map_rows, now_ts


@dataclass(frozen=True)
class WorkspaceFileVersionRow:
    id: int
    workspace_id: str
    path: str
    version: int
    sha256: str
    size: int
    actor_user_id: int | None
    storage_key: str
    created_at: int

    @classmethod
    def from_row(cls, row: DbRow) -> WorkspaceFileVersionRow:
        return cls(
            id=int(row["id"]),
            workspace_id=str(row["workspace_id"]),
            path=str(row["path"]),
            version=int(row["version"]),
            sha256=str(row["sha256"]),
            size=int(row["size"] or 0),
            actor_user_id=(int(row["actor_user_id"]) if row["actor_user_id"] is not None else None),
            storage_key=str(row["storage_key"]),
            created_at=int(row["created_at"]),
        )


class WorkspaceFileVersionRepo:
    def __init__(self, db: DatabasePool) -> None:
        self._db = db

    def list_for_path(
        self,
        workspace_id: str,
        path: str,
        *,
        limit: int = 50,
        offset: int = 0,
    ) -> list[WorkspaceFileVersionRow]:
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM workspace_file_versions "
                "WHERE workspace_id = ? AND path = ? "
                "ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?",
                (workspace_id, path, max(1, min(int(limit), 200)), max(0, int(offset))),
            ).fetchall()
        return map_rows(rows, WorkspaceFileVersionRow)

    def get(
        self,
        workspace_id: str,
        path: str,
        version: int,
    ) -> WorkspaceFileVersionRow | None:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM workspace_file_versions "
                "WHERE workspace_id = ? AND path = ? AND version = ? "
                "ORDER BY id DESC LIMIT 1",
                (workspace_id, path, int(version)),
            ).fetchone()
        return WorkspaceFileVersionRow.from_row(row) if row else None

    def insert_conn(
        self,
        conn: Any,
        *,
        workspace_id: str,
        path: str,
        version: int,
        sha256: str,
        size: int,
        actor_user_id: int | None,
        storage_key: str,
        ts: int | None = None,
    ) -> None:
        conn.execute(
            "INSERT INTO workspace_file_versions("
            "workspace_id, path, version, sha256, size, actor_user_id, "
            "storage_key, created_at"
            ") VALUES (?, ?, ?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(workspace_id, path, version, sha256) DO NOTHING",
            (
                workspace_id,
                path,
                int(version),
                sha256,
                int(size),
                actor_user_id,
                storage_key,
                now_ts() if ts is None else int(ts),
            ),
        )

    def move_paths_conn(
        self,
        conn: Any,
        workspace_id: str,
        source: str,
        destination: str,
    ) -> None:
        """Re-key archived versions when a file or directory subtree moves."""
        subtree_prefix = f"{source}/"
        rows = conn.execute(
            "SELECT id, path, version, sha256, size, actor_user_id, storage_key, created_at "
            "FROM workspace_file_versions WHERE workspace_id = ? "
            "AND (path = ? OR substr(path, 1, ?) = ?)",
            (workspace_id, source, len(subtree_prefix), subtree_prefix),
        ).fetchall()
        for row in rows:
            old_path = str(row["path"])
            if old_path != source and not old_path.startswith(f"{source}/"):
                continue
            new_path = destination + old_path[len(source) :]
            conn.execute(
                "INSERT INTO workspace_file_versions("
                "workspace_id, path, version, sha256, size, actor_user_id, "
                "storage_key, created_at"
                ") VALUES (?, ?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(workspace_id, path, version, sha256) DO NOTHING",
                (
                    workspace_id,
                    new_path,
                    int(row["version"]),
                    str(row["sha256"]),
                    int(row["size"] or 0),
                    row["actor_user_id"],
                    str(row["storage_key"]),
                    int(row["created_at"]),
                ),
            )
            conn.execute(
                "DELETE FROM workspace_file_versions WHERE id = ?",
                (int(row["id"]),),
            )

    def prune(self, workspace_id: str, path: str, *, keep: int = 50) -> list[str]:
        """Keep the newest *keep* versions and return storage keys to clean."""
        keep = max(1, int(keep))
        with self._db.transaction() as conn:
            rows = conn.execute(
                "SELECT id, storage_key FROM workspace_file_versions "
                "WHERE workspace_id = ? AND path = ? "
                "ORDER BY created_at DESC, id DESC",
                (workspace_id, path),
            ).fetchall()
            stale = rows[keep:]
            if stale:
                conn.executemany(
                    "DELETE FROM workspace_file_versions WHERE id = ?",
                    [(int(row["id"]),) for row in stale],
                )
            return [str(row["storage_key"]) for row in stale]

    def prune_workspace_bytes(self, workspace_id: str, *, max_bytes: int) -> list[str]:
        """Keep the newest versions within *max_bytes*; return keys to clean."""
        with self._db.transaction() as conn:
            total = conn.execute(
                "SELECT COALESCE(SUM(size), 0) AS n FROM workspace_file_versions "
                "WHERE workspace_id = ?",
                (workspace_id,),
            ).fetchone()
            if int(total["n"] or 0) <= max_bytes:
                return []
            rows = conn.execute(
                "SELECT id, storage_key, size FROM workspace_file_versions "
                "WHERE workspace_id = ? ORDER BY created_at DESC, id DESC",
                (workspace_id,),
            ).fetchall()
            used = 0
            stale: list[tuple[int, str]] = []
            for row in rows:
                size = int(row["size"] or 0)
                if used + size <= max_bytes:
                    used += size
                else:
                    stale.append((int(row["id"]), str(row["storage_key"])))
            if stale:
                conn.executemany(
                    "DELETE FROM workspace_file_versions WHERE id = ?",
                    [(pk,) for pk, _key in stale],
                )
            return [key for _pk, key in stale]

    def storage_key_referenced(self, storage_key: str) -> bool:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT 1 FROM workspace_file_versions WHERE storage_key = ? LIMIT 1",
                (storage_key,),
            ).fetchone()
        return row is not None


__all__ = ["WorkspaceFileVersionRepo", "WorkspaceFileVersionRow"]
