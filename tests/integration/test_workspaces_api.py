"""Collaboration workspace HTTP behavior: roles, guards, removal, file policy."""

from __future__ import annotations

import pytest

from tests.support.auth import create_user


@pytest.fixture
async def env(env_with_provider):
    yield env_with_provider


def _user_id(srv, username: str) -> int:
    row = srv.services.user_repo.get_by_username(username)
    assert row is not None
    return row.id


async def _create_workspace(client, auth, name: str = "Sales") -> dict:
    response = await client.post("/api/workspaces", headers=auth, json={"name": name})
    assert response.status_code == 201, response.text
    return response.json()


async def test_workspace_lifecycle_members_and_archive(env) -> None:
    client, srv, admin_auth = env
    alice = await create_user(client, admin_auth, username="ws_alice")
    bob = await create_user(client, admin_auth, username="ws_bob")
    await create_user(client, admin_auth, username="ws_carol")
    alice_id = _user_id(srv, "ws_alice")
    bob_id = _user_id(srv, "ws_bob")

    workspace = await _create_workspace(client, alice)
    ws_id = workspace["workspace_id"]
    assert workspace["kind"] == "team"
    assert workspace["role"] == "owner"

    listed = await client.get("/api/workspaces", headers=alice)
    assert listed.status_code == 200, listed.text
    kinds = {(row["workspace_id"], row["kind"]) for row in listed.json()}
    assert (f"ws_u{alice_id}", "personal") in kinds
    assert (ws_id, "team") in kinds

    denied = await client.get(f"/api/workspaces/{ws_id}", headers=bob)
    assert denied.status_code == 403
    assert denied.json()["error"]["code"] == "WORKSPACE_FORBIDDEN"

    added = await client.post(
        f"/api/workspaces/{ws_id}/members",
        headers=alice,
        json={"username": "ws_bob", "role": "member"},
    )
    assert added.status_code == 201, added.text
    assert added.json()["role"] == "member"

    bob_view = await client.get(f"/api/workspaces/{ws_id}", headers=bob)
    assert bob_view.status_code == 200, bob_view.text
    assert bob_view.json()["role"] == "member"

    rename_denied = await client.patch(
        f"/api/workspaces/{ws_id}", headers=bob, json={"name": "Hijacked"}
    )
    assert rename_denied.status_code == 403

    promoted = await client.patch(
        f"/api/workspaces/{ws_id}/members/{bob_id}",
        headers=alice,
        json={"role": "admin"},
    )
    assert promoted.status_code == 200, promoted.text
    assert promoted.json()["role"] == "admin"

    admin_adds_admin = await client.post(
        f"/api/workspaces/{ws_id}/members",
        headers=bob,
        json={"username": "ws_carol", "role": "admin"},
    )
    assert admin_adds_admin.status_code == 403

    added_viewer = await client.post(
        f"/api/workspaces/{ws_id}/members",
        headers=bob,
        json={"username": "ws_carol", "role": "viewer"},
    )
    assert added_viewer.status_code == 201, added_viewer.text

    last_owner = await client.patch(
        f"/api/workspaces/{ws_id}/members/{alice_id}",
        headers=alice,
        json={"role": "member"},
    )
    assert last_owner.status_code == 409
    assert last_owner.json()["error"]["code"] == "WORKSPACE_LAST_OWNER"

    archived = await client.post(f"/api/workspaces/{ws_id}/archive", headers=alice)
    assert archived.status_code == 200, archived.text
    assert archived.json()["status"] == "archived"

    blocked_agent = await client.post(
        "/api/agents",
        headers=alice,
        json={"name": "archived-bot", "workspace_id": ws_id},
    )
    assert blocked_agent.status_code == 409
    assert blocked_agent.json()["error"]["code"] == "WORKSPACE_ARCHIVED"

    restored = await client.post(f"/api/workspaces/{ws_id}/restore", headers=alice)
    assert restored.status_code == 200, restored.text
    assert restored.json()["status"] == "active"


