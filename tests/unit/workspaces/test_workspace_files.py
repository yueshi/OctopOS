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
from octop.infra.workspaces.members import WorkspaceMemberService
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
    # Delete bumped the deleted row to 2; recreate must not reuse the old token.
    assert recreated.version == 3

    with pytest.raises(OctopError) as exc:
        await service.write("a.txt", b"stale", expected_version=1, actor_user_id=owner_id)
    assert _code(exc) is ErrorCode.WORKSPACE_FILE_CONFLICT
    with pytest.raises(OctopError) as exc:
        await service.delete("a.txt", expected_version=1, actor_user_id=owner_id)
    assert _code(exc) is ErrorCode.WORKSPACE_FILE_CONFLICT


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

    await service.write("history.txt", b"one", expected_version=None, actor_user_id=owner_id)
    await service.write("history.txt", b"two", expected_version=1, actor_user_id=owner_id)
    history_row = await service.read_bytes("history.txt")
    await service.move(
        "history.txt",
        "moved-history.txt",
        expected_version=history_row[1].version,
        actor_user_id=owner_id,
    )
    assert service.history("history.txt") == []
    assert [row.version for row in service.history("moved-history.txt")] == [1]
    assert service.read_version("moved-history.txt", 1)[0] == b"one"


async def test_directory_version_tracks_subtree_changes(world) -> None:
    service: WorkspaceFileService = world["service"]
    owner_id = int(world["owner_id"])

    async def dir_version(path: str = "docs") -> int:
        rows = await service.list(".")
        return int(next(row for row in rows if row["path"] == path)["version"])

    await service.write("docs/a.txt", b"a", expected_version=None, actor_user_id=owner_id)
    first = await dir_version()
    await service.write("docs/b.txt", b"b", expected_version=None, actor_user_id=owner_id)
    second = await dir_version()
    assert second > first

    # A stale directory token must not delete a child created after it was read.
    with pytest.raises(OctopError) as exc:
        await service.delete("docs", expected_version=first, actor_user_id=owner_id)
    assert _code(exc) is ErrorCode.WORKSPACE_FILE_CONFLICT
    assert (await service.read_bytes("docs/a.txt"))[0] == b"a"

    # Overwriting a child must also invalidate the directory token.
    file_row = await service.read_bytes("docs/a.txt")
    await service.write(
        "docs/a.txt",
        b"a2",
        expected_version=file_row[1].version,
        actor_user_id=owner_id,
    )
    third = await dir_version()
    assert third > second

    with pytest.raises(OctopError) as exc:
        await service.move("docs", "moved", expected_version=second, actor_user_id=owner_id)
    assert _code(exc) is ErrorCode.WORKSPACE_FILE_CONFLICT

    moved = await service.move("docs", "moved", expected_version=third, actor_user_id=owner_id)
    assert moved.path == "moved"
    assert (await service.read_bytes("moved/a.txt"))[0] == b"a2"


async def test_case_only_variants_share_one_index_row(world) -> None:
    service: WorkspaceFileService = world["service"]
    services: SharedServices = world["services"]
    team = world["team"]
    owner_id = int(world["owner_id"])
    await service.write(
        "Finance/secret.txt", b"secret", expected_version=None, actor_user_id=owner_id
    )

    # A read through a case-only variant resolves to the stored spelling and
    # must not insert a second active index row.
    data, row = await service.read_bytes("finance/secret.txt")
    assert data == b"secret"
    assert row.path == "Finance/secret.txt"
    active = [
        item
        for item in services.workspace_file_repo.list_all(team.workspace_id)
        if item.path.casefold() == "finance/secret.txt"
    ]
    assert [item.path for item in active] == ["Finance/secret.txt"]

    with pytest.raises(OctopError) as exc:
        await service.write(
            "finance/other.txt", b"x", expected_version=None, actor_user_id=owner_id
        )
    assert _code(exc) is ErrorCode.WORKSPACE_FILE_CONFLICT
    with pytest.raises(OctopError) as exc:
        await service.write(
            "finance/secret.txt", b"x", expected_version=None, actor_user_id=owner_id
        )
    assert _code(exc) is ErrorCode.WORKSPACE_FILE_CONFLICT
    with pytest.raises(OctopError) as exc:
        await service.move(
            "Finance/secret.txt",
            "finance/secret2.txt",
            expected_version=row.version,
            actor_user_id=owner_id,
        )
    assert _code(exc) is ErrorCode.WORKSPACE_FILE_CONFLICT


