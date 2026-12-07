"""Path-prefix access rules for shared workspace files."""

from __future__ import annotations

from dataclasses import dataclass

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow, map_rows, now_ts


@dataclass(frozen=True)
class WorkspacePathAclRow:
    pk: int
    workspace_id: str
    path: str
    read_role: str
    write_role: str
    created_by: int | None
    updated_by: int | None
    created_at: int
    updated_at: int

    @classmethod
    def from_row(cls, row: DbRow) -> WorkspacePathAclRow:
        return cls(
            pk=int(row["id"]),
            workspace_id=str(row["workspace_id"]),
            path=str(row["path"]),
            read_role=str(row["read_role"]),
            write_role=str(row["write_role"]),
            created_by=int(row["created_by"]) if row["created_by"] is not None else None,
            updated_by=int(row["updated_by"]) if row["updated_by"] is not None else None,
            created_at=int(row["created_at"]),
            updated_at=int(row["updated_at"]),
        )


class WorkspacePathAclRepo:
    def __init__(self, db: DatabasePool) -> None:
        self._db = db

    def list_for_workspace(self, workspace_id: str) -> list[WorkspacePathAclRow]:
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM workspace_path_acl WHERE workspace_id = ? ORDER BY path, id",
                (workspace_id,),
            ).fetchall()
        return map_rows(rows, WorkspacePathAclRow)

    def upsert(
        self,
        *,
        workspace_id: str,
        path: str,
        read_role: str,
        write_role: str,
        actor_user_id: int | None,
        ts: int | None = None,
    ) -> WorkspacePathAclRow:
        stamp = now_ts() if ts is None else int(ts)
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO workspace_path_acl("
                "workspace_id, path, read_role, write_role, created_by, updated_by, "
                "created_at, updated_at"
                ") VALUES (?, ?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(workspace_id, path) DO UPDATE SET "
                "read_role = excluded.read_role, "
                "write_role = excluded.write_role, "
                "updated_by = excluded.updated_by, "
                "updated_at = excluded.updated_at",
                (
                    workspace_id,
                    path,
                    read_role,
                    write_role,
                    actor_user_id,
                    actor_user_id,
                    stamp,
                    stamp,
                ),
            )
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM workspace_path_acl WHERE workspace_id = ? AND path = ?",
                (workspace_id, path),
            ).fetchone()
        if row is None:  # pragma: no cover - the upsert above cannot silently fail
            raise RuntimeError("workspace path ACL upsert failed")
        return WorkspacePathAclRow.from_row(row)

    def delete(self, workspace_id: str, path: str) -> bool:
        with self._db.transaction() as conn:
            cursor = conn.execute(
                "DELETE FROM workspace_path_acl WHERE workspace_id = ? AND path = ?",
                (workspace_id, path),
            )
        return int(cursor.rowcount or 0) > 0


__all__ = ["WorkspacePathAclRepo", "WorkspacePathAclRow"]
