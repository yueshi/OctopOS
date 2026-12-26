---
upstream_repo: TencentCloud/Octop
base_tag: v1.0.3b9
base_commit: 5e3fedd76b1d57edfa00450c94b7c2da7397824f
synced_at: 2026-12-04
fork_version: 1.0.3b9
ports:
  - {tag: v1.0.3b12, fork_commits: [8cae8075, 2662f734, 97a7dd09, bd641847, 3483c9f0, adb378e3, b891c136], reason: security}
  - {tag: v1.0.3b14, fork_commits: [227a2c2a, 85f4f359, 0c59b8a9], reason: security + stability fixes}
---

# Upstream Tracking

OctopOS fork 与上游 [TencentCloud/Octop](https://github.com/TencentCloud/Octop) 基线的唯一事实来源。
机制说明见 [design/upstream-follow-and-merge-mechanism.md](design/upstream-follow-and-merge-mechanism.md)；
校验见 `tests/unit/test_upstream_manifest.py`。

## 字段

- `base_tag` / `base_commit`：上次对齐的上游版本及 main 所基于的提交（必须是 main 的祖先）。
- `synced_at`：该基线落地的日期。
- `fork_version`：必须与 `pyproject.toml` 的 `version` 一致；Release Sync 后改为 `<base>+octopos.N`（如 `1.0.3+octopos.1`）。
- `ports`：beta 期手工移植、尚未包含在 `base_tag` 中的上游提交；下一次 Release Sync 后清空。

## 当前状态（2026-12-26）

- 上游已发布正式版 **v1.0.3**（`ba107b303`）；当前基线仍是 v1.0.3b9 快照 + b12/b14 定点移植。
- 下一轮 Release Sync：v1.0.3 —— 评估见 [design/upstream-v1.0.3-review.md](design/upstream-v1.0.3-review.md)。
- 历史评估：design/upstream-1.0.3b12-merge-candidates.md、design/upstream-1.0.3b14-review.md。