async def test_personal_space_is_immutable(env) -> None:
    client, srv, admin_auth = env
    alice = await create_user(client, admin_auth, username="ws_personal")
    bob = await create_user(client, admin_auth, username="ws_personal_other")
    alice_id = _user_id(srv, "ws_personal")
    personal = f"ws_u{alice_id}"

    renamed = await client.patch(
        f"/api/workspaces/{personal}", headers=alice, json={"name": "Mine"}
    )
    assert renamed.status_code == 409
    assert renamed.json()["error"]["code"] == "WORKSPACE_PERSONAL_IMMUTABLE"

    archived = await client.post(f"/api/workspaces/{personal}/archive", headers=alice)
    assert archived.status_code == 409
    assert archived.json()["error"]["code"] == "WORKSPACE_PERSONAL_IMMUTABLE"

    invited = await client.post(
        f"/api/workspaces/{personal}/members",
        headers=alice,
        json={"username": "ws_personal_other", "role": "member"},
    )
    assert invited.status_code == 409
    assert invited.json()["error"]["code"] == "WORKSPACE_PERSONAL_IMMUTABLE"
    assert bob  # the existing user proves the guard, not a missing username


async def test_member_removal_requires_transfer_and_moves_resources(env) -> None:
    client, srv, admin_auth = env
    alice = await create_user(client, admin_auth, username="rm_owner")
    await create_user(client, admin_auth, username="rm_recipient")
    carol = await create_user(client, admin_auth, username="rm_leaver")
    bob_id = _user_id(srv, "rm_recipient")
    carol_id = _user_id(srv, "rm_leaver")

    workspace = await _create_workspace(client, alice)
    ws_id = workspace["workspace_id"]
    for username, role in (("rm_recipient", "member"), ("rm_leaver", "member")):
        added = await client.post(
            f"/api/workspaces/{ws_id}/members",
            headers=alice,
            json={"username": username, "role": role},
        )
        assert added.status_code == 201, added.text

    # A member may create a private agent in the team space.
    created = await client.post(
        "/api/agents",
        headers=carol,
        json={"name": "carol-bot", "workspace_id": ws_id},
    )
    assert created.status_code == 201, created.text
    agent_id = created.json()["agent_id"]

    preview = await client.get(
        f"/api/workspaces/{ws_id}/members/{carol_id}/removal-preview",
        headers=alice,
    )
    assert preview.status_code == 200, preview.text
    assert preview.json()["counts"]["agents"] == 1
    assert preview.json()["requires_transfer"] is True

    # New agents are started on creation, so removal is blocked until stopped.
    blocked_running = await client.delete(
        f"/api/workspaces/{ws_id}/members/{carol_id}", headers=alice
    )
    assert blocked_running.status_code == 409
    assert blocked_running.json()["error"]["code"] == "WORKSPACE_AGENT_RUNNING"

    stopped = await client.post(f"/api/agents/{agent_id}/stop", headers=alice)
    assert stopped.status_code == 204, stopped.text

    blocked = await client.delete(f"/api/workspaces/{ws_id}/members/{carol_id}", headers=alice)
    assert blocked.status_code == 409
    assert blocked.json()["error"]["code"] == "WORKSPACE_MEMBER_HAS_RESOURCES"

    removed = await client.delete(
        f"/api/workspaces/{ws_id}/members/{carol_id}",
        headers=alice,
        params={"transfer_to": bob_id},
    )
    assert removed.status_code == 204, removed.text
    assert srv.services.agent_repo.get(agent_id).user_id == bob_id
    assert srv.services.workspace_repo.get_member(ws_id, carol_id).status == "removed"


