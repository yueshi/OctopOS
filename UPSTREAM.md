---
upstream_repo: TencentCloud/Octop
base_tag: v1.0.3
base_commit: ba107b303fd5e539f0a7fadb72e378f5bde28f13
synced_at: 2026-12-26
fork_version: 1.0.3+octopos.1
ports: []
---

# Upstream Tracking

OctopOS fork 与上游 [TencentCloud/Octop](https://github.com/TencentCloud/Octop) 基线的唯一事实来源。
机制说明见 [design/upstream-follow-and-merge-mechanism.md](design/upstream-follow-and-merge-mechanism.md)；
校验见 `tests/unit/test_upstream_manifest.py`。

## 字段

- `base_tag` / `base_commit`：上次对齐的上游版本及 main 所基于的提交（必须是 main 的祖先）。
- `synced_at`：该基线落地的日期。
- `fork_version`：必须与 `pyproject.toml` 的 `version` 一致；Release Sync 后改为 `<base>+octopos.N`。
- `ports`：beta 期手工移植、尚未包含在 `base_tag` 中的上游提交；下一次 Release Sync 后清空。

## 当前状态（2026-12-26）

- 已通过前移式 Release Sync 对齐上游 **v1.0.3**（`ba107b303`）并恢复真实祖先关系；此后上游发版可直接 `git merge <next-tag>` 增量同步（merge-base 即上一基线 tag）。
- 本次同步报告：[design/upstream-v1.0.3-sync-report.md](design/upstream-v1.0.3-sync-report.md)；评估：[design/upstream-v1.0.3-review.md](design/upstream-v1.0.3-review.md)。
- 历史评估：design/upstream-1.0.3b12-merge-candidates.md、design/upstream-1.0.3b14-review.md。
