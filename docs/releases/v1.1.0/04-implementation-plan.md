# OctopOS v1.1.0 开发落地计划

> 状态：Draft for review
> 日期：2026-12-03
> 配套文档：[FRD](./03-frd.md)、[系统架构](./01-architecture.md)、[功能清单](./02-feature-inventory.md)
> 计划口径：**10 周、2 名后端 + 1 名前端 + 0.5 名 QA + 0.25 名领域顾问 + 0.5 名发布/运维**。人力不同则按里程碑顺序裁剪，不改变依赖关系。

---

## 0. 摘要

v1.1.0 不是单一功能版本，而是**把已积累的功能栈收口成一次可信发布**。计划分两条并行主线：

```text
主线 A（平台不变量）   M1 安装可信 → M2 回合可恢复 → M3 历史单一真相 → M4 发布可验证
主线 B（版本主题）     M0 基线冻结 → M5 内装设计 GA → M6 发布候选
```

关键原则：

1. **先冻结，再改造**：M0 不完成，不做 schema/行为变更。
2. **先双写，再切读**：P0-3 不允许一次性替换历史读路径。
3. **每项都有回退开关**：canonical 读、发布 smoke、上下文恢复都可独立关闭。
4. **验收以场景为准**：不以“代码合入”为完成，以 FRD §8 的验收矩阵为准。

---

## 1. 前置条件

| # | 条件 | 负责 | 完成标志 |
|---|---|---|---|
| P-1 | 当前分支栈可构建、可安装 | 发布 | `make build` 成功；wheel 可安装 |
| P-2 | CI 能跑全量 `make all` | 发布 | Linux + Windows job 全绿或失败项有单 |
| P-3 | schema v52 迁移对（043–052）完整 | 后端 | `tests/unit/db/test_db_pool.py` 断言 52 |
| P-4 | 后端 i18n key 树一致 | 后端 | `uv run pytest tests/unit/i18n -q` 绿 |
| P-5 | 前端 `tsc -b` 通过 | 前端 | `cd dashboard && npx tsc -b` 退出 0 |
| P-6 | 发布负责人、回滚窗口、备份策略确认 | 运维 | 发布检查清单签字 |

> 本机已知限制：完整 pytest 在 2 核环境耗时过长，CI 是权威门禁；本地只跑定向测试（见 §6）。

---

## 2. 分支与发布策略

```text
feature/miniapp-ai-native
        │
        └── feature/interior-design-miniapp   ← 当前分支（含内装设计）
                    │
                    └── release/1.1.0          ← M0 从当前分支切出
                                │
                                ├── PR: release/1.1.0 → main（merge commit）
                                └── tag: v1.1.0（仅在 main tip）
```

| 规则 | 说明 |
|---|---|
| 冻结窗口 | M0 起冻结新功能；只接受 FR-1~FR-8 相关变更与回归修复 |
| PR 粒度 | 每个里程碑至少一个独立 PR；P0-2/P0-3 按“schema → 双写 → 切读”拆 PR |
| 合并方式 | `release/1.1.0` → `main` 使用 merge commit；不 squash |
| 版本号 | `pyproject.toml` → `1.1.0`；`CHANGELOG.md` 增加 `[1.1.0]` |
| 发布渠道 | PyPI wheel、GitHub Release、Docker、Desktop、FnOS 按现有 workflow |
| 回滚 | 代码回滚 + 数据开关回退；不要求数据库降级 |

---

## 3. 里程碑总览

| 里程碑 | 周期 | 主题 | 主要需求 | 出口 |
|---|---|---|---|---|
| **Gate 0** | W0–W1（并行） | identity 授权收口 | FR-6 | identity WP7 全绿；不通过不得开放 guest |
| **M0** | W1（3 天） | 基线冻结 | FR-6 前置 | 分支/CI/文档/发布清单就绪 |
| **M1** | W1–W2（1 周） | 可重复安装 | FR-1 | wheel-smoke 绿 |
| **M2** | W2–W4（2.5 周） | 回合上下文 | FR-2 | 恢复矩阵绿 |
| **M3** | W3–W7（4.5 周） | 单一历史真相 | FR-3 | 双写 + 切读 + 重建演练 |
| **M4** | W5–W7（2.5 周） | 发布生命周期 | FR-4 | 版本/回滚/smoke 绿 |
| **M5** | W1–W8（持续） | 内装设计 GA | FR-5 | 真实户型 + 导出 + 部署文档 |
| **M6** | W9–W10（2 周） | 发布候选 | FR-6/7/8 | RC 通过全部门槛 |

