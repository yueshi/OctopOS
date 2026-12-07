"""Personal workbench boards — SQL only.

One row per named layout. The app ids, positions and sizes live inside
``layout_json``; access control and layout validation belong to the domain
service.
"""

from __future__ import annotations

from dataclasses import dataclass

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow, map_rows, now_ts, partial_updates
from octop.infra.utils.ulid import new_short_id

EMPTY_BOARD_LAYOUT = '{"version":1,"items":[]}'


@dataclass(frozen=True)
class LightAppBoardRow:
    board_id: str
    pk: int
    owner_user_id: int
    name: str
    description: str
    layout_json: str
    version: int
    created_at: int
    updated_at: int
    workspace_id: str | None = None
    visibility: str = "private"
    shared_by: int | None = None
    shared_at: int | None = None

    @classmethod
    def from_row(cls, r: DbRow) -> LightAppBoardRow:
        keys = set(r.keys())
        return cls(
            board_id=str(r["board_id"]),
            pk=int(r["id"]),
            owner_user_id=int(r["owner_user_id"]),
            name=str(r["name"]),
            description=str(r["description"] or ""),
            layout_json=str(r["layout_json"] or EMPTY_BOARD_LAYOUT),
            version=int(r["version"] or 1),
            created_at=int(r["created_at"]),
            updated_at=int(r["updated_at"]),
            workspace_id=str(r["workspace_id"])
            if "workspace_id" in keys and r["workspace_id"]
            else None,
            visibility=str(r["visibility"] or "private") if "visibility" in keys else "private",
            shared_by=int(r["shared_by"])
            if "shared_by" in keys and r["shared_by"] is not None
            else None,
            shared_at=int(r["shared_at"])
            if "shared_at" in keys and r["shared_at"] is not None
            else None,
        )


class LightAppBoardRepo:
    def __init__(self, db: DatabasePool) -> None:
        self._db = db

    def allocate_id(self) -> str:
        for _ in range(16):
            board_id = f"board_{new_short_id(10)}"
            if self.get(board_id) is None:
                return board_id
        raise RuntimeError("failed to allocate unique board id")

    def create(
        self,
        *,
        owner_user_id: int,
        name: str,
        description: str = "",
        board_id: str | None = None,
        layout_json: str = EMPTY_BOARD_LAYOUT,
    ) -> LightAppBoardRow:
        board_id = board_id or self.allocate_id()
        ts = now_ts()
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO miniapp_boards("
                "board_id, owner_user_id, name, description, layout_json, "
                "version, created_at, updated_at"
                ") VALUES (?, ?, ?, ?, ?, 1, ?, ?)",
                (board_id, owner_user_id, name, description, layout_json, ts, ts),
            )
        row = self.get(board_id)
        if row is None:
            raise RuntimeError(f"board insert failed: {board_id}")
        return row

    def get(self, board_id: str) -> LightAppBoardRow | None:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM miniapp_boards WHERE board_id = ?",
                (board_id,),
            ).fetchone()
        return LightAppBoardRow.from_row(row) if row else None

    def list_for_owner(self, owner_user_id: int) -> list[LightAppBoardRow]:
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM miniapp_boards WHERE owner_user_id = ? ORDER BY updated_at DESC",
                (owner_user_id,),
            ).fetchall()
        return map_rows(rows, LightAppBoardRow)

    def list_shared_for_workspace(self, workspace_id: str) -> list[LightAppBoardRow]:
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM miniapp_boards WHERE workspace_id = ? "
                "AND visibility = 'workspace' ORDER BY updated_at DESC",
                (workspace_id,),
            ).fetchall()
        return map_rows(rows, LightAppBoardRow)

    def count_by_workspace(self, workspace_id: str) -> int:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT COUNT(*) AS n FROM miniapp_boards WHERE workspace_id = ?",
                (workspace_id,),
            ).fetchone()
        return int(row["n"] or 0)

    def detach_workspace(self, workspace_id: str) -> int:
        """Return workspace boards to private personal boards before a purge."""
        with self._db.transaction() as conn:
            cursor = conn.execute(
                "UPDATE miniapp_boards SET workspace_id = NULL, visibility = 'private', "
                "shared_by = NULL, shared_at = NULL, updated_at = ? WHERE workspace_id = ?",
                (now_ts(), workspace_id),
            )
            return int(cursor.rowcount or 0)

    def share(
        self,
        board_id: str,
        *,
        workspace_id: str,
        shared_by: int,
        ts: int | None = None,
    ) -> bool:
        stamp = now_ts() if ts is None else ts
        with self._db.transaction() as conn:
            cursor = conn.execute(
                "UPDATE miniapp_boards SET workspace_id = ?, visibility = 'workspace', "
                "shared_by = ?, shared_at = ?, updated_at = ? WHERE board_id = ?",
                (workspace_id, shared_by, stamp, stamp, board_id),
            )
        return int(cursor.rowcount or 0) > 0

    def unshare(self, board_id: str) -> bool:
        with self._db.transaction() as conn:
            cursor = conn.execute(
                "UPDATE miniapp_boards SET visibility = 'private', updated_at = ? "
                "WHERE board_id = ?",
                (now_ts(), board_id),
            )
        return int(cursor.rowcount or 0) > 0

    def update_metadata(
        self,
        board_id: str,
        *,
        name: str | None = None,
        description: str | None = None,
    ) -> None:
        fields, params = partial_updates([("name", name), ("description", description)])
        if not fields:
            return
        fields.append("updated_at = ?")
        params.append(now_ts())
        params.append(board_id)
        with self._db.transaction() as conn:
            conn.execute(
                f"UPDATE miniapp_boards SET {', '.join(fields)} WHERE board_id = ?",
                params,
            )

    def set_layout(self, board_id: str, layout_json: str, expected_version: int) -> bool:
        """CAS write; false means another tab saved a newer layout."""
        with self._db.transaction() as conn:
            cursor = conn.execute(
                "UPDATE miniapp_boards SET layout_json = ?, version = version + 1, "
                "updated_at = ? WHERE board_id = ? AND version = ?",
                (layout_json, now_ts(), board_id, expected_version),
            )
        return int(cursor.rowcount or 0) > 0

    def delete(self, board_id: str) -> None:
        with self._db.transaction() as conn:
            conn.execute("DELETE FROM miniapp_boards WHERE board_id = ?", (board_id,))