async def test_workspace_agent_visibility_and_viewer_cannot_chat(env) -> None:
    client, srv, admin_auth = env
    owner = await create_user(client, admin_auth, username="vis_owner")
    member = await create_user(client, admin_auth, username="vis_member")
    other = await create_user(client, admin_auth, username="vis_other")
    viewer = await create_user(client, admin_auth, username="vis_viewer")
    outsider = await create_user(client, admin_auth, username="vis_outsider")

    workspace = await _create_workspace(client, owner)
    ws_id = workspace["workspace_id"]
    for username, role in (
        ("vis_member", "member"),
        ("vis_other", "member"),
        ("vis_viewer", "viewer"),
    ):
        added = await client.post(
            f"/api/workspaces/{ws_id}/members",
            headers=owner,
            json={"username": username, "role": role},
        )
        assert added.status_code == 201, added.text

    shared = await client.post(
        "/api/agents",
        headers=owner,
        json={"name": "team-shared", "workspace_id": ws_id, "workspace_shared": True},
    )
    assert shared.status_code == 201, shared.text
    shared_id = shared.json()["agent_id"]

    private = await client.post(
        "/api/agents",
        headers=member,
        json={"name": "member-private", "workspace_id": ws_id},
    )
    assert private.status_code == 201, private.text
    private_id = private.json()["agent_id"]

    def agent_ids(payload: list[dict]) -> set[str]:
        return {row["agent_id"] for row in payload}

    member_list = await client.get(f"/api/agents?workspace_id={ws_id}", headers=member)
    assert member_list.status_code == 200, member_list.text
    assert {shared_id, private_id}.issubset(agent_ids(member_list.json()))

    other_list = await client.get(f"/api/agents?workspace_id={ws_id}", headers=other)
    assert other_list.status_code == 200, other_list.text
    assert shared_id in agent_ids(other_list.json())
    assert private_id not in agent_ids(other_list.json())

    viewer_list = await client.get(f"/api/agents?workspace_id={ws_id}", headers=viewer)
    assert viewer_list.status_code == 200, viewer_list.text
    assert shared_id in agent_ids(viewer_list.json())
    assert private_id not in agent_ids(viewer_list.json())

    outsider_list = await client.get("/api/agents", headers=outsider)
    assert outsider_list.status_code == 200, outsider_list.text
    assert shared_id not in agent_ids(outsider_list.json())

    owner_list = await client.get(f"/api/agents?workspace_id={ws_id}", headers=owner)
    assert owner_list.status_code == 200, owner_list.text
    assert private_id in agent_ids(owner_list.json())

    viewer_chat = await client.post(
        f"/api/agents/{shared_id}/chat/polish",
        headers=viewer,
        json={"text": "hello"},
    )
    assert viewer_chat.status_code == 403
    assert viewer_chat.json()["error"]["code"] == "FORBIDDEN"

    archived = await client.post(f"/api/workspaces/{ws_id}/archive", headers=owner)
    assert archived.status_code == 200, archived.text
    member_chat = await client.post(
        f"/api/agents/{shared_id}/chat/polish",
        headers=member,
        json={"text": "hello"},
    )
    assert member_chat.status_code == 409
    assert member_chat.json()["error"]["code"] == "WORKSPACE_ARCHIVED"


async def test_shared_agent_file_path_policy(env) -> None:
    client, srv, admin_auth = env
    owner = await create_user(client, admin_auth, username="files_owner")
    member = await create_user(client, admin_auth, username="files_member")
    viewer = await create_user(client, admin_auth, username="files_viewer")

    workspace = await _create_workspace(client, owner)
    ws_id = workspace["workspace_id"]
    for username, role in (("files_member", "member"), ("files_viewer", "viewer")):
        added = await client.post(
            f"/api/workspaces/{ws_id}/members",
            headers=owner,
            json={"username": username, "role": role},
        )
        assert added.status_code == 201, added.text

    created = await client.post(
        "/api/agents",
        headers=owner,
        json={"name": "shared-bot", "workspace_id": ws_id, "workspace_shared": True},
    )
    assert created.status_code == 201, created.text
    agent_id = created.json()["agent_id"]

    async def put(auth, path: str, content: str):
        return await client.put(
            f"/api/agents/{agent_id}/workspace/file",
            headers=auth,
            params={"path": path},
            json={"content": content},
        )

    async def read(auth, path: str):
        return await client.get(
            f"/api/agents/{agent_id}/workspace/file",
            headers=auth,
            params={"path": path},
        )

    for path, content in (
        ("notes.txt", "team notes"),
        ("SOUL.md", "owner persona"),
    ):
        response = await put(owner, path, content)
        assert response.status_code == 200, (path, response.text)
    memory_write = await client.put(
        f"/api/agents/{agent_id}/memory/strong",
        headers=owner,
        json={"content": "owner memory"},
    )
    assert memory_write.status_code == 200, memory_write.text

    member_read = await read(member, "notes.txt")
    assert member_read.status_code == 200
    viewer_read = await read(viewer, "notes.txt")
    assert viewer_read.status_code == 200

    assert (await put(member, "notes.txt", "member edit")).status_code == 200
    assert (await put(viewer, "notes.txt", "viewer edit")).status_code == 403
    assert (await put(member, "SOUL.md", "hijack")).status_code == 403
    assert (await put(member, ".octop/auth/token", "hijack")).status_code == 403
    assert (await put(member, "MEMORY.md", "hijack")).status_code == 403

    assert (await read(viewer, "SOUL.md")).status_code == 200
    assert (await read(viewer, ".octop/auth/token")).status_code == 403
    assert (await read(member, "MEMORY.md")).status_code == 403
    assert (await put(owner, "SOUL.md", "updated persona")).status_code == 200

    # Dot segments must not let protected paths look like ordinary content:
    # the harness backend resolves them to the real file before I/O.
    for path in ("notes/../MEMORY.md", "notes/../.octop/auth/token"):
        assert (await read(viewer, path)).status_code == 403, path
        assert (await read(member, path)).status_code == 403, path
        assert (await put(member, path, "hijack")).status_code == 403, path
    assert (await put(member, "notes/../SOUL.md", "hijack")).status_code == 403

    for endpoint in ("tree", "glob", "grep"):
        params = {"path": "notes/../.octop"}
        if endpoint == "glob":
            params["pattern"] = "**/*"
        elif endpoint == "grep":
            params["pattern"] = "token"
        response = await client.get(
            f"/api/agents/{agent_id}/workspace/{endpoint}",
            headers=member,
            params=params,
        )
        assert response.status_code == 403, (endpoint, response.text)

    host_tree = await client.get(
        f"/api/agents/{agent_id}/workspace/tree",
        headers=member,
        params={"path": "/etc"},
    )
    assert host_tree.status_code == 403