```text
W1   W2   W3   W4   W5   W6   W7   W8   W9   W10
M0 ███
M1    ██████
M2         ██████████
M3              ████████████████████
M4                        ██████████
M5    ████████████████████████████████████
M6                                          ██████████
```

> M5 是持续工作：W1–W2 补部署与文档，W3–W6 跟随内核/页面修复，W7–W8 做 GA 验收。

---

## 4. 详细 WBS

### M0 · 基线冻结（W1，3 天）

**目标**：把当前分支变成可评审、可回归、可发布的基线。

| # | 任务 | 交付物 | 代码/文件落点 |
|---|---|---|---|
| M0-0 | 推送当前分支 13 个未推送提交，确保远端可复现 | 远端分支 | git |
| M0-1 | 从当前分支切 `release/1.1.0` | 分支 | git |
| M0-2 | 冻结功能范围，登记例外 | 冻结清单 | 本文件 §2 |
| M0-3 | 跑一次 CI 全量基线 | CI 报告 | `.github/workflows/ci.yml` |
| M0-4 | 修复或隔离既有失败 | 失败清单 + issue | tests / dashboard |
| M0-5 | 校验 schema v52 与迁移对 | 检查记录 | `src/octop/infra/db/migrations/` |
| M0-6 | 建立发布检查清单与回滚手册 | 文档 | 本文件 §8 |
| M0-7 | 校准文档版本号/状态 | 文档 | `AGENTS.md`、README、docs |

**完成定义（DoD）**

- [ ] `release/1.1.0` 存在，基线 tag 打上（如 `v1.1.0-alpha.0`）；
- [ ] CI 全量结果有记录；失败项全部有 issue 或修复；
- [ ] 发布检查清单、回滚手册可执行；
- [ ] 团队确认冻结范围。

---

### M1 · 可重复安装（W1–W2，1 周）

**目标**：wheel 安装结果可重复，新部署一次启动成功。

| # | 任务 | 交付物 | 代码/文件落点 |
|---|---|---|---|
| M1-1 | 约束 `deepagents` | `pyproject.toml` 依赖 | `pyproject.toml` |
| M1-2 | 约束 harness/gateway/memory 上界 | 兼容矩阵 | `pyproject.toml` |
| M1-3 | 可选 `constraints.txt` | 文件 | 根目录 |
| M1-4 | 编写 wheel-smoke 脚本（跨平台） | 脚本 | `scripts/wheel_smoke.py` 或 `.sh`/`.ps1` |
| M1-5 | CI 增加 `wheel-smoke` job | workflow | `.github/workflows/ci.yml` |
| M1-6 | release workflow 依赖 smoke | workflow | `.github/workflows/release.yml` |
| M1-7 | 记录兼容矩阵 | 文档 | `docs/releases/v1.1.0/` 或 `docs/dependency-matrix.md` |

**实现要点**

```toml
# pyproject.toml（示意）
"deepagents>=0.7.16,<0.8",
"octop-harness[all]>=1.0.4,<1.1",
"octop-gateway>=1.0.3,<1.1",
"octop-memory>=1.0.2,<1.1",
```

> 上界以实际兼容测试为准；若上游 1.1 兼容，可放宽。关键是**不让未经验证的 0.8/1.1 自动进入**。

**wheel-smoke 步骤**

```bash
python -m build --wheel --outdir dist
python -m venv /tmp/octop-wheel-smoke
/tmp/octop-wheel-smoke/bin/pip install --upgrade pip
/tmp/octop-wheel-smoke/bin/pip install dist/octop-*.whl
/tmp/octop-wheel-smoke/bin/octop --version
/tmp/octop-wheel-smoke/bin/octop run --help
OCTOP_HOME=/tmp/octop-wheel-home /tmp/octop-wheel-smoke/bin/octop run --no-open &
# 轮询 GET /api/health，超时失败；结束后 kill
```

**测试**

- 干净 Linux venv（必须）；
- Windows venv（required 或 nightly，按 CI 成本）；
- 最低支持版本 + 锁定版本两套依赖（M1 后补）。

**DoD**

- [ ] `wheel-smoke` 在 PR 上运行且为 required；
- [ ] 干净环境安装/启动/health 全绿；
- [ ] `release.yml` 在 smoke 失败时阻止发布。

