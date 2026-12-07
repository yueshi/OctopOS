"""octop workspace — local collaboration workspace management."""

from __future__ import annotations

import json as _json
import sys
from typing import Any

import click

from octop.cli.support.ctx import json_output_enabled
from octop.cli.support.errors import fail_octop
from octop.infra.errors import OctopError


@click.group()
def workspace() -> None:
    """Collaboration workspace commands (local DB)."""


def _echo_json(payload: Any) -> None:
    click.echo(_json.dumps(payload, indent=2, ensure_ascii=False))


def _table(title: str, columns: list[str], rows: list[list[str]]) -> None:
    from rich.console import Console
    from rich.table import Table

    table = Table(title=title)
    for column in columns:
        table.add_column(column)
    for row in rows:
        table.add_row(*row)
    Console(file=sys.stdout).print(table)


@workspace.command("list")
@click.option("--user", "as_user", default=None, help="Act as this local username.")
def list_workspaces(as_user: str | None) -> None:
    """List personal and team workspaces visible to the user."""
    from octop.cli.support.workspace_ops import list_workspaces_offline

    try:
        rows = list_workspaces_offline(as_user=as_user)
    except OctopError as exc:
        fail_octop(exc)
    if json_output_enabled():
        _echo_json(rows)
        return
    _table(
        "Workspaces",
        ["workspace_id", "name", "kind", "role", "status"],
        [
            [
                str(row["workspace_id"]),
                str(row["name"] or "-"),
                str(row["kind"]),
                str(row["role"] or "-"),
                str(row["status"]),
            ]
            for row in rows
        ],
    )


@workspace.command("show")
@click.argument("workspace_id")
@click.option("--user", "as_user", default=None, help="Act as this local username.")
def show_workspace(workspace_id: str, as_user: str | None) -> None:
    """Show one workspace with members and resource counts."""
    from octop.cli.support.workspace_ops import show_workspace_offline

    try:
        row = show_workspace_offline(workspace_id, as_user=as_user)
    except OctopError as exc:
        fail_octop(exc)
    if json_output_enabled():
        _echo_json(row)
        return
    click.echo(f"{row['workspace_id']}  {row['name'] or '-'}")
    click.echo(
        f"kind={row['kind']}  status={row['status']}  role={row['role'] or '-'}  "
        f"agents={row['agent_count']}  apps={row['app_count']}"
    )
    _table(
        "Members",
        ["user_id", "username", "role", "status"],
        [
            [
                str(member["user_id"]),
                str(member["username"] or "-"),
                str(member["role"]),
                str(member["status"]),
            ]
            for member in row["members"]
        ],
    )


@workspace.command("create")
@click.argument("name")
@click.option("--user", "as_user", default=None, help="Act as this local username.")
def create_workspace(name: str, as_user: str | None) -> None:
    """Create a team workspace owned by the acting user."""
    from octop.cli.support.workspace_ops import create_workspace_offline

    try:
        row = create_workspace_offline(name, as_user=as_user)
    except OctopError as exc:
        fail_octop(exc)
    if json_output_enabled():
        _echo_json(row)
        return
    click.echo(f"created {row['workspace_id']}  {row['name']}")


@workspace.command("members")
@click.argument("workspace_id")
@click.option("--user", "as_user", default=None, help="Act as this local username.")
def list_members(workspace_id: str, as_user: str | None) -> None:
    """List active members of a workspace."""
    from octop.cli.support.workspace_ops import list_members_offline

    try:
        rows = list_members_offline(workspace_id, as_user=as_user)
    except OctopError as exc:
        fail_octop(exc)
    if json_output_enabled():
        _echo_json(rows)
        return
    _table(
        "Members",
        ["user_id", "username", "role", "status", "joined_at"],
        [
            [
                str(row["user_id"]),
                str(row["username"] or "-"),
                str(row["role"]),
                str(row["status"]),
                str(row["joined_at"]),
            ]
            for row in rows
        ],
    )
