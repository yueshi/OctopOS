"""Shared-workspace file service (P2 v1, local filesystem backend).

The bytes live under ``~/.octop/shared_workspaces/<workspace_id>/shared/``;
``workspace_files`` is only an index. All paths are normalized POSIX paths
relative to that root. Concurrency uses ``workspace_files.version`` as the
``If-Match`` token; writes reserve the version row before touching the backend,
so two workers cannot both win.
"""

from __future__ import annotations

import hashlib
import json
import logging
import posixpath
from pathlib import Path
from typing import TYPE_CHECKING, Any

from deepagents.backends.protocol import BackendProtocol
from octop_harness.backends import resolve_backend

from octop.infra.db.repos.workspace_files import (
    FILE_KIND_DIR,
    FILE_KIND_FILE,
    WorkspaceFileRow,
)
from octop.infra.db.repos.workspaces import WORKSPACE_ROLE_ADMIN, WORKSPACE_ROLE_RANK
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.workspaces.acl import (
    assert_path_allowed,
    required_role,
    role_allows,
    rule_is_within,
    validate_acl_roles,
)
from octop.infra.workspaces.quotas import (
    MAX_SHARED_WORKSPACE_BYTES,
    MAX_SHARED_WORKSPACE_FILES,
    quota_error,
)

if TYPE_CHECKING:
    from octop.infra.db.repos.workspaces import WorkspaceRow
    from octop.infra.db.services import SharedServices

MAX_SHARED_FILE_BYTES = 50 * 1024 * 1024
MAX_SHARED_PATH_CHARS = 1024
MAX_FILE_VERSIONS = 50
MAX_VERSION_BYTES = 2 * 1024 * 1024 * 1024

logger = logging.getLogger(__name__)

_DENIED_ANY_COMPONENT = frozenset(
    {
        ".octop",
        ".octop-auth",
        "memory.sqlite",
        "memory.sqlite-wal",
        "memory.sqlite-shm",
    }
)
_DENIED_TOP_LEVEL = frozenset({"auth", "sessions", "checkpoints"})


def _invalid_path(path: str) -> OctopError:
    return OctopError(ErrorCode.WORKSPACE_FILE_INVALID, f"invalid shared path: {path!r}")


def normalize_shared_path(path: str | None, *, allow_root: bool = False) -> str:
    """Normalize a shared-root POSIX path; reject escapes and runtime files."""
    raw = (path or "").strip().replace("\\", "/")
    if "\x00" in raw or raw.startswith("/"):
        raise _invalid_path(raw)
    if not raw or raw == ".":
        if allow_root:
            return "."
        raise _invalid_path(path or "")
    parts = raw.split("/")
    if any(part == ".." for part in parts):
        raise _invalid_path(path or "")
    normalized = posixpath.normpath(raw)
    if normalized in ("", ".", "..") or normalized.startswith("../"):
        raise _invalid_path(path or "")
    parts = [part for part in normalized.split("/") if part]
    if not parts or any(part.startswith("/") for part in parts):
        raise _invalid_path(path or "")
    if any(part in _DENIED_ANY_COMPONENT for part in parts):
        raise OctopError(
            ErrorCode.WORKSPACE_FILE_FORBIDDEN,
            "runtime files are not part of the shared content root",
        )
    if parts[0] in _DENIED_TOP_LEVEL:
        raise OctopError(
            ErrorCode.WORKSPACE_FILE_FORBIDDEN,
            "runtime files are not part of the shared content root",
        )
    result = "/".join(parts)
    if len(result) > MAX_SHARED_PATH_CHARS:
        raise _invalid_path(path or "")
    return result


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _backend_path(rel: str) -> str:
    return "/" if rel == "." else f"/{rel}"


def _entry_path(entry: Any) -> str:
    raw = entry.get("path") if isinstance(entry, dict) else getattr(entry, "path", "")
    return str(raw or "").replace("\\", "/").strip("/")


def _entry_is_dir(entry: Any) -> bool:
    value = entry.get("is_dir") if isinstance(entry, dict) else getattr(entry, "is_dir", False)
    return bool(value)