---

### M2 · 回合运行上下文（W2–W4，2 周）

**目标**：HITL 暂停/恢复的上下文与暂停前一致。

| # | 任务 | 交付物 | 代码/文件落点 |
|---|---|---|---|
| M2-1 | 定义 `TurnRuntimeContext` + 序列化 | 模块 | `src/octop/infra/agents/turn_context.py`（新建） |
| M2-2 | 回合入口构建 context | 调用点 | `src/octop/infra/agents/manager.py`（stream/chat 入口） |
| M2-3 | 持久化 context（D-1 建议 C） | schema + repo | `thread_turns`（migration 053）、`infra/db/repos/thread_turns.py`（新建） |
| M2-4 | HITL 暂停写入 context 引用 | 暂停路径 | `infra/gateway/hitl/coordinator.py`、`hitl_pending.payload` |
| M2-5 | `resume_hitl` 从快照恢复 | 恢复路径 | `manager.py:2053`、`_hitl_resume_context` |
| M2-6 | 统一 accessor + 中间件改造 | 模块 | `infra/agents/turn_context.py`、middleware |
| M2-7 | 恢复矩阵测试 | tests | `tests/unit/agents/test_turn_context.py`、`tests/integration/test_hitl_resume_context.py` |
| M2-8 | 指标/日志 | metrics | `infra/metrics.py` |

**context 字段（最小集）**

```text
turn_id, thread_id, agent_id, user_id, acting_user_id
identity(source/chat_type/owner_verified/sender_user_id/sender_id/account_key)
model_ref, reasoning_effort
mcp_servers, skills, knowledge_base_ids
conversation_mode, locale
tool_scope, workspace_backend_ref
prompt_hash, config_version, created_at
```

**恢复规则**

1. 快照存在 → 按快照恢复模型/MCP/技能/知识库/工具策略；
2. 恢复人不同 → 只切换 `user_id`/`acting_user_id`/`identity`/`locale`；
3. 快照缺失 → 回退 `_hitl_resume_context()`，记 `turn_context_fallback_total`；
4. 资源已删除 → 跳过并记 `turn_context_missing_resource_total`，在回合内提示；
5. `config_version` 不匹配 → 迁移或回退，不阻塞恢复。

**测试矩阵**

| 场景 | 组合 |
|---|---|
| 进程重启 | 暂停 → 重启 → 恢复 |
| 审批入口 | Dashboard / IM / CLI |
| 审批人 | 原用户 / 管理员 / 其他用户 |
| 配置 | 多 MCP × 多技能 × 知识库 × reasoning 开/关 |
| 异常 | 快照缺失 / 资源删除 / 版本不匹配 |

**DoD**

- [ ] 矩阵全绿；
- [ ] 旧暂停行可恢复；
- [ ] 新增 middleware 不修改 resume 代码即可拿到 context；
- [ ] 指标可观测。

---

### M3 · 单一历史真相（W3–W7，4 周）

**目标**：`thread_messages` 成为 append-only canonical；checkpoint 只做执行状态；投影可重建。

#### M3-a schema + 双写（W3，1 周）

| # | 任务 | 交付物 | 代码/文件落点 |
|---|---|---|---|
| M3-1 | 加列 + 查询索引（幂等键沿用 `(thread_id, message_id)`） | migration 053 | `migrations/053_*.sql/.pg.sql` |
| M3-2 | `thread_turns` 表 | migration 053 | 同上 |
| M3-3 | repo 支持新列 | repo | `infra/db/repos/thread_messages.py` |
| M3-4 | `turn_id` 生成与传播 | runtime | 回合入口 + `TurnRuntimeContext` |
| M3-5 | canonical writer（幂等） | 模块 | `infra/history/canonical.py`（新建） |
| M3-6 | 双写开关 | config | `history_canonical_write`（默认 false → true） |
| M3-7 | 双写测试 | tests | `tests/unit/history/test_canonical.py` |

#### M3-b 切读 + 懒回填（W4–W5，2 周）

| # | 任务 | 交付物 | 代码/文件落点 |
|---|---|---|---|
| M3-8 | canonical 读路径 | 模块 | `infra/history/reader.py`、`service.py` |
| M3-9 | 旧线程懒回填 | 回填器 | `infra/history/canonical.py` |
| M3-10 | 读开关 | config | `history_canonical_read` |
| M3-11 | 投影重建 | 命令/服务 | `infra/history/projection.py`、CLI |
| M3-12 | 一致性对比 | 指标 | `history_canonical_mismatch_total` |
| M3-13 | Dashboard/IM/CLI 读取验证 | tests | 各入口集成测试 |

