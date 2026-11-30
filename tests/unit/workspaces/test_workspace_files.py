"""Shared workspace file service: versioning, path policy, index rebuild."""

from __future__ import annotations

from pathlib import Path

import pytest

from octop.config import OctopConfig
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.services import SharedServices, build_shared_services
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.paths import PathLayout
from octop.infra.workspaces.files import WorkspaceFileService
from octop.infra.workspaces.service import WorkspaceService


@pytest.fixture
def world(tmp_path: Path) -> dict[str, object]:
    db = SqlitePool(tmp_path / "octop.db")
    run_migrations(db)
    services = build_shared_services(db=db, paths=PathLayout(tmp_path), config=OctopConfig())
    owner_id = services.user_repo.create(username="owner", password_hash="h", role="user")
    team = WorkspaceService(services).create_team(owner_id, "Team")
    service = WorkspaceFileService(services, team)
    return {"services": services, "owner_id": owner_id, "team": team, "service": service}


def _code(exc: pytest.ExceptionInfo[OctopError]) -> ErrorCode:
    return exc.value.code


async def test_write_read_list_and_version_conflicts(world) -> None:
    service: WorkspaceFileService = world["service"]
    owner_id = int(world["owner_id"])

    first = await service.write(
        "files/notes.txt", b"hello", expected_version=None, actor_user_id=owner_id
    )
    assert first.version == 1
    assert first.sha256

    listed = await service.list("files")
    assert [item["path"] for item in listed] == ["files/notes.txt"]
    assert listed[0]["version"] == 1

    data, row = await service.read_bytes("files/notes.txt")
    assert data == b"hello"
    assert row.version == 1

    with pytest.raises(OctopError) as exc:
        await service.write(
            "files/notes.txt", b"again", expected_version=None, actor_user_id=owner_id
        )
    assert _code(exc) is ErrorCode.WORKSPACE_FILE_PRECONDITION_REQUIRED

    with pytest.raises(OctopError) as exc:
        await service.write(
            "files/notes.txt", b"again", expected_version=99, actor_user_id=owner_id
        )
    assert _code(exc) is ErrorCode.WORKSPACE_FILE_CONFLICT

    second = await service.write(
        "files/notes.txt", b"updated", expected_version=1, actor_user_id=owner_id
    )
    assert second.version == 2
    data, _ = await service.read_bytes("files/notes.txt")
    assert data == b"updated"


async def test_path_policy_rejects_traversal_and_runtime_files(world) -> None:
    service: WorkspaceFileService = world["service"]
    owner_id = int(world["owner_id"])
    for bad in (
        "../escape.txt",
        "a/../../escape.txt",
        "/etc/passwd",
        ".octop/auth/token",
        "memory.sqlite",
        "auth/token",
        "sessions/state",
    ):
        with pytest.raises(OctopError) as exc:
            await service.write(bad, b"x", expected_version=None, actor_user_id=owner_id)
        assert _code(exc) in {
            ErrorCode.WORKSPACE_FILE_INVALID,
            ErrorCode.WORKSPACE_FILE_FORBIDDEN,
        }


async def test_personal_workspace_has_no_shared_files(world) -> None:
    services: SharedServices = world["services"]
    owner_id = int(world["owner_id"])
    personal = WorkspaceService(services).ensure_personal_workspace(owner_id)
    assert personal is not None
    with pytest.raises(OctopError) as exc:
        WorkspaceFileService(services, personal)
    assert _code(exc) is ErrorCode.WORKSPACE_PERSONAL_IMMUTABLE


