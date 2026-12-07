"""Collaboration workspace and membership table access.

A workspace is a collaboration boundary (not a tenant). Every platform member
gets a system-managed personal workspace ``ws_u<user_id>``; team workspaces use
``ws_<ulid>``. Authorization lives in ``infra/workspaces`` — this module only
reads and writes rows.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import (
    UNSET,
    DbRow,
    insert_returning_id,
    map_rows,
    now_ts,
    optional_updates,
)
from octop.infra.utils.ulid import new_ulid

WORKSPACE_KIND_PERSONAL = "personal"
WORKSPACE_KIND_TEAM = "team"
WORKSPACE_KINDS = (WORKSPACE_KIND_PERSONAL, WORKSPACE_KIND_TEAM)

WORKSPACE_STATUS_ACTIVE = "active"
WORKSPACE_STATUS_ARCHIVED = "archived"
WORKSPACE_STATUSES = (WORKSPACE_STATUS_ACTIVE, WORKSPACE_STATUS_ARCHIVED)

WORKSPACE_ROLE_OWNER = "owner"
WORKSPACE_ROLE_ADMIN = "admin"
WORKSPACE_ROLE_MEMBER = "member"
WORKSPACE_ROLE_VIEWER = "viewer"
WORKSPACE_ROLES = (
    WORKSPACE_ROLE_OWNER,
    WORKSPACE_ROLE_ADMIN,
    WORKSPACE_ROLE_MEMBER,
    WORKSPACE_ROLE_VIEWER,
)
# Higher wins. Used for "is this role at least admin?" checks and MiniApp
# ceilings later; never compare role strings directly.
WORKSPACE_ROLE_RANK = {
    WORKSPACE_ROLE_VIEWER: 0,
    WORKSPACE_ROLE_MEMBER: 1,
    WORKSPACE_ROLE_ADMIN: 2,
    WORKSPACE_ROLE_OWNER: 3,
}

MEMBER_STATUS_ACTIVE = "active"
MEMBER_STATUS_REMOVED = "removed"
MEMBER_STATUSES = (MEMBER_STATUS_ACTIVE, MEMBER_STATUS_REMOVED)

PERSONAL_WORKSPACE_PREFIX = "ws_u"
TEAM_WORKSPACE_PREFIX = "ws_"


def personal_workspace_id(user_id: int) -> str:
    return f"{PERSONAL_WORKSPACE_PREFIX}{user_id}"


def new_team_workspace_id() -> str:
    return f"{TEAM_WORKSPACE_PREFIX}{new_ulid()}"


def ensure_personal_workspace_conn(conn: Any, user_id: int, *, ts: int | None = None) -> str:
    """Create the personal workspace + owner row inside an existing transaction.

    Idempotent: safe to call when a user row is created (invite redemption, user
    creation) and on every boot through ``_ensure_workspace_schema``. The caller
    must have established that ``user_id`` is a platform member.
    """
    workspace_id = personal_workspace_id(user_id)
    stamp = now_ts() if ts is None else ts
    conn.execute(
        "INSERT INTO workspaces("
        "workspace_id, name, kind, created_by_user_id, status, settings_json, "
        "created_at, updated_at"
        ") VALUES (?, '', 'personal', ?, 'active', '{}', ?, ?) "
        "ON CONFLICT(workspace_id) DO NOTHING",
        (workspace_id, user_id, stamp, stamp),
    )
    conn.execute(
        "INSERT INTO workspace_members("
        "workspace_id, user_id, role, status, joined_at, created_at, updated_at"
        ") VALUES (?, ?, 'owner', 'active', ?, ?, ?) "
        "ON CONFLICT(workspace_id, user_id) DO NOTHING",
        (workspace_id, user_id, stamp, stamp, stamp),
    )
    return workspace_id


@dataclass(frozen=True)
class WorkspaceRow:
    pk: int
    workspace_id: str
    name: str
    kind: str
    created_by_user_id: int | None
    status: str
    settings_json: str
    created_at: int
    updated_at: int

    @classmethod
    def from_row(cls, r: DbRow) -> WorkspaceRow:
        return cls(
            pk=int(r["id"]),
            workspace_id=str(r["workspace_id"]),
            name=str(r["name"] or ""),
            kind=str(r["kind"] or WORKSPACE_KIND_TEAM),
            created_by_user_id=(
                int(r["created_by_user_id"]) if r["created_by_user_id"] is not None else None
            ),
            status=str(r["status"] or WORKSPACE_STATUS_ACTIVE),
            settings_json=str(r["settings_json"] or "{}"),
            created_at=int(r["created_at"]),
            updated_at=int(r["updated_at"]),
        )

    @property
    def is_personal(self) -> bool:
        return self.kind == WORKSPACE_KIND_PERSONAL


@dataclass(frozen=True)
class WorkspaceMemberRow:
    pk: int
    workspace_id: str
    user_id: int
    role: str
    status: str
    invited_by: int | None
    joined_at: int
    created_at: int
    updated_at: int

    @classmethod
    def from_row(cls, r: DbRow) -> WorkspaceMemberRow:
        return cls(
            pk=int(r["id"]),
            workspace_id=str(r["workspace_id"]),
            user_id=int(r["user_id"]),
            role=str(r["role"] or WORKSPACE_ROLE_MEMBER),
            status=str(r["status"] or MEMBER_STATUS_ACTIVE),
            invited_by=int(r["invited_by"]) if r["invited_by"] is not None else None,
            joined_at=int(r["joined_at"]),
            created_at=int(r["created_at"]),
            updated_at=int(r["updated_at"]),
        )


class WorkspaceRepo:
    def __init__(self, db: DatabasePool) -> None:
        self._db = db

    # ----- workspaces -----------------------------------------------------

    def create(
        self,
        *,
        workspace_id: str,
        name: str,
        kind: str = WORKSPACE_KIND_TEAM,
        created_by_user_id: int | None,
        settings_json: str = "{}",
    ) -> WorkspaceRow:
        clean_kind = kind if kind in WORKSPACE_KINDS else WORKSPACE_KIND_TEAM
        ts = now_ts()
        with self._db.transaction() as conn:
            insert_returning_id(
                conn,
                "INSERT INTO workspaces("
                "workspace_id, name, kind, created_by_user_id, status, settings_json, "
                "created_at, updated_at"
                ") VALUES (?, ?, ?, ?, 'active', ?, ?, ?)",
                (workspace_id, name, clean_kind, created_by_user_id, settings_json, ts, ts),
            )
        row = self.get(workspace_id)
        if row is None:
            raise RuntimeError(f"workspace insert failed: {workspace_id}")
        return row

    def get(self, workspace_id: str) -> WorkspaceRow | None:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM workspaces WHERE workspace_id = ?", (workspace_id,)
            ).fetchone()
        return WorkspaceRow.from_row(row) if row else None

    def list_all(self, *, include_archived: bool = True) -> list[WorkspaceRow]:
        sql = "SELECT * FROM workspaces"
        if not include_archived:
            sql += " WHERE status = 'active'"
        sql += " ORDER BY kind ASC, created_at ASC, id ASC"
        with self._db.connect() as conn:
            rows = conn.execute(sql).fetchall()
        return map_rows(rows, WorkspaceRow)

    def list_for_user(
        self, user_id: int, *, include_archived: bool = True
    ) -> list[tuple[WorkspaceRow, str]]:
        """``(workspace, member_role)`` for every active membership."""
        sql = (
            "SELECT w.*, m.role AS member_role FROM workspaces w "
            "INNER JOIN workspace_members m ON m.workspace_id = w.workspace_id "
            "WHERE m.user_id = ? AND m.status = 'active'"
        )
        if not include_archived:
            sql += " AND w.status = 'active'"
        sql += " ORDER BY w.kind ASC, w.created_at ASC, w.id ASC"
        with self._db.connect() as conn:
            rows = conn.execute(sql, (user_id,)).fetchall()
        return [(WorkspaceRow.from_row(r), str(r["member_role"])) for r in rows]

    def count_team_workspaces_for_user(self, user_id: int) -> int:
        """Active team workspaces the user belongs to (personal spaces excluded)."""
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT COUNT(*) AS c FROM workspaces w "
                "INNER JOIN workspace_members m ON m.workspace_id = w.workspace_id "
                "WHERE m.user_id = ? AND m.status = 'active' "
                "AND w.kind = 'team' AND w.status = 'active'",
                (user_id,),
            ).fetchone()
        return int(row["c"]) if row is not None else 0

    def update(
        self,
        workspace_id: str,
        *,
        name: str | None | object = UNSET,
        status: str | None | object = UNSET,
        settings_json: str | object = UNSET,
    ) -> WorkspaceRow | None:
        clauses, params = optional_updates(
            [
                ("name", name),
                ("status", status),
                ("settings_json", settings_json),
            ]
        )
        clauses.append("updated_at = ?")
        params.append(now_ts())
        params.append(workspace_id)
        with self._db.transaction() as conn:
            conn.execute(
                f"UPDATE workspaces SET {', '.join(clauses)} WHERE workspace_id = ?",
                params,
            )
        return self.get(workspace_id)

    def delete(self, workspace_id: str) -> bool:
        """Delete a workspace row and cascade its collaboration tables.

        Team deletion is gated by ``WorkspaceService.purge_archived`` (archived
        and empty); this also remains the rollback path for a partially created
        workspace.
        """
        with self._db.transaction() as conn:
            cursor = conn.execute("DELETE FROM workspaces WHERE workspace_id = ?", (workspace_id,))
        return int(cursor.rowcount or 0) > 0

    def delete_personal_workspace(self, user_id: int) -> bool:
        """Remove a user's personal workspace; returns True when a row was deleted."""
        with self._db.transaction() as conn:
            cursor = conn.execute(
                "DELETE FROM workspaces WHERE workspace_id = ? AND kind = 'personal'",
                (personal_workspace_id(user_id),),
            )
        return int(cursor.rowcount or 0) > 0

    # ----- members --------------------------------------------------------

    def list_members(
        self, workspace_id: str, *, include_removed: bool = False
    ) -> list[WorkspaceMemberRow]:
        sql = "SELECT * FROM workspace_members WHERE workspace_id = ?"
        if not include_removed:
            sql += " AND status = 'active'"
        sql += (
            " ORDER BY CASE role "
            "WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 ELSE 3 END, "
            "joined_at ASC, id ASC"
        )
        with self._db.connect() as conn:
            rows = conn.execute(sql, (workspace_id,)).fetchall()
        return map_rows(rows, WorkspaceMemberRow)

    def get_member(self, workspace_id: str, user_id: int) -> WorkspaceMemberRow | None:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM workspace_members WHERE workspace_id = ? AND user_id = ?",
                (workspace_id, user_id),
            ).fetchone()
        return WorkspaceMemberRow.from_row(row) if row else None

    def count_active_owners(self, workspace_id: str) -> int:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT COUNT(*) AS c FROM workspace_members "
                "WHERE workspace_id = ? AND role = 'owner' AND status = 'active'",
                (workspace_id,),
            ).fetchone()
        return int(row["c"]) if row is not None else 0

    def upsert_member(
        self,
        *,
        workspace_id: str,
        user_id: int,
        role: str,
        invited_by: int | None = None,
        status: str = MEMBER_STATUS_ACTIVE,
    ) -> WorkspaceMemberRow:
        with self._db.transaction() as conn:
            self.upsert_member_conn(
                conn,
                workspace_id=workspace_id,
                user_id=user_id,
                role=role,
                invited_by=invited_by,
                status=status,
            )
        member = self.get_member(workspace_id, user_id)
        if member is None:
            raise RuntimeError(f"workspace member upsert failed: {workspace_id}/{user_id}")
        return member

    def upsert_member_conn(
        self,
        conn: Any,
        *,
        workspace_id: str,
        user_id: int,
        role: str,
        invited_by: int | None = None,
        status: str = MEMBER_STATUS_ACTIVE,
        ts: int | None = None,
    ) -> None:
        """Upsert a member inside a caller-owned transaction."""
        stamp = now_ts() if ts is None else ts
        conn.execute(
            "INSERT INTO workspace_members("
            "workspace_id, user_id, role, status, invited_by, joined_at, "
            "created_at, updated_at"
            ") VALUES (?, ?, ?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(workspace_id, user_id) DO UPDATE SET "
            "role = excluded.role, status = excluded.status, "
            "invited_by = excluded.invited_by, joined_at = excluded.joined_at, "
            "updated_at = excluded.updated_at",
            (workspace_id, user_id, role, status, invited_by, stamp, stamp, stamp),
        )

    def update_member_role(
        self, workspace_id: str, user_id: int, role: str
    ) -> WorkspaceMemberRow | None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE workspace_members SET role = ?, updated_at = ? "
                "WHERE workspace_id = ? AND user_id = ?",
                (role, now_ts(), workspace_id, user_id),
            )
        return self.get_member(workspace_id, user_id)

    def set_member_status(
        self, workspace_id: str, user_id: int, status: str
    ) -> WorkspaceMemberRow | None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE workspace_members SET status = ?, updated_at = ? "
                "WHERE workspace_id = ? AND user_id = ?",
                (status, now_ts(), workspace_id, user_id),
            )
        return self.get_member(workspace_id, user_id)

    # ----- member removal / resource transfer ----------------------------

    def list_owned_agent_ids(self, workspace_id: str, user_id: int) -> list[str]:
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT agent_id FROM agents WHERE user_id = ? AND workspace_id = ?",
                (user_id, workspace_id),
            ).fetchall()
        return [str(r["agent_id"]) for r in rows]

    def removal_counts(self, workspace_id: str, user_id: int) -> dict[str, int]:
        """Resource counts that block removing *user_id* from *workspace_id*."""
        with self._db.connect() as conn:
            agent_count = int(
                conn.execute(
                    "SELECT COUNT(*) FROM agents WHERE user_id = ? AND workspace_id = ?",
                    (user_id, workspace_id),
                ).fetchone()[0]
            )
            app_count = int(
                conn.execute(
                    "SELECT COUNT(*) FROM light_apps WHERE owner_user_id = ? AND workspace_id = ?",
                    (user_id, workspace_id),
                ).fetchone()[0]
            )
            row_count = int(
                conn.execute(
                    "SELECT COUNT(*) FROM light_app_rows r "
                    "WHERE COALESCE(r.row_owner_user_id, r.created_by) = ? "
                    "AND r.app_id IN ("
                    "  SELECT app_id FROM light_apps WHERE workspace_id = ?"
                    ")",
                    (user_id, workspace_id),
                ).fetchone()[0]
            )
            cron_count = int(
                conn.execute(
                    "SELECT COUNT(*) FROM cron_jobs WHERE user_id = ? "
                    "AND agent_id IN ("
                    "  SELECT agent_id FROM agents WHERE user_id = ? AND workspace_id = ?"
                    ")",
                    (user_id, user_id, workspace_id),
                ).fetchone()[0]
            )
            channel_count = int(
                conn.execute(
                    "SELECT COUNT(*) FROM channels WHERE user_id = ? "
                    "AND agent_id IN ("
                    "  SELECT agent_id FROM agents WHERE user_id = ? AND workspace_id = ?"
                    ")",
                    (user_id, user_id, workspace_id),
                ).fetchone()[0]
            )
        return {
            "agents": agent_count,
            "apps": app_count,
            "rows": row_count,
            "cron_jobs": cron_count,
            "channels": channel_count,
        }

    def agent_name_conflict(
        self, workspace_id: str, from_user_id: int, to_user_id: int
    ) -> str | None:
        """First agent name that would collide after transferring ownership."""
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT a.name AS name FROM agents a "
                "INNER JOIN agents b ON b.user_id = ? AND b.name = a.name "
                "WHERE a.user_id = ? AND a.workspace_id = ? "
                "LIMIT 1",
                (to_user_id, from_user_id, workspace_id),
            ).fetchone()
        return str(row["name"]) if row is not None else None

    def transfer_owned_resources(
        self, workspace_id: str, from_user_id: int, to_user_id: int
    ) -> None:
        """Move workspace-owned resources to another member in one transaction.

        Bound cron jobs and channels are disabled rather than silently rebound:
        they may hold the removed member's credentials and trigger sessions.
        """
        ts = now_ts()
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE cron_jobs SET enabled = 0, updated_at = ? WHERE user_id = ? "
                "AND agent_id IN ("
                "  SELECT agent_id FROM agents WHERE user_id = ? AND workspace_id = ?"
                ")",
                (ts, from_user_id, from_user_id, workspace_id),
            )
            conn.execute(
                "UPDATE channels SET enabled = 0, updated_at = ? WHERE user_id = ? "
                "AND agent_id IN ("
                "  SELECT agent_id FROM agents WHERE user_id = ? AND workspace_id = ?"
                ")",
                (ts, from_user_id, from_user_id, workspace_id),
            )
            conn.execute(
                "UPDATE light_app_rows SET row_owner_user_id = ?, updated_at = ? "
                "WHERE COALESCE(row_owner_user_id, created_by) = ? "
                "AND app_id IN (SELECT app_id FROM light_apps WHERE workspace_id = ?)",
                (to_user_id, ts, from_user_id, workspace_id),
            )
            conn.execute(
                "UPDATE light_apps SET owner_user_id = ?, updated_at = ? "
                "WHERE owner_user_id = ? AND workspace_id = ?",
                (to_user_id, ts, from_user_id, workspace_id),
            )
            # Connectors are user-scoped credentials. Do not silently switch a
            # transferred agent to the recipient's connectors; clear the binding
            # so the new owner must re-attach explicitly.
            conn.execute(
                "UPDATE agents SET mcp_servers = NULL WHERE user_id = ? AND workspace_id = ?",
                (from_user_id, workspace_id),
            )
            conn.execute(
                "UPDATE agents SET user_id = ?, updated_at = ? "
                "WHERE user_id = ? AND workspace_id = ?",
                (to_user_id, ts, from_user_id, workspace_id),
            )

    def transfer_agents(
        self,
        source_workspace_id: str,
        target_workspace_id: str,
        agent_ids: Sequence[str],
    ) -> int:
        """Move the given agents between workspaces; returns the rows updated."""
        if not agent_ids:
            return 0
        placeholders = ", ".join("?" * len(agent_ids))
        with self._db.transaction() as conn:
            cursor = conn.execute(
                f"UPDATE agents SET workspace_id = ?, updated_at = ? "
                f"WHERE workspace_id = ? AND agent_id IN ({placeholders})",
                (
                    target_workspace_id,
                    now_ts(),
                    source_workspace_id,
                    *agent_ids,
                ),
            )
            return int(cursor.rowcount or 0)

    # ----- personal workspace lifecycle ----------------------------------

    def ensure_personal_workspace(self, user_id: int) -> WorkspaceRow | None:
        """Create/repair ``user_id``'s personal workspace.

        Returns ``None`` for missing users and guests: guests are app-scoped and
        never become workspace members. Set-based startup repair covers users
        created outside this call (setup wizard, backups, direct SQL).
        """
        with self._db.connect() as conn:
            row = conn.execute("SELECT kind FROM users WHERE id = ?", (user_id,)).fetchone()
        if row is None:
            return None
        if str(row["kind"] or "member") != "member":
            return None
        with self._db.transaction() as conn:
            ensure_personal_workspace_conn(conn, user_id)
        return self.get(personal_workspace_id(user_id))