#### M3-c 全量切换 + 回填（W6–W7，1.5 周）

| # | 任务 | 交付物 | 代码/文件落点 |
|---|---|---|---|
| M3-14 | 批量回填命令 | CLI | `cli/history_cmd.py`（新建）或现有命令扩展 |
| M3-15 | 幂等/重入测试 | tests | `tests/integration/test_history_backfill.py` |
| M3-16 | 性能验证 | benchmark | 写入/读取 P95 |
| M3-17 | 默认切读 | config | `history_canonical_read=true`（新线程先） |
| M3-18 | 回退演练 | runbook | 本文件 §7 |

**canonical 写入规则**

| source | 写入策略 |
|---|---|
| `user` | 每回合一次，`message_id = turn:{turn_id}:user` |
| `assistant_partial` | 每 `(turn_id, attempt)` upsert，`status=streaming/partial` |
| `assistant_final` | 每 `(turn_id, attempt)` 最终 upsert，`status=completed` |
| `error` | 每回合最多一条，`status=failed` |
| `tool` | 按 `tool_call_id` 幂等 |
| `hitl` | 按 `(turn_id, pause_id)` 幂等 |

**DoD**

- [ ] 重试/中断/HITL/多轮工具场景无重复、无空白；
- [ ] 投影删除后可从 canonical 重建且一致；
- [ ] 回填幂等、可重入；
- [ ] 读开关可回退；
- [ ] 旧线程不丢消息。

---

### M4 · 发布生命周期（W5–W7，2.5 周）

**目标**：公开发布 = 不可变版本 + 指针；发布前可校验；公开页可降级；可 diff/回滚。

| # | 任务 | 交付物 | 代码/文件落点 |
|---|---|---|---|
| M4-1 | 版本表 + 指针 | migration 053 | `migrations/053_*.sql/.pg.sql` |
| M4-2 | repo | 模块 | `infra/db/repos/light_app_publications.py`（扩展现有） |
| M4-3 | `publish()` 改造 | service | `infra/apps/service.py:7391` |
| M4-4 | `rollback` / `list` / `diff` | service | 同上 |
| M4-5 | 静态表引用校验 | validator | `infra/apps/publication.py`（新建） |
| M4-6 | 动态 smoke（可选） | validator | 同上 + Playwright |
| M4-7 | 公开页结构化错误 | router | `api/routers/public_apps.py:196` |
| M4-8 | API 路由 + Pydantic + OpenAPI | router | `api/routers/apps.py` |
| M4-9 | Dashboard 版本列表/diff/回滚/常驻 stale | 前端 | `dashboard/src/pages/apps/`、`components/` |
| M4-10 | 测试 | tests | `tests/unit/apps/`、`tests/integration/test_apps_api.py`、前端 |

**API 草案**

```text
GET  /api/apps/{app_id}/publications
GET  /api/apps/{app_id}/publications/{version}
POST /api/apps/{app_id}/publish                  { force?: bool }
POST /api/apps/{app_id}/publications/{version}/rollback
```

**发布校验顺序**

```text
1. HTML 安全扫描（现有）
2. 表引用静态校验（新增，阻断）
3. 快照表存在性校验（新增，阻断）
4. PII/可见性校验（现有）
5. headless smoke（新增，v1.1.0 告警）
6. 插入版本 + 切指针 + 审计
```

**DoD**

- [ ] 发布/回滚/diff API 可用；
- [ ] 缺表发布被阻断或明确警告；
- [ ] 公开页缺表返回结构化提示；
- [ ] Dashboard 可操作；
- [ ] 旧 `previous_html` 兼容。

---

### M5 · 内装设计 GA（W1–W8）

**目标**：从“能演示”到“可交付”。