async def test_workspace_roles_gate_agent_management_routes(env) -> None:
    client, _srv, admin_auth = env
    owner = await create_user(client, admin_auth, username="cap_owner")
    manager = await create_user(client, admin_auth, username="cap_manager")
    viewer = await create_user(client, admin_auth, username="cap_viewer")

    workspace = await _create_workspace(client, owner, "Capabilities")
    ws_id = workspace["workspace_id"]
    for username, role in (("cap_manager", "admin"), ("cap_viewer", "viewer")):
        added = await client.post(
            f"/api/workspaces/{ws_id}/members",
            headers=owner,
            json={"username": username, "role": role},
        )
        assert added.status_code == 201, added.text

    created = await client.post(
        "/api/agents",
        headers=owner,
        json={"name": "cap-bot", "workspace_id": ws_id, "workspace_shared": True},
    )
    assert created.status_code == 201, created.text
    agent_id = created.json()["agent_id"]

    # Managers may manage configuration; viewers only read shared content.
    assert (
        await client.get(f"/api/agents/{agent_id}/tool-settings", headers=manager)
    ).status_code == 200
    assert (
        await client.get(f"/api/agents/{agent_id}/tool-settings", headers=viewer)
    ).status_code == 403
    renamed = await client.patch(
        f"/api/agents/{agent_id}", headers=manager, json={"name": "renamed-by-admin"}
    )
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["name"] == "renamed-by-admin"
    assert (
        await client.patch(f"/api/agents/{agent_id}", headers=viewer, json={"name": "viewer"})
    ).status_code == 403

    # Platform-level sharing is forbidden inside team workspaces: a workspace
    # admin must not widen an expert's audience beyond the workspace.
    platform_share = await client.patch(
        f"/api/agents/{agent_id}", headers=manager, json={"is_shared": True}
    )
    assert platform_share.status_code == 400, platform_share.text
    assert platform_share.json()["error"]["code"] == "TEAM_NOT_SHAREABLE"

    # Read-only management surfaces are visible to managers, not viewers.
    for path in ("goals", "autonomy-policy", "proactive-care"):
        assert (
            await client.get(f"/api/agents/{agent_id}/{path}", headers=manager)
        ).status_code == 200
        assert (
            await client.get(f"/api/agents/{agent_id}/{path}", headers=viewer)
        ).status_code == 403

    # Memory storage is system-scoped: even a workspace admin is denied.
    memory = await client.get(f"/api/agents/{agent_id}/memory/storage/backups", headers=manager)
    assert memory.status_code == 403
    terminal = await client.get(f"/api/agents/{agent_id}/terminal/context", headers=manager)
    assert terminal.status_code == 403

    # Viewers may read threads but cannot start one.
    assert (await client.get(f"/api/agents/{agent_id}/threads", headers=viewer)).status_code == 200
    assert (await client.post(f"/api/agents/{agent_id}/threads", headers=viewer)).status_code == 403
    started = await client.post(f"/api/agents/{agent_id}/threads", headers=manager)
    assert started.status_code == 201, started.text


