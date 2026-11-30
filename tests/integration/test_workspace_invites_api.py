"""Workspace invite link lifecycle and role guards."""

from __future__ import annotations

import pytest

from octop.infra.workspaces.invites import hash_invite_token
from tests.support.auth import create_user


@pytest.fixture
async def env(env_with_provider):
    yield env_with_provider


def _user_id(srv, username: str) -> int:
    row = srv.services.user_repo.get_by_username(username)
    assert row is not None
    return row.id


async def test_invite_create_accept_and_exhaust(env) -> None:
    client, srv, admin_auth = env
    owner = await create_user(client, admin_auth, username="inv_owner")
    newcomer = await create_user(client, admin_auth, username="inv_new")
    second = await create_user(client, admin_auth, username="inv_second")

    created_ws = await client.post("/api/workspaces", headers=owner, json={"name": "Invites"})
    assert created_ws.status_code == 201, created_ws.text
    ws_id = created_ws.json()["workspace_id"]

    invite = await client.post(
        f"/api/workspaces/{ws_id}/invites",
        headers=owner,
        json={"role": "member", "max_uses": 1},
    )
    assert invite.status_code == 201, invite.text
    payload = invite.json()
    token = payload["token"]
    assert token
    assert payload["status"] == "active"

    stored = srv.services.workspace_invite_repo.get_by_hash(hash_invite_token(token))
    assert stored is not None
    assert stored.token_hash != token

    accepted = await client.post(f"/api/workspace-invites/{token}/accept", headers=newcomer)
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["role"] == "member"
    assert (await client.get(f"/api/workspaces/{ws_id}", headers=newcomer)).status_code == 200

    reused = await client.post(f"/api/workspace-invites/{token}/accept", headers=second)
    assert reused.status_code == 410
    assert reused.json()["error"]["code"] == "WORKSPACE_INVITE_EXPIRED"


async def test_invite_revoke_and_role_guards(env) -> None:
    client, srv, admin_auth = env
    owner = await create_user(client, admin_auth, username="inv_owner2")
    admin = await create_user(client, admin_auth, username="inv_admin2")
    newcomer = await create_user(client, admin_auth, username="inv_new2")

    ws = await client.post("/api/workspaces", headers=owner, json={"name": "Guards"})
    ws_id = ws.json()["workspace_id"]
    added = await client.post(
        f"/api/workspaces/{ws_id}/members",
        headers=owner,
        json={"username": "inv_admin2", "role": "admin"},
    )
    assert added.status_code == 201, added.text

    admin_admin = await client.post(
        f"/api/workspaces/{ws_id}/invites",
        headers=admin,
        json={"role": "admin"},
    )
    assert admin_admin.status_code == 403
    assert admin_admin.json()["error"]["code"] == "WORKSPACE_INVITE_FORBIDDEN"

    viewer_invite = await client.post(
        f"/api/workspaces/{ws_id}/invites",
        headers=admin,
        json={"role": "viewer"},
    )
    assert viewer_invite.status_code == 201, viewer_invite.text
    token = viewer_invite.json()["token"]
    invite_id = viewer_invite.json()["invite_id"]

    listed = await client.get(f"/api/workspaces/{ws_id}/invites", headers=owner)
    assert listed.status_code == 200, listed.text
    assert [row["invite_id"] for row in listed.json()] == [invite_id]

    revoked = await client.delete(f"/api/workspaces/{ws_id}/invites/{invite_id}", headers=admin)
    assert revoked.status_code == 204
    rejected = await client.post(f"/api/workspace-invites/{token}/accept", headers=newcomer)
    assert rejected.status_code == 410
    assert rejected.json()["error"]["code"] == "WORKSPACE_INVITE_EXPIRED"


async def test_invite_rejects_archived_and_personal_spaces(env) -> None:
    client, srv, admin_auth = env
    owner = await create_user(client, admin_auth, username="inv_owner3")
    ws = await client.post("/api/workspaces", headers=owner, json={"name": "Closed"})
    ws_id = ws.json()["workspace_id"]

    invite = await client.post(
        f"/api/workspaces/{ws_id}/invites",
        headers=owner,
        json={"role": "member"},
    )
    token = invite.json()["token"]
    archived = await client.post(f"/api/workspaces/{ws_id}/archive", headers=owner)
    assert archived.status_code == 200, archived.text

    blocked_create = await client.post(
        f"/api/workspaces/{ws_id}/invites",
        headers=owner,
        json={"role": "member"},
    )
    assert blocked_create.status_code == 409
    assert blocked_create.json()["error"]["code"] == "WORKSPACE_ARCHIVED"

    newcomer = await create_user(client, admin_auth, username="inv_closed")
    blocked_accept = await client.post(f"/api/workspace-invites/{token}/accept", headers=newcomer)
    assert blocked_accept.status_code == 409
    assert blocked_accept.json()["error"]["code"] == "WORKSPACE_ARCHIVED"

    personal = f"ws_u{_user_id(srv, 'inv_owner3')}"
    personal_invite = await client.post(
        f"/api/workspaces/{personal}/invites",
        headers=owner,
        json={"role": "member"},
    )
    assert personal_invite.status_code == 409
    assert personal_invite.json()["error"]["code"] == "WORKSPACE_PERSONAL_IMMUTABLE"