| # | 任务 | 交付物 | 代码/文件落点 |
|---|---|---|---|
| M5-1 | 内核启动与部署文档 | 文档 | `docs/interior-design-miniapp-plan.md`、`docs/` 新部署页 |
| M5-2 | systemd / Docker 示例 | 示例 | `docker/` 或 `docs/` |
| M5-3 | 健康检查与端口说明 | 文档/代码 | `src/octop/infra/design/__main__.py` |
| M5-4 | 模板自动供给回归 | tests | `tests/unit/apps/test_service.py` |
| M5-5 | 三链路 e2e | tests | `tests/integration/test_interior_design_flow.py`、`test_interior_plan_page.py` |
| M5-6 | 两套 fixture 快照 | tests | `tests/unit/design/fixtures/`、`test_plan_fixtures.py` |
| M5-7 | DXF/DWG 导出验收 | tests/文档 | `infra/design/export.py` |
| M5-8 | 阈值校准清单 | 文档 | `docs/interior-design-thresholds.md` |
| M5-9 | 已知限制 | 文档 | 本文件 + 计划文档 |

**GA 验收流程（真实户型）**

```text
1. 新建实例 → 创建 interior-plan 应用（模板自动供给服务）
2. 专家对话：录入 11 墙 / 10 门窗 / 8 家具 / 7 房间
3. 校验 → 修复 → 复检（blocking 只剩 not_verifiable）
4. 算量 → rooms/bom 写回 → 页面复核
5. 导出 DXF；配置 ODA 后导出 DWG
6. Chromium 回归：页面 IR 契约 + row_meta
```

**DoD**

- [ ] 全新实例按文档可完成部署；
- [ ] 真实户型走查通过；
- [ ] 两套 fixture 稳定；
- [ ] 导出可用；
- [ ] 已知限制写入文档。

---

### M6 · 发布候选（W9–W10，2 周）

| # | 任务 | 交付物 | 代码/文件落点 |
|---|---|---|---|
| M6-1 | 全量回归 | CI 报告 | `.github/workflows/ci.yml` |
| M6-2 | 升级演练（1.0.2 → 1.1.0） | 记录 | 本文件 §7 |
| M6-3 | 备份/恢复演练 | 记录 | 本文件 §7 |
| M6-4 | 双库迁移演练 | 记录 | SQLite + PG |
| M6-5 | 性能验证 | 报告 | 本文件 §6 |
| M6-6 | CHANGELOG/README/docs | 文档 | 根目录 + docs |
| M6-7 | RC tag + 发布 | tag | git / CI |
| M6-8 | 发布后观测 | 看板 | 本文件 §9 |

**DoD**

- [ ] FRD §8.2 全部勾选；
- [ ] RC1/RC2 无 P0 缺陷；
- [ ] 发布检查清单签字；
- [ ] 回滚手册可执行。

---

## 5. 并行与依赖

### 5.1 依赖图

```text
M0 ──► M1 ──► M6
 │
 ├──► M2 ──► M3 ──► M6
 │      │
 │      └──► FR-7（turn_id 复用）
 │
 ├──► M4 ──► M6
 │
 └──► M5 ──► M6
```

| 依赖 | 说明 |
|---|---|
| M2 → M3 | `turn_id` 由 M2 的 context 生成，M3 复用；M3 可先定义 ID 生成器并行开发 |
| M2 → FR-7 | turn span 复用 `turn_id`/`attempt` |
| M3 → FR-8 | `delivery_id` 幂等与 turn 幂等键对齐 |
| M4 独立 | 只依赖 MiniApp 现有发布模型；由后端 A 在 M2 收尾后接手，避免与 M3 抢同一人 |
| M5 独立 | 主要依赖内装分支与内核，平台侧只需 M4 的公开页降级（可选） |

### 5.2 人力分配建议

| 角色 | M1 | M2 | M3 | M4 | M5 | M6 |
|---|---|---|---|---|---|---|
| 后端 A | 主 | 主 | 辅 | 主 | — | 回归 |
| 后端 B | 辅 | 辅 | 主 | 辅 | — | 回归 |
| 前端 | — | — | 读取验证 | 主 | 页面 polish | 构建 |
| QA | wheel smoke | 恢复矩阵 | 历史场景 | 发布/回滚 | 真实户型 | 全量 |
| 运维 | CI | — | 迁移演练 | — | 内核部署 | 发布 |

> 若只有 1 名后端：M2/M3/M4 串行，周期约 14 周；建议至少 2 名后端。

---

## 6. 测试策略

### 6.1 分层

