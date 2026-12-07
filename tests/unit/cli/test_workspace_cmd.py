"""Tests for the offline `octop workspace` commands."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from click.testing import CliRunner

from octop.cli.main import cli
from octop.cli.support.db import open_cli_services
from octop.infra.errors import OctopError
from octop.infra.users.password import hash_password
from octop.infra.workspaces.service import WorkspaceService


@pytest.fixture
def fake_home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))
    runner = CliRunner()
    result = runner.invoke(
        cli,
        ["init", "--admin-username", "alice", "--admin-password", "TestPass12", "--yes"],
    )
    assert result.exit_code == 0, result.output
    with open_cli_services(tmp_path / ".octop") as services:
        services.user_repo.create(
            username="bob",
            password_hash=hash_password("TestPass12"),
            role="user",
        )
    return tmp_path


def _team_id(home: Path) -> str:
    with open_cli_services(home / ".octop") as services:
        alice = services.user_repo.get_by_username("alice")
        assert alice is not None
        return WorkspaceService(services).create_team(alice.id, "Team A").workspace_id


def test_workspace_list_create_show_members(fake_home: Path) -> None:
    from octop.cli.support.workspace_ops import (
        create_workspace_offline,
        list_members_offline,
        list_workspaces_offline,
        show_workspace_offline,
    )

    home = fake_home / ".octop"
    rows = list_workspaces_offline(as_user="alice", home=home)
    assert rows
    assert any(row["kind"] == "personal" and row["role"] == "owner" for row in rows)

    created = create_workspace_offline("Team A", as_user="alice", home=home)
    assert created["kind"] == "team"
    assert created["role"] == "owner"
    listed = list_workspaces_offline(as_user="alice", home=home)
    assert created["workspace_id"] in {row["workspace_id"] for row in listed}

    detail = show_workspace_offline(created["workspace_id"], as_user="alice", home=home)
    assert detail["workspace_id"] == created["workspace_id"]
    assert detail["agent_count"] == 0
    assert [member["username"] for member in detail["members"]] == ["alice"]

    members = list_members_offline(created["workspace_id"], as_user="alice", home=home)
    assert [(member["username"], member["role"]) for member in members] == [("alice", "owner")]


def test_workspace_cli_json_output(fake_home: Path) -> None:
    ws_id = _team_id(fake_home)
    runner = CliRunner()
    result = runner.invoke(
        cli,
        ["--json", "workspace", "list", "--user", "alice"],
    )
    assert result.exit_code == 0, result.output
    rows = json.loads(result.output)
    assert {row["workspace_id"] for row in rows} >= {ws_id}

    result = runner.invoke(
        cli,
        ["--json", "workspace", "members", ws_id, "--user", "alice"],
    )
    assert result.exit_code == 0, result.output
    assert json.loads(result.output)[0]["username"] == "alice"


def test_workspace_requires_acting_user(fake_home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from octop.cli.support import workspace_ops

    monkeypatch.setattr(workspace_ops, "resolve_cli_user_id", lambda *_a, **_k: None)
    with pytest.raises(OctopError, match="user required"):
        workspace_ops.list_workspaces_offline(
            as_user=None,
            home=fake_home / ".octop",
        )


def test_root_help_lists_workspace() -> None:
    result = CliRunner().invoke(cli, ["--help"])
    assert result.exit_code == 0
    assert "workspace" in result.output
