"""Workspace invite-link table access. Only token hashes are stored."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow, map_rows, now_ts
from octop.infra.utils.ulid import new_ulid

INVITE_STATUS_ACTIVE = "active"
INVITE_STATUS_REVOKED = "revoked"
INVITE_STATUS_EXHAUSTED = "exhausted"


def new_invite_id() -> str:
    return f"wsi_{new_ulid()}"


@dataclass(frozen=True)
class WorkspaceInviteRow:
    pk: int
    invite_id: str
    workspace_id: str
    token_hash: str
    role: str
    created_by: int
    expires_at: int | None
    max_uses: int
    used_count: int
    status: str
    created_at: int
    updated_at: int

    @classmethod
    def from_row(cls, r: DbRow) -> WorkspaceInviteRow:
        return cls(
            pk=int(r["id"]),
            invite_id=str(r["invite_id"]),
            workspace_id=str(r["workspace_id"]),
            token_hash=str(r["token_hash"]),
            role=str(r["role"] or "member"),
            created_by=int(r["created_by"]),
            expires_at=int(r["expires_at"]) if r["expires_at"] is not None else None,
            max_uses=int(r["max_uses"] or 1),
            used_count=int(r["used_count"] or 0),
            status=str(r["status"] or INVITE_STATUS_ACTIVE),
            created_at=int(r["created_at"]),
            updated_at=int(r["updated_at"]),
        )

    def usable(self, *, now: int | None = None) -> bool:
        ts = now_ts() if now is None else now
        if self.status != INVITE_STATUS_ACTIVE:
            return False
        if self.expires_at is not None and self.expires_at <= ts:
            return False
        return self.used_count < self.max_uses


class WorkspaceInviteRepo:
    def __init__(self, db: DatabasePool) -> None:
        self._db = db

    def create(
        self,
        *,
        workspace_id: str,
        token_hash: str,
        role: str,
        created_by: int,
        expires_at: int | None,
        max_uses: int = 1,
    ) -> WorkspaceInviteRow:
        ts = now_ts()
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO workspace_invites("
                "invite_id, workspace_id, token_hash, role, created_by, expires_at, "
                "max_uses, used_count, status, created_at, updated_at"
                ") VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'active', ?, ?)",
                (
                    new_invite_id(),
                    workspace_id,
                    token_hash,
                    role,
                    created_by,
                    expires_at,
                    max_uses,
                    ts,
                    ts,
                ),
            )
        row = self.get_by_hash(token_hash)
        if row is None:
            raise RuntimeError("workspace invite insert failed")
        return row

    def get(self, invite_id: str) -> WorkspaceInviteRow | None:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM workspace_invites WHERE invite_id = ?", (invite_id,)
            ).fetchone()
        return WorkspaceInviteRow.from_row(row) if row else None

    def get_by_hash(self, token_hash: str) -> WorkspaceInviteRow | None:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM workspace_invites WHERE token_hash = ?", (token_hash,)
            ).fetchone()
        return WorkspaceInviteRow.from_row(row) if row else None

    def list_for_workspace(self, workspace_id: str) -> list[WorkspaceInviteRow]:
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM workspace_invites WHERE workspace_id = ? "
                "ORDER BY created_at DESC, id DESC",
                (workspace_id,),
            ).fetchall()
        return map_rows(rows, WorkspaceInviteRow)

    def revoke(self, invite_id: str) -> WorkspaceInviteRow | None:
        ts = now_ts()
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE workspace_invites SET status = 'revoked', updated_at = ? "
                "WHERE invite_id = ? AND status = 'active'",
                (ts, invite_id),
            )
        return self.get(invite_id)

    def consume_conn(self, conn: Any, invite_id: str, *, now: int | None = None) -> bool:
        ts = now_ts() if now is None else now
        cursor = conn.execute(
            "UPDATE workspace_invites SET used_count = used_count + 1, "
            "status = CASE WHEN used_count + 1 >= max_uses THEN 'exhausted' ELSE status END, "
            "updated_at = ? WHERE invite_id = ? AND status = 'active' "
            "AND used_count < max_uses "
            "AND (expires_at IS NULL OR expires_at > ?)",
            (ts, invite_id, ts),
        )
        return int(cursor.rowcount or 0) > 0


__all__ = [
    "INVITE_STATUS_ACTIVE",
    "INVITE_STATUS_EXHAUSTED",
    "INVITE_STATUS_REVOKED",
    "WorkspaceInviteRepo",
    "WorkspaceInviteRow",
    "new_invite_id",
]
