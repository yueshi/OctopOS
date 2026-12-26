"""Guard for the UPSTREAM.md baseline declaration (design/upstream-follow-and-merge-mechanism.md)."""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
MANIFEST = REPO / "UPSTREAM.md"
REQUIRED_KEYS = ("upstream_repo", "base_tag", "base_commit", "synced_at", "fork_version", "ports")


def _front_matter(text: str) -> dict[str, list[str]]:
    if not text.startswith("---\n"):
        raise AssertionError("UPSTREAM.md 缺少 front matter")
    head, sep, _ = text[4:].partition("\n---\n")
    if not sep:
        raise AssertionError("UPSTREAM.md front matter 未闭合")
    fields: dict[str, list[str]] = {}
    current: str | None = None
    for line in head.splitlines():
        match = re.match(r"^([a-z_]+):\s*(.*)$", line)
        if match:
            current = match.group(1)
            value = match.group(2).strip()
            fields[current] = [value] if value else []
        elif current is not None and line.startswith((" ", "\t")):
            fields[current].append(line.strip())
        elif line.strip():
            raise AssertionError(f"无法解析的 front matter 行: {line!r}")
    return fields


def _pyproject_version() -> str:
    for line in (REPO / "pyproject.toml").read_text(encoding="utf-8").splitlines():
        if line.startswith("version = "):
            return line.split("=", 1)[1].strip().strip('"')
    raise AssertionError("pyproject.toml 没有 version")


def _git(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(["git", *args], cwd=REPO, capture_output=True, text=True, check=False)


def test_manifest_fields_are_complete_and_valid() -> None:
    fields = _front_matter(MANIFEST.read_text(encoding="utf-8"))
    missing = [key for key in REQUIRED_KEYS if key not in fields]
    assert not missing, f"UPSTREAM.md 缺少字段: {missing}"
    assert fields["base_tag"], "base_tag 为空"
    assert fields["base_commit"], "base_commit 为空"
    assert re.fullmatch(r"v\d+\.\d+\.\d+[0-9A-Za-z.]*", fields["base_tag"][0])
    assert re.fullmatch(r"[0-9a-f]{40}", fields["base_commit"][0])
    assert fields["fork_version"][0] == _pyproject_version()


def test_ports_entries_are_well_formed() -> None:
    ports = _front_matter(MANIFEST.read_text(encoding="utf-8"))["ports"]
    entries = [line for line in ports if line and line != "[]"]
    for entry in entries:
        assert entry.startswith("- {") and entry.endswith("}"), entry
        assert re.search(r"tag: v\d", entry), entry
        assert "fork_commits: [" in entry, entry
        assert "reason: " in entry, entry


def test_base_commit_is_ancestor_of_head() -> None:
    fields = _front_matter(MANIFEST.read_text(encoding="utf-8"))
    base_commit = fields["base_commit"][0]
    if _git("rev-parse", "--git-dir").returncode != 0:
        pytest.skip("not a git checkout")
    if _git("rev-parse", "--is-shallow-repository").stdout.strip() == "true":
        pytest.skip("shallow clone: ancestry check needs full git history")
    exists = _git("cat-file", "-e", f"{base_commit}^{{commit}}").returncode == 0
    assert exists, f"base_commit {base_commit} 不在本地对象库，请确认已合入 main 历史"
    assert _git("merge-base", "--is-ancestor", base_commit, "HEAD").returncode == 0, (
        f"UPSTREAM.md 的 base_commit {base_commit} 不是 HEAD 的祖先——基线声明与 git 历史不一致"
    )
