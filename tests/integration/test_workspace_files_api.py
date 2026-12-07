"""Shared workspace file HTTP surface: versions, ACL, path policy, rebuild."""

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


async def _team_with_roles(client, owner_auth, srv, usernames: dict[str, str]) -> str:
    response = await client.post("/api/workspaces", headers=owner_auth, json={"name": "Files"})
    assert response.status_code == 201, response.text
    ws_id = response.json()["workspace_id"]
    for username, role in usernames.items():
        added = await client.post(
            f"/api/workspaces/{ws_id}/members",
            headers=owner_auth,
            json={"username": username, "role": role},
        )
        assert added.status_code == 201, added.text
    return ws_id


async def test_shared_file_version_acl_and_move(env) -> None:
    client, srv, admin_auth = env
    owner = await create_user(client, admin_auth, username="file_owner")
    member = await create_user(client, admin_auth, username="file_member")
    viewer = await create_user(client, admin_auth, username="file_viewer")
    outsider = await create_user(client, admin_auth, username="file_outsider")
    ws_id = await _team_with_roles(
        client, owner, srv, {"file_member": "member", "file_viewer": "viewer"}
    )
    url = f"/api/workspaces/{ws_id}/files/files/notes.txt"

    created = await client.put(url, headers=owner, content=b"hello")
    assert created.status_code == 200, created.text
    assert created.json()["version"] == 1
    sha = created.json()["sha256"]

    listing = await client.get(
        f"/api/workspaces/{ws_id}/files", headers=owner, params={"path": "files"}
    )
    assert listing.status_code == 200, listing.text
    assert [(row["path"], row["version"]) for row in listing.json()] == [("files/notes.txt", 1)]

    read = await client.get(url, headers=viewer)
    assert read.status_code == 200
    assert read.content == b"hello"
    assert read.headers["etag"] == '"1"'
    assert read.headers["x-octop-sha256"] == sha

    missing_precondition = await client.put(url, headers=owner, content=b"again")
    assert missing_precondition.status_code == 428
    assert missing_precondition.json()["error"]["code"] == "WORKSPACE_FILE_PRECONDITION_REQUIRED"

    stale = await client.put(url, headers={**owner, "If-Match": '"99"'}, content=b"again")
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "WORKSPACE_FILE_CONFLICT"

    updated = await client.put(url, headers={**owner, "If-Match": '"1"'}, content=b"updated")
    assert updated.status_code == 200, updated.text
    assert updated.json()["version"] == 2

    member_write = await client.put(
        f"/api/workspaces/{ws_id}/files/files/member.txt",
        headers=member,
        content=b"member",
    )
    assert member_write.status_code == 200, member_write.text

    viewer_write = await client.put(
        f"/api/workspaces/{ws_id}/files/files/viewer.txt",
        headers=viewer,
        content=b"viewer",
    )
    assert viewer_write.status_code == 403
    assert viewer_write.json()["error"]["code"] == "WORKSPACE_FILE_FORBIDDEN"

    outsider_read = await client.get(url, headers=outsider)
    assert outsider_read.status_code == 403
    assert outsider_read.json()["error"]["code"] == "WORKSPACE_FORBIDDEN"

    moved = await client.post(
        f"/api/workspaces/{ws_id}/files/move",
        headers={**member, "If-Match": '"1"'},
        json={"source": "files/member.txt", "destination": "files/moved.txt"},
    )
    assert moved.status_code == 200, moved.text
    assert moved.json()["path"] == "files/moved.txt"
    assert (
        await client.get(f"/api/workspaces/{ws_id}/files/files/moved.txt", headers=member)
    ).status_code == 200

    denied = await client.put(
        f"/api/workspaces/{ws_id}/files/.octop/auth/token",
        headers=owner,
        content=b"secret",
    )
    assert denied.status_code == 403
    assert denied.json()["error"]["code"] == "WORKSPACE_FILE_FORBIDDEN"