async def test_delete_and_recreate_version_flow(world) -> None:
    service: WorkspaceFileService = world["service"]
    owner_id = int(world["owner_id"])
    row = await service.write("a.txt", b"one", expected_version=None, actor_user_id=owner_id)
    with pytest.raises(OctopError) as exc:
        await service.delete("a.txt", expected_version=None, actor_user_id=owner_id)
    assert _code(exc) is ErrorCode.WORKSPACE_FILE_PRECONDITION_REQUIRED
    with pytest.raises(OctopError) as exc:
        await service.delete("a.txt", expected_version=row.version + 1, actor_user_id=owner_id)
    assert _code(exc) is ErrorCode.WORKSPACE_FILE_CONFLICT

    await service.delete("a.txt", expected_version=row.version, actor_user_id=owner_id)
    with pytest.raises(OctopError) as exc:
        await service.read_bytes("a.txt")
    assert _code(exc) is ErrorCode.WORKSPACE_FILE_NOT_FOUND

    recreated = await service.write("a.txt", b"two", expected_version=None, actor_user_id=owner_id)
    assert recreated.version == 1


async def test_move_file_and_directory_subtree(world) -> None:
    service: WorkspaceFileService = world["service"]
    owner_id = int(world["owner_id"])
    await service.write("dir/a.txt", b"a", expected_version=None, actor_user_id=owner_id)
    await service.write("dir/sub/b.txt", b"b", expected_version=None, actor_user_id=owner_id)

    root_listing = await service.list(".")
    dir_row = next(item for item in root_listing if item["path"] == "dir")
    moved = await service.move(
        "dir",
        "renamed",
        expected_version=int(dir_row["version"]),
        actor_user_id=owner_id,
    )
    assert moved.path == "renamed"
    assert (await service.read_bytes("renamed/a.txt"))[0] == b"a"
    assert (await service.read_bytes("renamed/sub/b.txt"))[0] == b"b"
    paths = {item["path"] for item in await service.list("renamed")}
    assert paths == {"renamed/a.txt", "renamed/sub"}

    file_row = await service.read_bytes("renamed/a.txt")
    with pytest.raises(OctopError) as exc:
        await service.move(
            "renamed/a.txt",
            "renamed/b.txt",
            expected_version=file_row[1].version + 1,
            actor_user_id=owner_id,
        )
    assert _code(exc) is ErrorCode.WORKSPACE_FILE_CONFLICT


async def test_index_stale_detection_and_rebuild(world) -> None:
    service: WorkspaceFileService = world["service"]
    owner_id = int(world["owner_id"])
    await service.write("notes.txt", b"one", expected_version=None, actor_user_id=owner_id)

    host = service.root / "notes.txt"
    host.write_bytes(b"changed outside")
    with pytest.raises(OctopError) as exc:
        await service.read_bytes("notes.txt")
    assert _code(exc) is ErrorCode.WORKSPACE_FILE_INDEX_STALE

    rebuilt = await service.rebuild_index(actor_user_id=owner_id)
    assert rebuilt["indexed"] >= 1
    data, _row = await service.read_bytes("notes.txt")
    assert data == b"changed outside"

    (service.root / "external.txt").write_text("external", encoding="utf-8")
    await service.rebuild_index(actor_user_id=owner_id)
    paths = {item["path"] for item in await service.list(".")}
    assert {"notes.txt", "external.txt"}.issubset(paths)

    (service.root / "external.txt").unlink()
    removed = await service.rebuild_index(actor_user_id=owner_id)
    assert removed["removed"] >= 1


async def test_workspace_file_quota_and_count(world, monkeypatch) -> None:
    from octop.infra.workspaces import files as files_module

    service: WorkspaceFileService = world["service"]
    owner_id = int(world["owner_id"])
    monkeypatch.setattr(files_module, "MAX_SHARED_WORKSPACE_BYTES", 5)
    await service.write("a.txt", b"123", expected_version=None, actor_user_id=owner_id)
    with pytest.raises(OctopError) as exc:
        await service.write("b.txt", b"456", expected_version=None, actor_user_id=owner_id)
    assert _code(exc) is ErrorCode.WORKSPACE_QUOTA_EXCEEDED
    monkeypatch.setattr(files_module, "MAX_SHARED_WORKSPACE_BYTES", 1024)
    monkeypatch.setattr(files_module, "MAX_SHARED_WORKSPACE_FILES", 1)
    with pytest.raises(OctopError) as exc:
        await service.write("c.txt", b"x", expected_version=None, actor_user_id=owner_id)
    assert _code(exc) is ErrorCode.WORKSPACE_QUOTA_EXCEEDED
