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