async def test_shared_file_delete_rebuild_and_archive(env) -> None:
    client, srv, admin_auth = env
    owner = await create_user(client, admin_auth, username="file_admin")
    ws_id = await _team_with_roles(client, owner, srv, {})
    url = f"/api/workspaces/{ws_id}/files/a.txt"

    created = await client.put(url, headers=owner, content=b"one")
    assert created.status_code == 200, created.text
    version = created.json()["version"]

    no_match = await client.delete(url, headers=owner)
    assert no_match.status_code == 428
    deleted = await client.delete(url, headers={**owner, "If-Match": f'"{version}"'})
    assert deleted.status_code == 204
    assert (await client.get(url, headers=owner)).status_code == 404

    shared_root = srv.services.paths.shared_workspaces_dir / ws_id / "shared"
    shared_root.mkdir(parents=True, exist_ok=True)
    (shared_root / "external.txt").write_text("external", encoding="utf-8")
    rebuilt = await client.post(f"/api/workspaces/{ws_id}/files/rebuild-index", headers=owner)
    assert rebuilt.status_code == 200, rebuilt.text
    assert rebuilt.json()["indexed"] >= 1
    assert (
        await client.get(f"/api/workspaces/{ws_id}/files/external.txt", headers=owner)
    ).content == b"external"

    (shared_root / "external.txt").unlink()
    removed = await client.post(f"/api/workspaces/{ws_id}/files/rebuild-index", headers=owner)
    assert removed.status_code == 200, removed.text
    assert removed.json()["removed"] >= 1

    archived = await client.post(f"/api/workspaces/{ws_id}/archive", headers=owner)
    assert archived.status_code == 200, archived.text
    blocked = await client.put(
        f"/api/workspaces/{ws_id}/files/blocked.txt", headers=owner, content=b"x"
    )
    assert blocked.status_code == 409
    assert blocked.json()["error"]["code"] == "WORKSPACE_ARCHIVED"

    personal_id = f"ws_u{_user_id(srv, 'file_admin')}"
    personal = await client.get(f"/api/workspaces/{personal_id}/files", headers=owner)
    assert personal.status_code == 409
    assert personal.json()["error"]["code"] == "WORKSPACE_PERSONAL_IMMUTABLE"


async def test_archived_workspace_rejects_history_and_acl_writes(env) -> None:
    client, srv, admin_auth = env
    owner = await create_user(client, admin_auth, username="arch_file_owner")
    ws_id = await _team_with_roles(client, owner, srv, {})
    path = f"/api/workspaces/{ws_id}/files/snap.txt"
    acl_url = f"/api/workspaces/{ws_id}/file-acl"
    history_url = f"/api/workspaces/{ws_id}/file-history"

    first = await client.put(path, headers=owner, content=b"one")
    assert first.status_code == 200, first.text
    second = await client.put(path, headers={**owner, "If-Match": '"1"'}, content=b"two")
    assert second.status_code == 200, second.text
    current_version = second.json()["version"]

    archived = await client.post(f"/api/workspaces/{ws_id}/archive", headers=owner)
    assert archived.status_code == 200, archived.text

    restore = await client.post(
        f"/api/workspaces/{ws_id}/file-restore",
        headers={**owner, "If-Match": f'"{current_version}"'},
        json={"path": "snap.txt", "version": 1},
    )
    assert restore.status_code == 409, restore.text
    assert restore.json()["error"]["code"] == "WORKSPACE_ARCHIVED"

    set_acl = await client.put(
        acl_url,
        headers=owner,
        json={"path": "snap.txt", "read_role": "admin", "write_role": "admin"},
    )
    assert set_acl.status_code == 409, set_acl.text
    assert set_acl.json()["error"]["code"] == "WORKSPACE_ARCHIVED"

    delete_acl = await client.delete(
        acl_url,
        headers=owner,
        params={"path": "snap.txt"},
    )
    assert delete_acl.status_code == 409, delete_acl.text

    # Reads remain available in archived workspaces.
    history = await client.get(history_url, headers=owner, params={"path": "snap.txt"})
    assert history.status_code == 200, history.text


async def test_file_history_owner_only_and_restore(env) -> None:
    client, srv, admin_auth = env
    owner = await create_user(client, admin_auth, username="history_owner")
    member = await create_user(client, admin_auth, username="history_member")
    ws_id = await _team_with_roles(client, owner, srv, {"history_member": "member"})
    rel = "history.txt"
    path = f"/api/workspaces/{ws_id}/files/{rel}"
    history_url = f"/api/workspaces/{ws_id}/file-history"
    version_url = f"/api/workspaces/{ws_id}/file-version"
    restore_url = f"/api/workspaces/{ws_id}/file-restore"

    first = await client.put(path, headers={**owner, "If-Match": ""}, content=b"one")
    assert first.status_code == 200, first.text
    second = await client.put(path, headers={**owner, "If-Match": '"1"'}, content=b"two")
    assert second.status_code == 200, second.text
    assert second.json()["version"] == 2

    denied = await client.get(history_url, headers=member, params={"path": rel})
    assert denied.status_code == 403, denied.text

    history = await client.get(history_url, headers=owner, params={"path": rel})
    assert history.status_code == 200, history.text
    assert [row["version"] for row in history.json()] == [1]
    old = await client.get(version_url, headers=owner, params={"path": rel, "version": 1})
    assert old.status_code == 200, old.text
    assert old.content == b"one"

    restored = await client.post(
        restore_url,
        headers={**owner, "If-Match": '"2"'},
        json={"path": rel, "version": 1},
    )
    assert restored.status_code == 200, restored.text
    assert restored.json()["version"] == 3
    current = await client.get(path, headers=owner)
    assert current.content == b"one"

    deleted = await client.delete(path, headers={**owner, "If-Match": '"3"'})
    assert deleted.status_code == 204, deleted.text
    versions = await client.get(history_url, headers=owner, params={"path": rel})
    assert versions.status_code == 200, versions.text
    assert {row["version"] for row in versions.json()} == {1, 2, 3}