def _entry_size(entry: Any) -> int:
    value = entry.get("size") if isinstance(entry, dict) else getattr(entry, "size", 0)
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def _entry_modified(entry: Any) -> str | None:
    value = (
        entry.get("modified_at") if isinstance(entry, dict) else getattr(entry, "modified_at", None)
    )
    return str(value) if value is not None else None


class WorkspaceFileService:
    def __init__(
        self,
        services: SharedServices,
        workspace: WorkspaceRow,
        *,
        actor_role: str | None = None,
        platform_admin: bool = False,
    ) -> None:
        if workspace.kind != "team":
            raise OctopError(
                ErrorCode.WORKSPACE_PERSONAL_IMMUTABLE,
                "shared files are only available in team workspaces",
            )
        self._services = services
        self._workspace = workspace
        self._repo = services.workspace_file_repo
        self._root = services.paths.shared_workspaces_dir / workspace.workspace_id / "shared"
        self._backend_instance: BackendProtocol | None = None
        # ``actor_role=None`` means a trusted internal caller that has already
        # resolved membership; public transports pass the member role so path
        # ACLs are enforced.
        self._actor_role = actor_role
        self._platform_admin = platform_admin

    @property
    def workspace(self) -> WorkspaceRow:
        return self._workspace

    @property
    def root(self) -> Path:
        return self._root

    # ----- paths ----------------------------------------------------------

    def _ensure_root(self) -> Path:
        self._root.mkdir(parents=True, exist_ok=True)
        return self._root.resolve()

    def _host_path(self, rel: str) -> Path:
        root = self._ensure_root()
        candidate = root if rel == "." else (root / rel).resolve()
        if candidate != root and root not in candidate.parents:
            raise OctopError(
                ErrorCode.WORKSPACE_FILE_FORBIDDEN,
                f"shared path escapes the workspace root: {rel!r}",
            )
        return candidate

    def _get_backend(self) -> BackendProtocol:
        if self._backend_instance is None:
            root = self._ensure_root()
            self._backend_instance = resolve_backend(
                {"type": "filesystem", "root_dir": str(root), "virtual_mode": True},
                workspace_dir=root,
            )
        return self._backend_instance

    @staticmethod
    def _parent_paths(rel: str) -> list[str]:
        parts = rel.split("/")[:-1]
        return ["/".join(parts[: index + 1]) for index in range(len(parts))]

    def _audit(
        self,
        actor_user_id: int,
        action: str,
        rel: str,
        payload: dict[str, object],
    ) -> None:
        user = self._services.user_repo.get(actor_user_id)
        self._services.audit_repo.write(
            actor=user.username if user is not None else f"user:{actor_user_id}",
            action=action,
            target=rel,
            payload=json.dumps(payload, ensure_ascii=False),
            workspace_id=self._workspace.workspace_id,
        )

    def _index_row(self, rel: str) -> WorkspaceFileRow | None:
        return self._repo.get(self._workspace.workspace_id, rel)

    def _case_variant_conflict_conn(self, conn: Any, workspace_id: str, rel: str) -> str | None:
        """Return an existing spelling that differs only by case, if any."""
        for candidate in [*self._parent_paths(rel), rel]:
            row = self._repo.find_active_casefold_conn(conn, workspace_id, candidate)
            if row is not None and row.path != candidate:
                return row.path
        return None

    def index_row(self, path: str) -> WorkspaceFileRow | None:
        """Return the active index row for *path* (``None`` when unindexed)."""
        return self._index_row(normalize_shared_path(path))

    # ----- path ACL -------------------------------------------------------

    def _acl_bypassed(self) -> bool:
        if self._actor_role is None or self._platform_admin:
            return True
        rank = WORKSPACE_ROLE_RANK.get(self._actor_role, -1)
        return rank >= WORKSPACE_ROLE_RANK[WORKSPACE_ROLE_ADMIN]

    def _acl_rules(self) -> list[Any]:
        return self._services.workspace_path_acl_repo.list_for_workspace(
            self._workspace.workspace_id
        )

    def _check_access(self, rel: str, *, write: bool) -> None:
        if self._acl_bypassed():
            return
        assert_path_allowed(
            self._acl_rules(),
            rel,
            actor_role=self._actor_role,
            write=write,
        )

    def _check_subtree_access(self, rel: str) -> None:
        """Deny delete/move when a descendant requires a higher role."""
        if self._acl_bypassed():
            return
        for rule in self._acl_rules():
            if not rule_is_within(rule.path, rel):
                continue
            if not role_allows(self._actor_role, rule.read_role) or not role_allows(
                self._actor_role, rule.write_role
            ):
                raise OctopError(
                    ErrorCode.WORKSPACE_FILE_FORBIDDEN,
                    "shared path contains a restricted descendant",
                )

    def _require_admin(self, message: str) -> None:
        if not self._acl_bypassed():
            raise OctopError(ErrorCode.WORKSPACE_FILE_FORBIDDEN, message)

    def _canonical_acl_path(self, rel: str) -> str:
        """Reuse an existing rule's spelling instead of creating a case duplicate."""
        folded = rel.casefold()
        for rule in self._acl_rules():
            if str(rule.path).casefold() == folded:
                return str(rule.path)
        return rel

    def list_acl(self) -> list[Any]:
        self._require_admin("managing shared path ACLs requires the admin role")
        return self._acl_rules()

    def set_acl(
        self,
        path: str,
        *,
        read_role: str,
        write_role: str,
        actor_user_id: int,
    ) -> Any:
        self._require_admin("managing shared path ACLs requires the admin role")
        rel = self._canonical_acl_path(normalize_shared_path(path, allow_root=True))
        read_role, write_role = validate_acl_roles(read_role, write_role)
        row = self._services.workspace_path_acl_repo.upsert(
            workspace_id=self._workspace.workspace_id,
            path=rel,
            read_role=read_role,
            write_role=write_role,
            actor_user_id=actor_user_id,
        )
        self._audit(
            actor_user_id,
            "workspace.file.acl_set",
            rel,
            {"read_role": read_role, "write_role": write_role},
        )
        return row

    def delete_acl(self, path: str, *, actor_user_id: int) -> bool:
        self._require_admin("managing shared path ACLs requires the admin role")
        rel = self._canonical_acl_path(normalize_shared_path(path, allow_root=True))
        deleted = self._services.workspace_path_acl_repo.delete(
            self._workspace.workspace_id,
            rel,
        )
        if deleted:
            self._audit(actor_user_id, "workspace.file.acl_delete", rel, {})
        return deleted

    # ----- version history ------------------------------------------------

    @property
    def versions_root(self) -> Path:
        return self._root.parent / "versions"

    def _version_blob_path(self, storage_key: str) -> Path:
        root = self.versions_root.resolve()
        candidate = (root / storage_key).resolve()
        if candidate != root and root not in candidate.parents:
            raise OctopError(
                ErrorCode.WORKSPACE_FILE_FORBIDDEN,
                "version storage key escapes the workspace root",
            )
        return candidate

    async def _read_backend_bytes(self, rel: str) -> bytes | None:
        try:
            response = (await self._get_backend().adownload_files([_backend_path(rel)]))[0]
            if response.error is None and response.content is not None:
                return bytes(response.content)
        except Exception:
            logger.warning("failed to read old shared file version: %s", rel, exc_info=True)
        return None

    def _archive_version_conn(
        self,
        conn: Any,
        rel: str,
        row: WorkspaceFileRow,
        data: bytes,
        actor_user_id: int | None,
    ) -> None:
        """Write old bytes to content-addressed storage and record metadata."""
        sha = sha256_bytes(data)
        storage_key = sha
        root = self.versions_root
        root.mkdir(parents=True, exist_ok=True)
        blob = self._version_blob_path(storage_key)
        if not blob.exists():
            blob.write_bytes(data)
        self._services.workspace_file_version_repo.insert_conn(
            conn,
            workspace_id=self._workspace.workspace_id,
            path=rel,
            version=row.version,
            sha256=sha,
            size=len(data),
            actor_user_id=actor_user_id,
            storage_key=storage_key,
        )

    def _prune_versions(self, *paths: str) -> None:
        repo = self._services.workspace_file_version_repo
        stale: set[str] = set()
        for rel in paths:
            stale.update(repo.prune(self._workspace.workspace_id, rel, keep=MAX_FILE_VERSIONS))
        stale.update(
            repo.prune_workspace_bytes(
                self._workspace.workspace_id,
                max_bytes=MAX_VERSION_BYTES,
            )
        )
        for storage_key in stale:
            if repo.storage_key_referenced(storage_key):
                continue
            try:
                self._version_blob_path(storage_key).unlink(missing_ok=True)
            except OSError:
                logger.warning("failed to prune file version blob %s", storage_key)

    async def _collect_subtree_versions(
        self, rel: str
    ) -> list[tuple[str, WorkspaceFileRow, bytes]]:
        with self._services.db.connect() as conn:
            rows = self._repo.list_subtree_conn(
                conn,
                self._workspace.workspace_id,
                rel,
                include_deleted=False,
            )
        out: list[tuple[str, WorkspaceFileRow, bytes]] = []
        for row in rows:
            if row.kind != FILE_KIND_FILE:
                continue
            data = await self._read_backend_bytes(row.path)
            if data is not None:
                out.append((row.path, row, data))
        return out

    def history(
        self,
        path: str,
        *,
        limit: int = 50,
        offset: int = 0,
    ) -> list[Any]:
        rel = normalize_shared_path(path)
        self._require_admin("shared file history requires the admin role")
        return self._services.workspace_file_version_repo.list_for_path(
            self._workspace.workspace_id,
            rel,
            limit=limit,
            offset=offset,
        )

    def read_version(self, path: str, version: int) -> tuple[bytes, Any]:
        rel = normalize_shared_path(path)
        self._require_admin("shared file history requires the admin role")
        row = self._services.workspace_file_version_repo.get(
            self._workspace.workspace_id,
            rel,
            version,
        )
        if row is None:
            raise OctopError(
                ErrorCode.WORKSPACE_FILE_NOT_FOUND,
                f"shared file version not found: {rel!r} v{version}",
            )
        blob = self._version_blob_path(row.storage_key)
        try:
            data = blob.read_bytes()
        except OSError as exc:
            raise OctopError(
                ErrorCode.WORKSPACE_FILE_NOT_FOUND,
                f"shared file version blob missing: {rel!r} v{version}",
            ) from exc
        if sha256_bytes(data) != row.sha256:
            raise OctopError(
                ErrorCode.WORKSPACE_FILE_INDEX_STALE,
                f"shared file version checksum mismatch: {rel!r} v{version}",
            )
        return data, row

    async def restore(
        self,
        path: str,
        version: int,
        *,
        expected_version: int | None,
        actor_user_id: int,
    ) -> WorkspaceFileRow:
        rel = normalize_shared_path(path)
        self._require_admin("restoring a shared file requires the admin role")
        data, _old = self.read_version(rel, version)
        row = await self.write(
            rel,
            data,
            expected_version=expected_version,
            actor_user_id=actor_user_id,
        )
        self._audit(
            actor_user_id,
            "workspace.file.restore",
            rel,
            {"from_version": version, "version": row.version},
        )
        return row

    # ----- list / read ----------------------------------------------------

    async def list(self, path: str | None = ".") -> list[dict[str, object]]:
        rel = normalize_shared_path(path, allow_root=True)
        self._check_access(rel, write=False)
        self._ensure_root()
        if rel != ".":
            host = self._host_path(rel)
            if not host.is_dir():
                raise OctopError(ErrorCode.WORKSPACE_FILE_NOT_FOUND, f"not a directory: {rel!r}")
        result = await self._get_backend().als(_backend_path(rel))
        if result.error:
            raise OctopError(
                ErrorCode.WORKSPACE_FILE_NOT_FOUND,
                f"cannot list shared directory: {result.error}",
            )
        entries = getattr(result, "entries", None) or []
        out: list[dict[str, object]] = []
        acl_rules = [] if self._acl_bypassed() else self._acl_rules()
        with self._services.db.transaction() as conn:
            for entry in entries:
                child = _entry_path(entry)
                if not child:
                    continue
                try:
                    child_rel = normalize_shared_path(child)
                except OctopError:
                    continue
                if rel != "." and not child_rel.startswith(f"{rel}/"):
                    child_rel = f"{rel}/{posixpath.basename(child_rel)}"
                if not self._acl_bypassed() and not role_allows(
                    self._actor_role,
                    required_role(acl_rules, child_rel, write=False),
                ):
                    continue
                kind = FILE_KIND_DIR if _entry_is_dir(entry) else FILE_KIND_FILE
                size = 0 if kind == FILE_KIND_DIR else _entry_size(entry)
                index_row = self._repo.get_conn(conn, self._workspace.workspace_id, child_rel)
                if index_row is None:
                    index_row = self._repo.find_active_casefold_conn(
                        conn, self._workspace.workspace_id, child_rel
                    )
                    if index_row is not None:
                        index_row = self._repo.upsert_index_conn(
                            conn,
                            workspace_id=self._workspace.workspace_id,
                            path=index_row.path,
                            kind=kind,
                            size=size,
                            sha256=index_row.sha256,
                            actor_user_id=None,
                        )
                if index_row is None or index_row.kind != kind:
                    index_row = self._repo.upsert_index_conn(
                        conn,
                        workspace_id=self._workspace.workspace_id,
                        path=child_rel,
                        kind=kind,
                        size=size,
                        sha256="",
                        actor_user_id=None,
                    )
                elif kind == FILE_KIND_FILE and index_row.size != size:
                    index_row = self._repo.upsert_index_conn(
                        conn,
                        workspace_id=self._workspace.workspace_id,
                        path=child_rel,
                        kind=kind,
                        size=size,
                        sha256=index_row.sha256,
                        actor_user_id=None,
                    )
                out.append(
                    {
                        "path": child_rel,
                        "name": posixpath.basename(child_rel),
                        "kind": kind,
                        "size": size,
                        "version": index_row.version,
                        "sha256": index_row.sha256,
                        "modified_at": _entry_modified(entry),
                    }
                )
        return sorted(out, key=lambda item: str(item["path"]))

    async def read_bytes(self, path: str) -> tuple[bytes, WorkspaceFileRow]:
        rel = normalize_shared_path(path)
        self._check_access(rel, write=False)
        row = self._index_row(rel)
        if row is None:
            # Treat case-only variants as the same object and read the stored
            # spelling, so a read cannot create a second active index row.
            with self._services.db.connect() as conn:
                case_row = self._repo.find_active_casefold_conn(
                    conn, self._workspace.workspace_id, rel
                )
            if case_row is not None and case_row.path != rel:
                rel = case_row.path
                row = case_row
        if row is not None and row.kind == FILE_KIND_DIR:
            raise OctopError(ErrorCode.WORKSPACE_FILE_INVALID, "path is a directory")
        self._host_path(rel)
        response = (await self._get_backend().adownload_files([_backend_path(rel)]))[0]
        if response.error is not None or response.content is None:
            raise OctopError(
                ErrorCode.WORKSPACE_FILE_NOT_FOUND,
                f"shared file not found: {rel!r}",
            )
        data = bytes(response.content)
        sha = sha256_bytes(data)
        if row is not None and row.sha256 and row.sha256 != sha:
            raise OctopError(
                ErrorCode.WORKSPACE_FILE_INDEX_STALE,
                f"shared file changed outside the index: {rel!r}",
            )
        with self._services.db.transaction() as conn:
            row = self._repo.upsert_index_conn(
                conn,
                workspace_id=self._workspace.workspace_id,
                path=rel,
                kind=FILE_KIND_FILE,
                size=len(data),
                sha256=sha,
                actor_user_id=None,
            )
        return data, row

    async def read_text(self, path: str, *, max_bytes: int = 256 * 1024) -> str:
        data, _row = await self.read_bytes(path)
        if len(data) > max_bytes:
            raise OctopError(
                ErrorCode.WORKSPACE_FILE_TOO_LARGE,
                f"shared file is larger than {max_bytes} bytes",
            )
        try:
            return data.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise OctopError(
                ErrorCode.WORKSPACE_FILE_INVALID, "shared file is not UTF-8 text"
            ) from exc

    # ----- write / delete / move -----------------------------------------

    async def write(
        self,
        path: str,
        data: bytes,
        *,
        expected_version: int | None,
        actor_user_id: int,
    ) -> WorkspaceFileRow:
        rel = normalize_shared_path(path)
        self._check_access(rel, write=True)
        if len(data) > MAX_SHARED_FILE_BYTES:
            raise OctopError(
                ErrorCode.WORKSPACE_FILE_TOO_LARGE,
                f"shared file exceeds {MAX_SHARED_FILE_BYTES} bytes",
            )
        host = self._host_path(rel)
        if host.exists() and host.is_dir():
            raise OctopError(ErrorCode.WORKSPACE_FILE_INVALID, "path is a directory")
        try:
            host.parent.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            raise OctopError(
                ErrorCode.WORKSPACE_FILE_CONFLICT,
                f"cannot create the shared directory: {exc}",
            ) from exc
        sha = sha256_bytes(data)
        workspace_id = self._workspace.workspace_id
        existing_for_history = self._index_row(rel)
        old_data = (
            await self._read_backend_bytes(rel)
            if existing_for_history is not None
            and existing_for_history.kind == FILE_KIND_FILE
            and expected_version == existing_for_history.version
            else None
        )
        with self._services.db.transaction() as conn:
            existing = self._repo.get_conn(conn, workspace_id, rel)
            conflict = self._case_variant_conflict_conn(conn, workspace_id, rel)
            if conflict is not None:
                raise OctopError(
                    ErrorCode.WORKSPACE_FILE_CONFLICT,
                    f"shared path conflicts by case with {conflict!r}",
                )
            used_bytes = self._repo.total_bytes_conn(conn, workspace_id)
            replace_bytes = existing.size if existing is not None else 0
            if used_bytes - replace_bytes + len(data) > MAX_SHARED_WORKSPACE_BYTES:
                raise quota_error(
                    "shared_file_bytes",
                    limit=MAX_SHARED_WORKSPACE_BYTES,
                    used=used_bytes,
                )
            if (
                existing is None
                and self._repo.count_files_conn(conn, workspace_id) >= MAX_SHARED_WORKSPACE_FILES
            ):
                raise quota_error(
                    "shared_files",
                    limit=MAX_SHARED_WORKSPACE_FILES,
                    used=MAX_SHARED_WORKSPACE_FILES,
                )
            if existing is not None:
                if expected_version is None:
                    raise OctopError(
                        ErrorCode.WORKSPACE_FILE_PRECONDITION_REQUIRED,
                        "overwriting a shared file requires If-Match",
                    )
                if existing.kind == FILE_KIND_DIR:
                    raise OctopError(ErrorCode.WORKSPACE_FILE_INVALID, "path is a directory")
                if not self._repo.bump_conn(
                    conn,
                    workspace_id,
                    rel,
                    expected_version=expected_version,
                    size=len(data),
                    sha256=sha,
                    updated_by=actor_user_id,
                ):
                    raise OctopError(
                        ErrorCode.WORKSPACE_FILE_CONFLICT,
                        "shared file version does not match If-Match",
                    )
            else:
                if expected_version is not None:
                    raise OctopError(
                        ErrorCode.WORKSPACE_FILE_CONFLICT,
                        "cannot match a version for a new shared file",
                    )
                if host.exists():
                    raise OctopError(
                        ErrorCode.WORKSPACE_FILE_INDEX_STALE,
                        "file exists outside the shared index; rebuild the index",
                    )
                self._repo.insert_conn(
                    conn,
                    workspace_id=workspace_id,
                    path=rel,
                    kind=FILE_KIND_FILE,
                    size=len(data),
                    sha256=sha,
                    created_by=actor_user_id,
                )
            if existing is not None and old_data is not None:
                self._archive_version_conn(
                    conn,
                    rel,
                    existing,
                    old_data,
                    actor_user_id,
                )
            parent_paths = self._parent_paths(rel)
            for parent in parent_paths:
                self._repo.upsert_index_conn(
                    conn,
                    workspace_id=workspace_id,
                    path=parent,
                    kind=FILE_KIND_DIR,
                    size=0,
                    sha256="",
                    actor_user_id=actor_user_id,
                )
            self._repo.bump_dirs_conn(
                conn,
                workspace_id,
                parent_paths,
                updated_by=actor_user_id,
            )
            response = (await self._get_backend().aupload_files([(_backend_path(rel), data)]))[0]
            if response.error is not None:
                raise OctopError(
                    ErrorCode.INTERNAL_ERROR,
                    f"shared file write failed: {response.error}",
                )
        row = self._index_row(rel)
        if row is None:
            raise OctopError(ErrorCode.INTERNAL_ERROR, "shared file index disappeared")
        self._audit(
            actor_user_id,
            "workspace.file.write",
            rel,
            {"version": row.version, "sha256": row.sha256, "size": row.size},
        )
        self._prune_versions(rel)
        return row

    async def delete(self, path: str, *, expected_version: int | None, actor_user_id: int) -> None:
        rel = normalize_shared_path(path)
        self._check_access(rel, write=True)
        self._check_subtree_access(rel)
        workspace_id = self._workspace.workspace_id
        row = self._index_row(rel)
        if row is None:
            raise OctopError(ErrorCode.WORKSPACE_FILE_NOT_FOUND, f"shared file not found: {rel!r}")
        if expected_version is None:
            raise OctopError(
                ErrorCode.WORKSPACE_FILE_PRECONDITION_REQUIRED,
                "deleting a shared file requires If-Match",
            )
        if row.version != expected_version:
            raise OctopError(
                ErrorCode.WORKSPACE_FILE_CONFLICT,
                "shared file version does not match If-Match",
            )
        self._host_path(rel)
        archive_items = await self._collect_subtree_versions(rel)
        with self._services.db.transaction() as conn:
            if not self._repo.mark_deleted_conn(
                conn,
                workspace_id,
                rel,
                expected_version=expected_version,
                updated_by=actor_user_id,
                subtree=row.kind == FILE_KIND_DIR,
            ):
                raise OctopError(
                    ErrorCode.WORKSPACE_FILE_CONFLICT,
                    "shared file version does not match If-Match",
                )
            for child_rel, child_row, data in archive_items:
                self._archive_version_conn(
                    conn,
                    child_rel,
                    child_row,
                    data,
                    actor_user_id,
                )
            self._repo.bump_dirs_conn(
                conn,
                workspace_id,
                self._parent_paths(rel),
                updated_by=actor_user_id,
            )
            response = await self._get_backend().adelete(_backend_path(rel))
            if response.error is not None and "not found" not in response.error.lower():
                raise OctopError(
                    ErrorCode.INTERNAL_ERROR,
                    f"shared file delete failed: {response.error}",
                )
        self._audit(
            actor_user_id,
            "workspace.file.delete",
            rel,
            {"version": expected_version, "kind": row.kind},
        )
        self._prune_versions(*(child_rel for child_rel, _row, _data in archive_items))

    async def move(
        self,
        source: str,
        destination: str,
        *,
        expected_version: int | None,
        actor_user_id: int,
    ) -> WorkspaceFileRow:
        src = normalize_shared_path(source)
        dest = normalize_shared_path(destination)
        self._check_access(src, write=True)
        self._check_access(dest, write=True)
        self._check_subtree_access(src)
        if dest == src or dest.startswith(f"{src}/"):
            raise OctopError(
                ErrorCode.WORKSPACE_FILE_INVALID,
                "cannot move a shared path into itself",
            )
        workspace_id = self._workspace.workspace_id
        row = self._index_row(src)
        if row is None:
            raise OctopError(ErrorCode.WORKSPACE_FILE_NOT_FOUND, f"shared file not found: {src!r}")
        if expected_version is None:
            raise OctopError(
                ErrorCode.WORKSPACE_FILE_PRECONDITION_REQUIRED,
                "moving a shared file requires If-Match",
            )
        if row.version != expected_version:
            raise OctopError(
                ErrorCode.WORKSPACE_FILE_CONFLICT,
                "shared file version does not match If-Match",
            )
        if self._index_row(dest) is not None:
            raise OctopError(
                ErrorCode.WORKSPACE_FILE_CONFLICT,
                f"destination already exists: {dest!r}",
            )
        src_host = self._host_path(src)
        dest_host = self._host_path(dest)
        if dest_host.exists():
            raise OctopError(
                ErrorCode.WORKSPACE_FILE_CONFLICT,
                f"destination already exists: {dest!r}",
            )
        dest_host.parent.mkdir(parents=True, exist_ok=True)
        with self._services.db.transaction() as conn:
            for candidate in (src, dest):
                conflict = self._case_variant_conflict_conn(conn, workspace_id, candidate)
                if conflict is not None:
                    raise OctopError(
                        ErrorCode.WORKSPACE_FILE_CONFLICT,
                        f"shared path conflicts by case with {conflict!r}",
                    )
            moved = self._repo.move_subtree_conn(
                conn,
                workspace_id,
                src,
                dest,
                expected_source_version=expected_version,
                updated_by=actor_user_id,
            )
            if moved is None:
                raise OctopError(
                    ErrorCode.WORKSPACE_FILE_CONFLICT,
                    "shared file version does not match If-Match",
                )
            self._services.workspace_file_version_repo.move_paths_conn(
                conn,
                workspace_id,
                src,
                dest,
            )
            dest_parents = self._parent_paths(dest)
            for parent in dest_parents:
                self._repo.upsert_index_conn(
                    conn,
                    workspace_id=workspace_id,
                    path=parent,
                    kind=FILE_KIND_DIR,
                    size=0,
                    sha256="",
                    actor_user_id=actor_user_id,
                )
            touched_parents = list(dict.fromkeys([*self._parent_paths(src), *dest_parents]))
            self._repo.bump_dirs_conn(
                conn,
                workspace_id,
                touched_parents,
                updated_by=actor_user_id,
            )
            src_host.rename(dest_host)
        self._audit(
            actor_user_id,
            "workspace.file.move",
            src,
            {"destination": dest, "version": expected_version},
        )
        moved_row = self._index_row(dest)
        if moved_row is None:
            raise OctopError(ErrorCode.INTERNAL_ERROR, "moved file index disappeared")
        return moved_row

    # ----- index maintenance ---------------------------------------------

    async def rebuild_index(self, *, actor_user_id: int) -> dict[str, int]:
        root = self._ensure_root()
        workspace_id = self._workspace.workspace_id
        active: set[str] = set()
        indexed = 0
        with self._services.db.transaction() as conn:
            for host in sorted(root.rglob("*")):
                if host.is_symlink():
                    continue
                try:
                    resolved = host.resolve()
                    if resolved != root and root not in resolved.parents:
                        continue
                    rel = host.relative_to(root).as_posix()
                    rel = normalize_shared_path(rel)
                except (OSError, ValueError, OctopError):
                    continue
                if host.is_dir():
                    kind = FILE_KIND_DIR
                    size = 0
                    sha = ""
                elif host.is_file():
                    kind = FILE_KIND_FILE
                    size = host.stat().st_size
                    sha = _sha256_file(host)
                else:
                    continue
                self._repo.upsert_index_conn(
                    conn,
                    workspace_id=workspace_id,
                    path=rel,
                    kind=kind,
                    size=size,
                    sha256=sha,
                    actor_user_id=actor_user_id,
                )
                active.add(rel)
                indexed += 1
            removed = self._repo.mark_missing_deleted_conn(
                conn,
                workspace_id,
                active,
                updated_by=actor_user_id,
            )
        self._audit(
            actor_user_id,
            "workspace.file.reindex",
            ".",
            {"indexed": indexed, "removed": removed},
        )
        return {"indexed": indexed, "removed": removed}


__all__ = [
    "MAX_SHARED_FILE_BYTES",
    "WorkspaceFileService",
    "normalize_shared_path",
    "sha256_bytes",
]
