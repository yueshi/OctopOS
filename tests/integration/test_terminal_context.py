"""Integration tests for GET /api/agents/{agent_id}/terminal/context."""

from __future__ import annotations

from typing import Any

import httpx
import pytest

from tests.support.auth import create_agent, create_user


@pytest.fixture
async def terminal_env(env_terminal):
    yield env_terminal


@pytest.mark.anyio
async def test_context_requires_admin_even_with_terminal_permission(
    env_with_main_agent: tuple[httpx.AsyncClient, Any, dict[str, str], str],
) -> None:
    """A non-admin holding the old ``terminal`` permission is still refused."""
    client, _srv, admin_auth, _agent_id = env_with_main_agent
    alice_auth = await create_user(
        client,
        admin_auth,
        username="alice",
        permissions=["terminal"],
    )
    agent_id = await create_agent(client, alice_auth)
    resp = await client.get(
        f"/api/agents/{agent_id}/terminal/context",
        headers=alice_auth,
    )
    assert resp.status_code == 403


@pytest.mark.anyio
async def test_context_admin_cannot_read_another_admins_agent(
    env_with_main_agent: tuple[httpx.AsyncClient, Any, dict[str, str], str],
) -> None:
    """Admins may only open terminals for agents they created themselves."""
    client, _srv, admin_auth, agent_id = env_with_main_agent
    bob_auth = await create_user(
        client,
        admin_auth,
        username="bob",
        role="admin",
    )
    resp = await client.get(
        f"/api/agents/{agent_id}/terminal/context",
        headers=bob_auth,
    )
    assert resp.status_code == 403


@pytest.mark.anyio
async def test_context_returns_expected_fields(terminal_env: Any) -> None:
    _srv, app, tok, agent_id = terminal_env
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app),
        base_url="http://testserver",
    ) as c:
        resp = await c.get(
            f"/api/agents/{agent_id}/terminal/context",
            headers={"Authorization": f"Bearer {tok}"},
        )
    assert resp.status_code == 200
    data = resp.json()
    for key in (
        "os",
        "shell",
        "hostname",
        "username",
        "workspace_dir",
        "agent_id",
        "agent_name",
        "terminal_supported",
        "terminal_unsupported_reason",
    ):
        assert key in data, f"missing field: {key}"
    assert data["agent_id"] == agent_id
    assert isinstance(data["terminal_supported"], bool)


@pytest.mark.anyio
async def test_context_requires_auth(terminal_env: Any) -> None:
    _srv, app, _tok, agent_id = terminal_env
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app),
        base_url="http://testserver",
    ) as c:
        resp = await c.get(f"/api/agents/{agent_id}/terminal/context")
    assert resp.status_code == 401


@pytest.mark.anyio
async def test_context_unknown_agent(terminal_env: Any) -> None:
    _srv, app, tok, _aid = terminal_env
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app),
        base_url="http://testserver",
    ) as c:
        resp = await c.get(
            "/api/agents/nonexistent/terminal/context",
            headers={"Authorization": f"Bearer {tok}"},
        )
    assert resp.status_code == 404
