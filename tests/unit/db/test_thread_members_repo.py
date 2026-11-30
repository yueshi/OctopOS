"""Persistent shared-thread participants and read markers."""

from __future__ import annotations

from pathlib import Path

import pytest

from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.agents import AgentRepo
from octop.infra.db.repos.thread_members import ThreadMemberRepo
from octop.infra.db.repos.threads import ThreadRepo
from octop.infra.db.repos.users import UserRepo


@pytest.fixture
def world(tmp_path: Path):
    db = SqlitePool(tmp_path / "octop.db")
    run_migrations(db)
    users = UserRepo(db)
    owner_id = users.create(username="owner", password_hash="h", role="user")
    member_id = users.create(username="member", password_hash="h", role="user")
    AgentRepo(db).create(agent_id="a1", user_id=owner_id, name="Agent")
    ThreadRepo(db).insert(
        thread_id="thr_1",
        agent_id="a1",
        user_id=owner_id,
        channel_type="dashboard",
        session_key="a1:dashboard:1:dm",
    )
    return ThreadMemberRepo(db), owner_id, member_id


def test_upsert_preserves_read_marker_and_updates_role(world) -> None:
    repo, owner_id, member_id = world
    repo.upsert("thr_1", owner_id, role="owner", last_read_seq=3)
    repo.upsert("thr_1", member_id, role="member", last_read_seq=5)

    repo.upsert("thr_1", member_id, role="admin")
    member = repo.get("thr_1", member_id)
    assert member is not None
    assert member.role == "admin"
    assert member.last_read_seq == 5

    repo.mark_read("thr_1", member_id, 9)
    assert repo.get("thr_1", member_id).last_read_seq == 9  # type: ignore[union-attr]
    assert [m.user_id for m in repo.list_for_thread("thr_1")] == [owner_id, member_id]