| 层 | 范围 | 命令 |
|---|---|---|
| 单元 | context、canonical writer、publication validator、内装规则 | `uv run pytest tests/unit -x -q` |
| 集成 | HITL 恢复、历史重建、发布 API、内装三链路 | `uv run pytest tests/integration -x -q` |
| 前端 | 版本列表/回滚/stale、内装页面 | `cd dashboard && npm test`（按现有） |
| 类型 | 后端 + 前端 | `make typecheck`、`npx tsc -b` |
| 全量 | 发布门槛 | `make all`（CI） |
| wheel | 干净安装/启动 | `wheel-smoke` |
| e2e | 公开页 smoke、内装页面 | Playwright（CI 可选） |
| 人工 | IM 审批、跨天恢复、真实户型 | 发布前走查 |

### 6.2 定向测试清单

| 需求 | 测试文件（建议） |
|---|---|
| FR-2 | `tests/unit/agents/test_turn_context.py`、`tests/integration/test_hitl_resume_context.py` |
| FR-3 | `tests/unit/history/test_canonical.py`、`tests/integration/test_history_canonical.py`、`tests/integration/test_history_backfill.py` |
| FR-4 | `tests/unit/apps/test_publication_versions.py`、`tests/integration/test_apps_publication_api.py` |
| FR-5 | `tests/unit/design/`、`tests/integration/test_interior_design_flow.py`、`test_interior_plan_page.py` |
| FR-7 | `tests/unit/test_metrics.py`、`tests/integration/test_turn_trace.py` |
| FR-8 | `tests/unit/cron/test_delivery_idempotency.py` |

### 6.3 跨平台

- POSIX-only 用例使用 `pytest.mark.skipif(os.name != "posix", ...)`；
- 路径断言用 `tmp_path` / `Path`，不硬编码 `/`；
- wheel-smoke 的 Windows 版本使用 PowerShell 或 Python 脚本，不依赖 bash。

### 6.4 性能与容量

| 场景 | 方法 | 目标 |
|---|---|---|
| canonical 写入 | 1000 回合压测 | P95 额外开销 < 20% |
| 历史读取 | 1 万条线程分页 | 不劣于现有 |
| 发布静态校验 | 2MB HTML | < 2s |
| 发布 smoke | 典型应用 | < 30s |
| 内装校验 | 15m×12m、24 家具 | ≤ 500ms |

---

## 7. 迁移与回滚演练

### 7.1 升级演练（1.0.2 → 1.1.0）

```text
1. 用 1.0.2 创建数据目录：用户/Agent/线程/MiniApp/发布链接
2. 备份整个 OCTOP_HOME
3. 安装 1.1.0 wheel，启动
4. 验证：登录、历史、MiniApp、公开链接、内装模板
5. 检查 schema 版本 = 53
6. 记录耗时与异常
```

### 7.2 备份/恢复演练

```text
1. 1.1.0 正常运行，创建数据
2. 手动备份
3. 停服，删除数据目录，恢复备份
4. 启动，验证数据完整
5. 验证 canonical 历史可读
```

### 7.3 回滚演练

| 变更 | 回滚步骤 | 验证 |
|---|---|---|
| canonical 读 | 设 `history_canonical_read=false`，重启 | 历史仍可读 |
| canonical 写 | 设 `history_canonical_write=false`，重启 | 新回合只写旧投影 |
| 发布版本 | 指针切回旧版本 | 公开链接立即变化 |
| wheel 依赖 | 回退 `pyproject.toml`，重建 | wheel-smoke 绿 |

### 7.4 双库演练

- SQLite：`053_*.sql` + `migrate.py` 助手；
- PostgreSQL：`053_*.pg.sql`；
- 同一组集成测试跑两套；
- 断言 `tests/unit/db/test_db_pool.py` 版本为 53。

---

## 8. 发布检查清单

### 8.1 代码与构建

- [ ] `release/1.1.0` 分支最新，CI 全绿；
- [ ] `make all` 绿（Linux + Windows）；
- [ ] `make build` 成功（frontend + wheel）；
- [ ] `wheel-smoke` 绿；
- [ ] `npx tsc -b` 绿；
- [ ] schema 版本断言 53，迁移对齐全。

### 8.2 数据与迁移

- [ ] 1.0.2 → 1.1.0 升级演练通过；
- [ ] SQLite + PostgreSQL 迁移演练通过；
- [ ] 备份/恢复演练通过；
- [ ] 回滚开关验证通过。

### 8.3 文档与 i18n

