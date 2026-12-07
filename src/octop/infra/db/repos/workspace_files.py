"""Shared-workspace file INDEX access (the bytes live in the backend).

Rows are metadata only: path, kind, size, sha256 and the ``version`` used as
the HTTP ``If-Match`` token. The table can be rebuilt from the shared root;
never store file contents here.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow, map_rows, now_ts
from octop.infra.utils.ulid import new_ulid

FILE_KIND_FILE = "file"
FILE_KIND_DIR = "dir"


def new_file_id() -> str:
    return f"wf_{new_ulid()}"


@dataclass(frozen=True)
class WorkspaceFileRow:
    pk: int
    file_id: str
    workspace_id: str
    path: str
    kind: str
    size: int
    sha256: str
    version: int
    meta_json: str
    created_by: int | None
    updated_by: int | None
    created_at: int
    updated_at: int
    deleted_at: int | None

    @classmethod
    def from_row(cls, r: DbRow) -> WorkspaceFileRow:
        return cls(
            pk=int(r["id"]),
            file_id=str(r["file_id"]),
            workspace_id=str(r["workspace_id"]),
            path=str(r["path"]),
            kind=str(r["kind"] or FILE_KIND_FILE),
            size=int(r["size"] or 0),
            sha256=str(r["sha256"] or ""),
            version=int(r["version"] or 1),
            meta_json=str(r["meta_json"] or "{}"),
            created_by=int(r["created_by"]) if r["created_by"] is not None else None,
            updated_by=int(r["updated_by"]) if r["updated_by"] is not None else None,
            created_at=int(r["created_at"]),
            updated_at=int(r["updated_at"]),
            deleted_at=int(r["deleted_at"]) if r["deleted_at"] is not None else None,
        )


class WorkspaceFileRepo:
    def __init__(self, db: DatabasePool) -> None:
        self._db = db

    # ----- reads ----------------------------------------------------------

    def get(
        self, workspace_id: str, path: str, *, include_deleted: bool = False
    ) -> WorkspaceFileRow | None:
        with self._db.connect() as conn:
            return self.get_conn(conn, workspace_id, path, include_deleted=include_deleted)

    def get_conn(
        self,
        conn: Any,
        workspace_id: str,
        path: str,
        *,
        include_deleted: bool = False,
    ) -> WorkspaceFileRow | None:
        sql = "SELECT * FROM workspace_files WHERE workspace_id = ? AND path = ?"
        if not include_deleted:
            sql += " AND deleted_at IS NULL"
        sql += " ORDER BY id DESC LIMIT 1"
        row = conn.execute(sql, (workspace_id, path)).fetchone()
        return WorkspaceFileRow.from_row(row) if row else None

    def find_active_casefold_conn(
        self,
        conn: Any,
        workspace_id: str,
        path: str,
    ) -> WorkspaceFileRow | None:
        """Find an active row whose path differs only by case.

        Shared workspace paths are treated as case-insensitive for identity
        (matching ACL matching): case-only variants must not create a second
        active index row on Windows/macOS case-insensitive volumes.
        """
        if path.isascii():
            row = conn.execute(
                "SELECT * FROM workspace_files WHERE workspace_id = ? "
                "AND deleted_at IS NULL AND LOWER(path) = LOWER(?) "
                "ORDER BY id DESC LIMIT 1",
                (workspace_id, path),
            ).fetchone()
            return WorkspaceFileRow.from_row(row) if row else None
        rows = conn.execute(
            "SELECT * FROM workspace_files WHERE workspace_id = ? AND deleted_at IS NULL",
            (workspace_id,),
        ).fetchall()
        folded = path.casefold()
        for candidate in rows:
            if str(candidate["path"]).casefold() == folded:
                return WorkspaceFileRow.from_row(candidate)
        return None

    def list_all(
        self, workspace_id: str, *, include_deleted: bool = False
    ) -> list[WorkspaceFileRow]:
        sql = "SELECT * FROM workspace_files WHERE workspace_id = ?"
        if not include_deleted:
            sql += " AND deleted_at IS NULL"
        sql += " ORDER BY path ASC"
        with self._db.connect() as conn:
            rows = conn.execute(sql, (workspace_id,)).fetchall()
        return map_rows(rows, WorkspaceFileRow)

    def list_subtree_conn(
        self,
        conn: Any,
        workspace_id: str,
        path: str,
        *,
        include_deleted: bool = False,
    ) -> list[WorkspaceFileRow]:
        sql = "SELECT * FROM workspace_files WHERE workspace_id = ? AND (path = ? OR path LIKE ?)"
        params: list[object] = [workspace_id, path, f"{path}/%"]
        if not include_deleted:
            sql += " AND deleted_at IS NULL"
        sql += " ORDER BY path ASC"
        rows = conn.execute(sql, params).fetchall()
        return map_rows(rows, WorkspaceFileRow)

    def total_bytes_conn(self, conn: Any, workspace_id: str) -> int:
        row = conn.execute(
            "SELECT COALESCE(SUM(size), 0) FROM workspace_files "
            "WHERE workspace_id = ? AND kind = ? AND deleted_at IS NULL",
            (workspace_id, FILE_KIND_FILE),
        ).fetchone()
        return int(row[0] or 0)

    def count_files_conn(self, conn: Any, workspace_id: str) -> int:
        row = conn.execute(
            "SELECT COUNT(*) FROM workspace_files "
            "WHERE workspace_id = ? AND kind = ? AND deleted_at IS NULL",
            (workspace_id, FILE_KIND_FILE),
        ).fetchone()
        return int(row[0] or 0)

    # ----- writes (callers own the transaction) ---------------------------

    def next_version_conn(self, conn: Any, workspace_id: str, path: str) -> int:
        """Return the next If-Match version for *path*, including deleted rows.

        A delete/recreate cycle must not reset the token to 1: a client holding
        the old version could otherwise silently overwrite the new file (ABA).
        """
        row = conn.execute(
            "SELECT COALESCE(MAX(version), 0) FROM workspace_files "
            "WHERE workspace_id = ? AND path = ?",
            (workspace_id, path),
        ).fetchone()
        return int(row[0] or 0) + 1

    def insert_conn(
        self,
        conn: Any,
        *,
        workspace_id: str,
        path: str,
        kind: str,
        size: int,
        sha256: str,
        created_by: int | None,
        ts: int | None = None,
    ) -> WorkspaceFileRow:
        stamp = now_ts() if ts is None else ts
        file_id = new_file_id()
        version = self.next_version_conn(conn, workspace_id, path)
        conn.execute(
            "INSERT INTO workspace_files("
            "file_id, workspace_id, path, kind, size, sha256, version, "
            "meta_json, created_by, updated_by, created_at, updated_at"
            ") VALUES (?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?)",
            (
                file_id,
                workspace_id,
                path,
                kind,
                size,
                sha256,
                version,
                created_by,
                created_by,
                stamp,
                stamp,
            ),
        )
        row = self.get_conn(conn, workspace_id, path)
        if row is None:
            raise RuntimeError(f"workspace file insert failed: {workspace_id}/{path}")
        return row

    def bump_conn(
        self,
        conn: Any,
        workspace_id: str,
        path: str,
        *,
        expected_version: int,
        size: int,
        sha256: str,
        updated_by: int | None,
        ts: int | None = None,
    ) -> bool:
        """CAS version bump; False means the caller's If-Match is stale."""
        stamp = now_ts() if ts is None else ts
        cursor = conn.execute(
            "UPDATE workspace_files SET version = version + 1, size = ?, sha256 = ?, "
            "updated_by = ?, updated_at = ? WHERE workspace_id = ? AND path = ? "
            "AND version = ? AND deleted_at IS NULL",
            (size, sha256, updated_by, stamp, workspace_id, path, expected_version),
        )
        return int(cursor.rowcount or 0) > 0

    def mark_deleted_conn(
        self,
        conn: Any,
        workspace_id: str,
        path: str,
        *,
        expected_version: int | None,
        updated_by: int | None,
        subtree: bool = False,
        ts: int | None = None,
    ) -> bool:
        stamp = now_ts() if ts is None else ts
        if subtree:
            source = self.get_conn(conn, workspace_id, path)
            if source is None:
                return False
            cursor = conn.execute(
                "UPDATE workspace_files SET deleted_at = ?, version = version + 1, "
                "updated_by = ?, updated_at = ? WHERE id = ? AND version = ? "
                "AND deleted_at IS NULL",
                (stamp, updated_by, stamp, source.pk, expected_version),
            )
            if int(cursor.rowcount or 0) == 0:
                return False
            conn.execute(
                "UPDATE workspace_files SET deleted_at = ?, version = version + 1, "
                "updated_by = ?, updated_at = ? WHERE workspace_id = ? "
                "AND deleted_at IS NULL AND path LIKE ?",
                (stamp, updated_by, stamp, workspace_id, f"{path}/%"),
            )
            return True
        cursor = conn.execute(
            "UPDATE workspace_files SET deleted_at = ?, version = version + 1, "
            "updated_by = ?, updated_at = ? WHERE workspace_id = ? AND path = ? "
            "AND version = ? AND deleted_at IS NULL",
            (stamp, updated_by, stamp, workspace_id, path, expected_version),
        )
        return int(cursor.rowcount or 0) > 0

    def move_subtree_conn(
        self,
        conn: Any,
        workspace_id: str,
        source: str,
        destination: str,
        *,
        expected_source_version: int,
        updated_by: int | None,
        ts: int | None = None,
    ) -> list[tuple[str, str]] | None:
        """Rewrite paths/versions for ``source`` and its descendants.

        The source row is updated with a version CAS so a stale ``If-Match``
        cannot move a tree. Returns ``None`` on that conflict.
        """
        stamp = now_ts() if ts is None else ts
        rows = self.list_subtree_conn(conn, workspace_id, source)
        moved: list[tuple[str, str]] = []
        for row in rows:
            suffix = row.path[len(source) :]
            new_path = f"{destination}{suffix}"
            if row.path == source:
                cursor = conn.execute(
                    "UPDATE workspace_files SET path = ?, version = version + 1, "
                    "updated_by = ?, updated_at = ? WHERE id = ? AND version = ? "
                    "AND deleted_at IS NULL",
                    (new_path, updated_by, stamp, row.pk, expected_source_version),
                )
                if int(cursor.rowcount or 0) == 0:
                    return None
            else:
                conn.execute(
                    "UPDATE workspace_files SET path = ?, version = version + 1, "
                    "updated_by = ?, updated_at = ? WHERE id = ?",
                    (new_path, updated_by, stamp, row.pk),
                )
            moved.append((row.path, new_path))
        return moved

    def upsert_index_conn(
        self,
        conn: Any,
        *,
        workspace_id: str,
        path: str,
        kind: str,
        size: int,
        sha256: str,
        actor_user_id: int | None,
        ts: int | None = None,
    ) -> WorkspaceFileRow:
        """Insert a missing index row or refresh size/sha (version is preserved)."""
        existing = self.get_conn(conn, workspace_id, path)
        if existing is None:
            return self.insert_conn(
                conn,
                workspace_id=workspace_id,
                path=path,
                kind=kind,
                size=size,
                sha256=sha256,
                created_by=actor_user_id,
                ts=ts,
            )
        stamp = now_ts() if ts is None else ts
        conn.execute(
            "UPDATE workspace_files SET kind = ?, size = ?, sha256 = ?, updated_at = ? "
            "WHERE id = ?",
            (kind, size, sha256, stamp, existing.pk),
        )
        refreshed = self.get_conn(conn, workspace_id, path)
        if refreshed is None:
            raise RuntimeError(f"workspace file refresh failed: {workspace_id}/{path}")
        return refreshed

    def bump_dirs_conn(
        self,
        conn: Any,
        workspace_id: str,
        paths: Sequence[str],
        *,
        updated_by: int | None,
        ts: int | None = None,
    ) -> int:
        """Bump directory versions for every ancestor touched by a child change.

        A directory's version is its ``If-Match`` token, so it must change when
        anything below it changes; otherwise a stale tree delete/move could
        silently remove a child created after the token was read.
        """
        unique = tuple(dict.fromkeys(path for path in paths if path))
        if not unique:
            return 0
        placeholders = ", ".join("?" * len(unique))
        cursor = conn.execute(
            "UPDATE workspace_files SET version = version + 1, updated_by = ?, "
            "updated_at = ? WHERE workspace_id = ? AND deleted_at IS NULL "
            f"AND kind = ? AND path IN ({placeholders})",
            (
                updated_by,
                now_ts() if ts is None else int(ts),
                workspace_id,
                FILE_KIND_DIR,
                *unique,
            ),
        )
        return int(cursor.rowcount or 0)

    def mark_missing_deleted_conn(
        self,
        conn: Any,
        workspace_id: str,
        active_paths: set[str],
        *,
        updated_by: int | None,
        ts: int | None = None,
    ) -> int:
        stamp = now_ts() if ts is None else ts
        rows = conn.execute(
            "SELECT id, path FROM workspace_files WHERE workspace_id = ? AND deleted_at IS NULL",
            (workspace_id,),
        ).fetchall()
        removed = 0
        for row in rows:
            if str(row["path"]) in active_paths:
                continue
            conn.execute(
                "UPDATE workspace_files SET deleted_at = ?, version = version + 1, "
                "updated_by = ?, updated_at = ? WHERE id = ?",
                (stamp, updated_by, stamp, int(row["id"])),
            )
            removed += 1
        return removed


__all__ = [
    "FILE_KIND_DIR",
    "FILE_KIND_FILE",
    "WorkspaceFileRepo",
    "WorkspaceFileRow",
    "new_file_id",
]