async def test_admin_workspace_list_hides_other_personal_spaces(env) -> None:
    client, srv, admin_auth = env
    alice = await create_user(client, admin_auth, username="ws_admin_alice")
    await create_user(client, admin_auth, username="ws_admin_bob")
    admin_id = _user_id(srv, "admin")
    alice_id = _user_id(srv, "ws_admin_alice")
    bob_id = _user_id(srv, "ws_admin_bob")

    listed = await client.get("/api/workspaces", headers=admin_auth)
    assert listed.status_code == 200, listed.text
    ids = {row["workspace_id"] for row in listed.json()}
    assert f"ws_u{admin_id}" in ids
    assert f"ws_u{alice_id}" not in ids
    assert f"ws_u{bob_id}" not in ids

    all_personal = await client.get(
        "/api/workspaces", headers=admin_auth, params={"include_personal": "all"}
    )
    assert all_personal.status_code == 200, all_personal.text
    all_ids = {row["workspace_id"] for row in all_personal.json()}
    assert {f"ws_u{admin_id}", f"ws_u{alice_id}", f"ws_u{bob_id}"} <= all_ids

    # Non-admins cannot widen their list through the admin-only query flag.
    alice_list = await client.get(
        "/api/workspaces", headers=alice, params={"include_personal": "all"}
    )
    assert alice_list.status_code == 200, alice_list.text
    alice_ids = {row["workspace_id"] for row in alice_list.json()}
    assert f"ws_u{alice_id}" in alice_ids
    assert f"ws_u{bob_id}" not in alice_ids


async def test_cross_space_agent_transfer_and_archived_purge(env) -> None:
    client, srv, admin_auth = env
    owner = await create_user(client, admin_auth, username="mig_owner")
    member = await create_user(client, admin_auth, username="mig_member")

    source = await _create_workspace(client, owner, "Source")
    target = await _create_workspace(client, owner, "Target")
    source_id = source["workspace_id"]
    target_id = target["workspace_id"]
    for workspace_id in (source_id, target_id):
        added = await client.post(
            f"/api/workspaces/{workspace_id}/members",
            headers=owner,
            json={"username": "mig_member", "role": "member"},
        )
        assert added.status_code == 201, added.text

    created = await client.post(
        "/api/agents",
        headers=member,
        json={"name": "mig-bot", "workspace_id": source_id},
    )
    assert created.status_code == 201, created.text
    agent_id = created.json()["agent_id"]

    running_block = await client.post(
        f"/api/workspaces/{source_id}/agents/transfer",
        headers=owner,
        json={"target_workspace_id": target_id, "agent_ids": [agent_id]},
    )
    assert running_block.status_code == 409
    assert running_block.json()["error"]["code"] == "WORKSPACE_AGENT_RUNNING"

    stopped = await client.post(f"/api/agents/{agent_id}/stop", headers=owner)
    assert stopped.status_code == 204, stopped.text

    denied = await client.post(
        f"/api/workspaces/{source_id}/agents/transfer",
        headers=member,
        json={"target_workspace_id": target_id, "agent_ids": [agent_id]},
    )
    assert denied.status_code == 403, denied.text

    moved = await client.post(
        f"/api/workspaces/{source_id}/agents/transfer",
        headers=owner,
        json={"target_workspace_id": target_id, "agent_ids": [agent_id]},
    )
    assert moved.status_code == 200, moved.text
    assert moved.json() == {"moved": 1, "agent_ids": [agent_id]}
    assert srv.services.agent_repo.get(agent_id).workspace_id == target_id

    file_write = await client.put(
        f"/api/workspaces/{source_id}/files/note.txt", headers=owner, content=b"note"
    )
    assert file_write.status_code == 200, file_write.text

    active_purge = await client.delete(f"/api/workspaces/{source_id}", headers=owner)
    assert active_purge.status_code == 409
    assert active_purge.json()["error"]["code"] == "WORKSPACE_ARCHIVED"

    archived = await client.post(f"/api/workspaces/{source_id}/archive", headers=owner)
    assert archived.status_code == 200, archived.text
    purged = await client.delete(f"/api/workspaces/{source_id}", headers=owner)
    assert purged.status_code == 200, purged.text
    assert purged.json() == {"threads_detached": 0, "boards_detached": 0}
    assert srv.services.workspace_repo.get(source_id) is None
    assert not (srv.services.paths.shared_workspaces_dir / source_id).exists()

    archived_target = await client.post(f"/api/workspaces/{target_id}/archive", headers=owner)
    assert archived_target.status_code == 200, archived_target.text
    not_empty = await client.delete(f"/api/workspaces/{target_id}", headers=owner)
    assert not_empty.status_code == 409
    assert not_empty.json()["error"]["code"] == "WORKSPACE_NOT_EMPTY"
    assert not_empty.json()["error"]["details"] == {"agents": 1, "apps": 0}