async def test_path_acl_http_enforcement(env) -> None:
    client, srv, admin_auth = env
    owner = await create_user(client, admin_auth, username="acl_owner")
    member = await create_user(client, admin_auth, username="acl_member")
    viewer = await create_user(client, admin_auth, username="acl_viewer")
    ws_id = await _team_with_roles(
        client,
        owner,
        srv,
        {"acl_member": "member", "acl_viewer": "viewer"},
    )
    base = f"/api/workspaces/{ws_id}/files"
    acl_url = f"/api/workspaces/{ws_id}/file-acl"
    await client.put(f"{base}/open.txt", headers=owner, content=b"open")
    await client.put(f"{base}/secret/key.txt", headers=owner, content=b"secret")
    await client.put(f"{base}/docs/readme.txt", headers=owner, content=b"docs")

    before = await client.get(base, headers=member)
    assert before.status_code == 200, before.text
    assert {"open.txt", "secret", "docs"} <= {row["path"] for row in before.json()}

    denied = await client.put(
        acl_url,
        headers=member,
        json={"path": "secret", "read_role": "admin", "write_role": "admin"},
    )
    assert denied.status_code == 403, denied.text

    set_secret = await client.put(
        acl_url,
        headers=owner,
        json={"path": "secret", "read_role": "admin", "write_role": "admin"},
    )
    assert set_secret.status_code == 200, set_secret.text
    acl_body = set_secret.json()
    assert (acl_body["path"], acl_body["read_role"], acl_body["write_role"]) == (
        "secret",
        "admin",
        "admin",
    )

    after = await client.get(base, headers=member)
    assert after.status_code == 200, after.text
    assert {row["path"] for row in after.json()} == {"open.txt", "docs"}
    hidden_read = await client.get(f"{base}/secret/key.txt", headers=member)
    assert hidden_read.status_code == 403
    hidden_list = await client.get(f"{base}", headers=member, params={"path": "secret"})
    assert hidden_list.status_code == 403
    # Same rule must match a case-only variant on case-insensitive volumes.
    hidden_case = await client.get(f"{base}/Secret/key.txt", headers=member)
    assert hidden_case.status_code == 403

    set_docs = await client.put(
        acl_url,
        headers=owner,
        json={"path": "docs", "read_role": "member", "write_role": "admin"},
    )
    assert set_docs.status_code == 200, set_docs.text
    viewer_root = await client.get(base, headers=viewer)
    assert viewer_root.status_code == 200, viewer_root.text
    assert "docs" not in {row["path"] for row in viewer_root.json()}
    member_write = await client.put(f"{base}/docs/new.txt", headers=member, content=b"x")
    assert member_write.status_code == 403
    member_read = await client.get(f"{base}/docs/readme.txt", headers=member)
    assert member_read.status_code == 200

    acl_list = await client.get(acl_url, headers=owner)
    assert acl_list.status_code == 200, acl_list.text
    assert {row["path"] for row in acl_list.json()} == {"secret", "docs"}
    member_list_acl = await client.get(acl_url, headers=member)
    assert member_list_acl.status_code == 403

    bad_roles = await client.put(
        acl_url,
        headers=owner,
        json={"path": "docs", "read_role": "admin", "write_role": "viewer"},
    )
    assert bad_roles.status_code == 400
    assert bad_roles.json()["error"]["code"] == "WORKSPACE_ROLE_INVALID"

    member_delete_acl = await client.delete(acl_url, headers=member, params={"path": "secret"})
    assert member_delete_acl.status_code == 403
    deleted = await client.delete(acl_url, headers=owner, params={"path": "secret"})
    assert deleted.status_code == 204, deleted.text
    visible = await client.get(f"{base}/secret/key.txt", headers=member)
    assert visible.status_code == 200


async def test_reserved_looking_file_names_remain_addressable(env) -> None:
    client, srv, admin_auth = env
    owner = await create_user(client, admin_auth, username="reserved_file_owner")
    ws_id = await _team_with_roles(client, owner, srv, {})
    base = f"/api/workspaces/{ws_id}/files"

    for rel in ("acl", "docs/history", "x/restore", "x/versions/1"):
        written = await client.put(f"{base}/{rel}", headers=owner, content=rel.encode())
        assert written.status_code == 200, (rel, written.text)
        read = await client.get(f"{base}/{rel}", headers=owner)
        assert read.status_code == 200, (rel, read.text)
        assert read.content == rel.encode()

    # The version/ACL endpoints live outside the arbitrary-path namespace.
    acl = await client.get(f"/api/workspaces/{ws_id}/file-acl", headers=owner)
    assert acl.status_code == 200, acl.text
    for rel in ("acl", "docs/history"):
        history = await client.get(
            f"/api/workspaces/{ws_id}/file-history", headers=owner, params={"path": rel}
        )
        assert history.status_code == 200, (rel, history.text)