async def test_directory_version_survives_delete_recreate(world) -> None:
    service: WorkspaceFileService = world["service"]
    owner_id = int(world["owner_id"])

    await service.write("docs/a.txt", b"a", expected_version=None, actor_user_id=owner_id)
    first = int(next(row for row in await service.list(".") if row["path"] == "docs")["version"])
    await service.delete("docs", expected_version=first, actor_user_id=owner_id)

    await service.write("docs/b.txt", b"b", expected_version=None, actor_user_id=owner_id)
    recreated = int(
        next(row for row in await service.list(".") if row["path"] == "docs")["version"]
    )
    assert recreated > first
    with pytest.raises(OctopError) as exc:
        await service.delete("docs", expected_version=first, actor_user_id=owner_id)
    assert _code(exc) is ErrorCode.WORKSPACE_FILE_CONFLICT
    assert (await service.read_bytes("docs/b.txt"))[0] == b"b"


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


async def test_file_version_history_and_restore(world) -> None:
    service: WorkspaceFileService = world["service"]
    owner_id = int(world["owner_id"])
    await service.write("history.txt", b"one", expected_version=None, actor_user_id=owner_id)
    await service.write("history.txt", b"two", expected_version=1, actor_user_id=owner_id)

    versions = service.history("history.txt")
    assert [row.version for row in versions] == [1]
    old, old_row = service.read_version("history.txt", 1)
    assert old == b"one"
    assert old_row.sha256

    restored = await service.restore("history.txt", 1, expected_version=2, actor_user_id=owner_id)
    assert restored.version == 3
    assert (await service.read_bytes("history.txt"))[0] == b"one"
    assert {row.version for row in service.history("history.txt")} == {1, 2}

    await service.delete("history.txt", expected_version=3, actor_user_id=owner_id)
    versions = service.history("history.txt")
    assert {row.version for row in versions} == {1, 2, 3}
    assert service.read_version("history.txt", 3)[0] == b"one"


async def test_version_workspace_byte_cap(world, monkeypatch) -> None:
    from octop.infra.workspaces import files as files_module

    service: WorkspaceFileService = world["service"]
    owner_id = int(world["owner_id"])
    monkeypatch.setattr(files_module, "MAX_VERSION_BYTES", 2)
    await service.write("capped.txt", b"one", expected_version=None, actor_user_id=owner_id)
    await service.write("capped.txt", b"two", expected_version=1, actor_user_id=owner_id)
    assert service.history("capped.txt") == []

    monkeypatch.setattr(files_module, "MAX_VERSION_BYTES", 1024)
    await service.write("capped.txt", b"six", expected_version=2, actor_user_id=owner_id)
    assert [row.version for row in service.history("capped.txt")] == [2]


