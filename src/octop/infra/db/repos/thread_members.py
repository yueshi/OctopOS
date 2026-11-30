"""Thread participants and per-member read markers (P3b)."""

from __future__ import annotations

from dataclasses import dataclass

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow, map_rows, now_ts


@dataclass(frozen=True)
class ThreadMemberRow:
    id: int
    thread_id: str
    user_id: int
    role: str
    last_read_seq: int
    joined_at: int
    last_active: int

    @classmethod
    def from_row(cls, r: DbRow) -> ThreadMemberRow:
        return cls(
            id=int(r["id"]),
            thread_id=str(r["thread_id"]),
            user_id=int(r["user_id"]),
            role=str(r["role"] or "member"),
            last_read_seq=int(r["last_read_seq"] or 0),
            joined_at=int(r["joined_at"]),
            last_active=int(r["last_active"] or 0),
        )


class ThreadMemberRepo:
    def __init__(self, db: DatabasePool) -> None:
        self._db = db

    def upsert(
        self,
        thread_id: str,
        user_id: int,
        *,
        role: str = "member",
        last_read_seq: int | None = None,
        touch: bool = True,
    ) -> None:
        """Join or refresh one member.

        ``last_read_seq`` stays untouched when omitted so a routine turn does
        not silently mark older messages read.
        """
        ts = now_ts()
        read_seq_clause = (
            ", last_read_seq = excluded.last_read_seq" if last_read_seq is not None else ""
        )
        active_clause = ", last_active = excluded.last_active" if touch else ""
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO thread_members("
                "thread_id, user_id, role, last_read_seq, joined_at, last_active"
                ") VALUES (?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(thread_id, user_id) DO UPDATE SET "
                "role = excluded.role"
                f"{read_seq_clause}{active_clause}",
                (
                    thread_id,
                    user_id,
                    role,
                    last_read_seq or 0,
                    ts,
                    ts if touch else 0,
                ),
            )

    def get(self, thread_id: str, user_id: int) -> ThreadMemberRow | None:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM thread_members WHERE thread_id = ? AND user_id = ?",
                (thread_id, user_id),
            ).fetchone()
        return ThreadMemberRow.from_row(row) if row else None

    def list_for_thread(self, thread_id: str) -> list[ThreadMemberRow]:
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM thread_members WHERE thread_id = ? ORDER BY joined_at ASC, id ASC",
                (thread_id,),
            ).fetchall()
        return map_rows(rows, ThreadMemberRow)

    def mark_read(self, thread_id: str, user_id: int, seq: int) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE thread_members SET last_read_seq = ?, last_active = ? "
                "WHERE thread_id = ? AND user_id = ?",
                (max(0, seq), now_ts(), thread_id, user_id),
            )

    def delete(self, thread_id: str, user_id: int) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "DELETE FROM thread_members WHERE thread_id = ? AND user_id = ?",
                (thread_id, user_id),
            )


__all__ = ["ThreadMemberRepo", "ThreadMemberRow"]
