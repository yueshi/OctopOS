"""Path-prefix access rules for shared workspace files.

Rules are stored per workspace/path. The most specific (deepest) matching rule
wins; without a rule the shared-root defaults apply: every member may read and
members (not viewers) may write. Workspace owners/admins always bypass these
rules so a bad rule cannot lock them out of their own space.

Only ``viewer``, ``member`` and ``admin`` can be required by a rule: ``owner``
is never needed because owners bypass the check.

Prefix matching is case-insensitive. On Windows/macOS case-insensitive volumes
``Finance/`` and ``finance/`` are the same directory, so an exact-case match
would let a case-only variant bypass a rule; on case-sensitive volumes this is
intentionally conservative and can only restrict more, never less.
"""

from __future__ import annotations

from collections.abc import Iterable
from typing import Protocol

from octop.infra.db.repos.workspaces import (
    WORKSPACE_ROLE_ADMIN,
    WORKSPACE_ROLE_MEMBER,
    WORKSPACE_ROLE_RANK,
    WORKSPACE_ROLE_VIEWER,
)
from octop.infra.errors import ErrorCode, OctopError

DEFAULT_READ_ROLE = WORKSPACE_ROLE_VIEWER
DEFAULT_WRITE_ROLE = WORKSPACE_ROLE_MEMBER
ACL_ROLES = (WORKSPACE_ROLE_VIEWER, WORKSPACE_ROLE_MEMBER, WORKSPACE_ROLE_ADMIN)


class AclRule(Protocol):
    path: str
    read_role: str
    write_role: str


def path_depth(path: str) -> int:
    return 0 if path == "." else path.count("/") + 1


def rule_covers(rule_path: str, path: str) -> bool:
    if rule_path == ".":
        return True
    folded_rule = rule_path.casefold()
    folded_path = path.casefold()
    return folded_path == folded_rule or folded_path.startswith(f"{folded_rule}/")


def rule_is_within(rule_path: str, ancestor: str) -> bool:
    """True when *rule_path* is *ancestor* or a descendant of it."""
    if rule_path == ".":
        return False
    folded_rule = rule_path.casefold()
    folded_ancestor = ancestor.casefold()
    return folded_rule == folded_ancestor or folded_rule.startswith(f"{folded_ancestor}/")


def matching_rule(rules: Iterable[AclRule], path: str) -> AclRule | None:
    best: AclRule | None = None
    for rule in rules:
        if not rule_covers(rule.path, path):
            continue
        if best is None or path_depth(rule.path) > path_depth(best.path):
            best = rule
    return best


def required_role(rules: Iterable[AclRule], path: str, *, write: bool) -> str:
    rule = matching_rule(rules, path)
    if rule is None:
        return DEFAULT_WRITE_ROLE if write else DEFAULT_READ_ROLE
    return rule.write_role if write else rule.read_role


def role_allows(role: str | None, required: str) -> bool:
    if role is None:
        return False
    return WORKSPACE_ROLE_RANK.get(role, -1) >= WORKSPACE_ROLE_RANK.get(required, 99)


def validate_acl_roles(read_role: str, write_role: str) -> tuple[str, str]:
    for role in (read_role, write_role):
        if role not in ACL_ROLES:
            raise OctopError(
                ErrorCode.WORKSPACE_ROLE_INVALID,
                f"path ACL role must be one of {', '.join(ACL_ROLES)}",
            )
    if WORKSPACE_ROLE_RANK[write_role] < WORKSPACE_ROLE_RANK[read_role]:
        raise OctopError(
            ErrorCode.WORKSPACE_ROLE_INVALID,
            "path ACL write role cannot be lower than its read role",
        )
    return read_role, write_role


def assert_path_allowed(
    rules: Iterable[AclRule],
    path: str,
    *,
    actor_role: str | None,
    write: bool,
) -> None:
    if actor_role is None:
        return
    if WORKSPACE_ROLE_RANK.get(actor_role, -1) >= WORKSPACE_ROLE_RANK[WORKSPACE_ROLE_ADMIN]:
        return
    required = required_role(rules, path, write=write)
    if not role_allows(actor_role, required):
        raise OctopError(
            ErrorCode.WORKSPACE_FILE_FORBIDDEN,
            f"shared path requires the {required!r} role",
        )


__all__ = [
    "ACL_ROLES",
    "DEFAULT_READ_ROLE",
    "DEFAULT_WRITE_ROLE",
    "assert_path_allowed",
    "matching_rule",
    "path_depth",
    "required_role",
    "role_allows",
    "rule_covers",
    "rule_is_within",
    "validate_acl_roles",
]