async def test_path_acl_filters_listing_and_guards_writes(world) -> None:
    services: SharedServices = world["services"]
    team = world["team"]
    owner_id = int(world["owner_id"])
    member_id = services.user_repo.create(username="member", password_hash="h", role="user")
    viewer_id = services.user_repo.create(username="viewer", password_hash="h", role="user")
    members = WorkspaceMemberService(WorkspaceService(services))
    members.add_member(
        team.workspace_id, actor_user_id=owner_id, target_user_id=member_id, role="member"
    )
    members.add_member(
        team.workspace_id, actor_user_id=owner_id, target_user_id=viewer_id, role="viewer"
    )

    owner_files = WorkspaceFileService(services, team)
    await owner_files.write("open.txt", b"open", expected_version=None, actor_user_id=owner_id)
    await owner_files.write(
        "secret/key.txt", b"secret", expected_version=None, actor_user_id=owner_id
    )
    await owner_files.write(
        "docs/readme.txt", b"docs", expected_version=None, actor_user_id=owner_id
    )
    owner_files.set_acl(
        "secret",
        read_role="admin",
        write_role="admin",
        actor_user_id=owner_id,
    )
    owner_files.set_acl(
        "docs",
        read_role="member",
        write_role="admin",
        actor_user_id=owner_id,
    )

    member_files = WorkspaceFileService(services, team, actor_role="member")
    root = {item["path"] for item in await member_files.list(".")}
    assert "open.txt" in root
    assert "docs" in root
    assert "secret" not in root
    with pytest.raises(OctopError) as exc:
        await member_files.read_bytes("secret/key.txt")
    assert _code(exc) is ErrorCode.WORKSPACE_FILE_FORBIDDEN
    with pytest.raises(OctopError) as exc:
        await member_files.write(
            "docs/new.txt", b"x", expected_version=None, actor_user_id=member_id
        )
    assert _code(exc) is ErrorCode.WORKSPACE_FILE_FORBIDDEN
    assert [item["path"] for item in await member_files.list("docs")] == ["docs/readme.txt"]

    # A deeper rule overrides the parent rule for its own subtree.
    await owner_files.write(
        "secret/public/note.txt", b"note", expected_version=None, actor_user_id=owner_id
    )
    owner_files.set_acl(
        "secret/public",
        read_role="member",
        write_role="member",
        actor_user_id=owner_id,
    )
    assert (await member_files.read_bytes("secret/public/note.txt"))[0] == b"note"
    with pytest.raises(OctopError):
        await member_files.list("secret")

    viewer_files = WorkspaceFileService(services, team, actor_role="viewer")
    viewer_root = {item["path"] for item in await viewer_files.list(".")}
    assert "open.txt" in viewer_root
    assert "docs" not in viewer_root
    with pytest.raises(OctopError) as exc:
        await viewer_files.write("open.txt", b"x", expected_version=1, actor_user_id=viewer_id)
    assert _code(exc) is ErrorCode.WORKSPACE_FILE_FORBIDDEN

    with pytest.raises(OctopError):
        member_files.list_acl()
    assert {row.path for row in owner_files.list_acl()} == {"docs", "secret", "secret/public"}


async def test_path_acl_matching_is_case_insensitive(world) -> None:
    services: SharedServices = world["services"]
    team = world["team"]
    owner_id = int(world["owner_id"])
    owner_files = WorkspaceFileService(services, team)
    await owner_files.write(
        "Finance/secret.txt", b"secret", expected_version=None, actor_user_id=owner_id
    )
    owner_files.set_acl(
        "Finance",
        read_role="admin",
        write_role="admin",
        actor_user_id=owner_id,
    )

    member_files = WorkspaceFileService(services, team, actor_role="member")
    with pytest.raises(OctopError) as exc:
        await member_files.read_bytes("finance/secret.txt")
    assert _code(exc) is ErrorCode.WORKSPACE_FILE_FORBIDDEN
    root = {item["path"] for item in await member_files.list(".")}
    assert "Finance" not in root

    # Setting/deleting a case variant reuses the stored rule instead of
    # creating a duplicate that could win ambiguity by iteration order.
    owner_files.set_acl(
        "finance",
        read_role="admin",
        write_role="admin",
        actor_user_id=owner_id,
    )
    assert [row.path for row in owner_files.list_acl()] == ["Finance"]

    assert owner_files.delete_acl("FINANCE", actor_user_id=owner_id) is True
    assert owner_files.list_acl() == []


async def test_path_acl_blocks_subtree_delete_and_move(world) -> None:
    services: SharedServices = world["services"]
    team = world["team"]
    owner_id = int(world["owner_id"])
    member_id = services.user_repo.create(username="member", password_hash="h", role="user")
    WorkspaceMemberService(WorkspaceService(services)).add_member(
        team.workspace_id, actor_user_id=owner_id, target_user_id=member_id, role="member"
    )
    owner_files = WorkspaceFileService(services, team)
    await owner_files.write("mixed/public.txt", b"a", expected_version=None, actor_user_id=owner_id)
    await owner_files.write(
        "mixed/private.txt", b"b", expected_version=None, actor_user_id=owner_id
    )
    owner_files.set_acl(
        "mixed/private.txt",
        read_role="admin",
        write_role="admin",
        actor_user_id=owner_id,
    )
    member_files = WorkspaceFileService(services, team, actor_role="member")
    row = owner_files.index_row("mixed")
    assert row is not None
    with pytest.raises(OctopError) as exc:
        await member_files.delete("mixed", expected_version=row.version, actor_user_id=member_id)
    assert _code(exc) is ErrorCode.WORKSPACE_FILE_FORBIDDEN
    with pytest.raises(OctopError) as exc:
        await member_files.move(
            "mixed", "mixed2", expected_version=row.version, actor_user_id=member_id
        )
    assert _code(exc) is ErrorCode.WORKSPACE_FILE_FORBIDDEN
