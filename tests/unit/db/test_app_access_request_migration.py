"""v35 schema: split access-request owners and pending uniqueness (baseline)."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from octop.infra.db import migrate
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.agents import AgentRepo
from octop.infra.db.repos.users import UserRepo


def _version(db: SqlitePool) -> int:
    with db.connect() as conn:
        return int(
            conn.execute(
                "SELECT version FROM _extension_schema WHERE namespace = 'octopos'"
            ).fetchone()[0]
        )


def test_v35_schema_splits_owners_and_indexes_pending(tmp_path: Path) -> None:
    db = SqlitePool(tmp_path / "octop.db")
    migrate.run_migrations(db)
    assert _version(db) == 55

    users = UserRepo(db)
    alice = users.create(username="alice", password_hash="h", role="user")
    bob = users.create(username="bob", password_hash="h", role="user")
    carol = users.create(username="carol", password_hash="h", role="user")
    AgentRepo(db).create(agent_id="ag1", user_id=alice, name="bot")
    with db.transaction() as conn:
        conn.execute(
            "INSERT INTO light_apps("
            "app_id, agent_id, owner_user_id, name, created_at, updated_at"
            ") VALUES ('app1', 'ag1', ?, 'Tracker', 1, 1)",
            (bob,),
        )
        conn.execute(
            "INSERT INTO app_access_requests("
            "request_id, app_id, agent_id, requester_user_id, "
            "app_owner_user_id, agent_owner_user_id, needed, status, created_at"
            ") VALUES ('req_app_1', 'app1', 'ag1', ?, ?, ?, 'view', 'pending', 1)",
            (carol, bob, alice),
        )
    with db.connect() as conn:
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(app_access_requests)")}
        indexes = {
            str(row["name"]) for row in conn.execute("PRAGMA index_list(app_access_requests)")
        }
    assert "owner_user_id" not in columns
    assert {"app_owner_user_id", "agent_owner_user_id"} <= columns
    assert "idx_app_access_requests_pending_app" in indexes
    assert "idx_app_access_requests_pending_agent" in indexes

    # The partial unique index keeps the pending row authoritative.
    with pytest.raises(sqlite3.IntegrityError), db.transaction() as conn:
        conn.execute(
            "INSERT INTO app_access_requests("
            "request_id, app_id, agent_id, requester_user_id, "
            "app_owner_user_id, agent_owner_user_id, needed, status, created_at"
            ") VALUES ('req_dup', 'app1', 'ag1', ?, ?, ?, 'view', 'pending', 4)",
            (carol, bob, alice),
        )


def test_v35_recreates_a_missing_table(tmp_path: Path) -> None:
    db = SqlitePool(tmp_path / "octop.db")
    migrate.run_migrations(db)
    with db.connect() as conn:
        conn.execute("DROP TABLE app_access_requests")

    migrate.run_migrations(db)
    assert _version(db) == 55
    with db.connect() as conn:
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(app_access_requests)")}
    assert {"app_owner_user_id", "agent_owner_user_id"} <= columns
    assert "owner_user_id" not in columns