- [ ] `CHANGELOG.md` 增加 `[1.1.0]`，分类完整；
- [ ] `README.md` / `README_CN.md` 状态与路线图更新；
- [ ] `docs/api.md`、`docs/cli.md` 更新；
- [ ] 新错误码进入后端 i18n + Dashboard `apiErrors`；
- [ ] 内装设计部署/阈值/限制文档更新。

### 8.4 发布

- [ ] 版本号 `1.1.0`；
- [ ] RC tag 验证；
- [ ] `main` 合并（merge commit）；
- [ ] `v1.1.0` tag 打在 `main` tip；
- [ ] PyPI/GitHub Release/Docker/Desktop/FnOS 渠道验证；
- [ ] 发布公告与已知问题清单。

---

## 9. 上线后观测（首两周）

| 指标 | 来源 | 阈值 | 动作 |
|---|---|---|---|
| `turn_context_fallback_total` | METRICS | 持续 > 0 | 排查旧暂停/快照写入 |
| `turn_context_missing_resource_total` | METRICS | 上升 | 检查资源删除/权限 |
| `history_canonical_mismatch_total` | METRICS | > 0 | 暂停全量切读，回退 projection |
| `history_canonical_write_errors_total` | METRICS | > 0 | 检查 DB/事务 |
| `publication_smoke_fail_total` | METRICS | 上升 | 检查发布校验/模板 |
| `publication_rollback_total` | METRICS | 异常上升 | 检查发布质量 |
| wheel 安装失败反馈 | Issues | > 0 | 立即补丁版本 |
| `/api/health` | 监控 | 非 200 | 回滚 |

**每日检查**：发布链接可用率、公开页 404 率、慢回合（first token > 30s）、事件 dead letter、DB 慢查询。

---

## 10. 后续版本路线

| 版本 | 主题 | 主要内容 |
|---|---|---|
| `v1.1.x` | 稳定 | 回归修复、安全补丁；不引入 schema 变更 |
| `v1.2.0` | 事件与数据面 | P1-2 事件幂等/retention/ordering/payload；P1-4 `WorkspaceFileRef`；AgentOS M1/M3；MiniApp 预算治理（S1/S2） |
| `v1.3.0` | 架构与运维 | P2-1 DB/worker 边界；P2-2 备份加密/retention；P2-3 SDK 版本契约；AgentOS M2/M4 |
| `v1.4+` | 生态 | 公开看板、Bundle v2、MCP Apps 门面（按外部需求） |

---

## 11. 风险登记与升级路径

| 风险 | 触发条件 | 升级路径 |
|---|---|---|
| M3 超期 | W5 结束仍未双写稳定 | 降级为“新线程 canonical + 旧线程只读”，全量切换顺延 `v1.1.1` |
| M2 上下文遗漏 | 恢复矩阵出现 P0 | 暂停发布，补 middleware 清单后再 RC |
| M4 smoke 不稳定 | CI 失败率 > 10% | 动态 smoke 降为告警，静态校验阻断 |
| M5 部署受阻 | 内核无法在目标环境启动 | 内装设计标记 Beta，主版本其余功能照常发布 |
| wheel 依赖冲突 | 用户环境无法安装 | 发布 `1.1.0.post1` 放宽约束，同时保留 wheel-smoke |
| 分支合并冲突 | M0 后仍有大改 | 冻结窗口内拒绝非 FR 变更；必要时 cherry-pick 到 release |

---

## 12. 关键文件索引

| 主题 | 文件 |
|---|---|
| 依赖/构建 | `pyproject.toml`、`Makefile`、`.github/workflows/ci.yml`、`release.yml` |
| HITL | `src/octop/infra/agents/manager.py`、`src/octop/infra/gateway/hitl/`、`src/octop/infra/db/repos/hitl.py` |
| 历史 | `src/octop/infra/history/`、`src/octop/infra/db/repos/thread_messages.py` |
| MiniApp 发布 | `src/octop/infra/apps/service.py`、`src/octop/api/routers/public_apps.py`、`dashboard/src/pages/apps/` |
| 内装设计 | `src/octop/infra/design/`、`src/octop/infra/apps/system_templates/interior-plan/`、`src/octop/infra/agents/experts/library/interior-design/` |
| 指标 | `src/octop/infra/metrics.py`、`src/octop/api/routers/admin.py` |
| 事件 | `src/octop/infra/events/`、`src/octop/infra/cron/delivery.py` |
| 迁移 | `src/octop/infra/db/migrations/`、`src/octop/infra/db/migrate.py` |
