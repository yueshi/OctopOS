"""P1 write-path tagging: usage and audit rows carry a workspace id."""

from __future__ import annotations

from pathlib import Path

from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.agents import AgentRepo
from octop.infra.db.repos.audit import AuditRepo
from octop.infra.db.repos.usage import UsageRepo
from octop.infra.db.repos.users import UserRepo
from octop.infra.db.repos.workspaces import WorkspaceRepo


def test_usage_and_audit_tag_the_workspace(tmp_path: Path) -> None:
    db = SqlitePool(tmp_path / "octop.db")
    run_migrations(db)
    uid = UserRepo(db).create(username="u", password_hash="h", role="user")
    workspace = WorkspaceRepo(db).ensure_personal_workspace(uid)
    assert workspace is not None
    AgentRepo(db).create(agent_id="agent-a", user_id=uid, name="Agent A")

    AuditRepo(db).write(
        actor="u",
        action="workspace.file.write",
        target="notes.txt",
        workspace_id=workspace.workspace_id,
    )
    UsageRepo(db).record(
        agent_id="agent-a",
        user_id=uid,
        input_tokens=10,
        output_tokens=5,
        workspace_id=workspace.workspace_id,
        billing_subject="workspace",
    )

    with db.connect() as conn:
        audit = conn.execute(
            "SELECT workspace_id FROM audit_log WHERE action = 'workspace.file.write'"
        ).fetchone()
        usage = conn.execute("SELECT workspace_id, billing_subject FROM usage_log").fetchone()
    assert audit["workspace_id"] == workspace.workspace_id
    assert usage["workspace_id"] == workspace.workspace_id
    assert usage["billing_subject"] == "workspace"
