# OctopOS 平台问题、根因与整改建议

> 状态：2026-12-03  
> 范围：OctopOS 平台底座（安装发布、回合运行时、历史、MiniApp、事件、可观测性、安全运维），不针对某一轮具体会话的内容或产出。  
> 结论：当前最需要补的不是新功能，而是四个“平台不变量”——**可重复安装、可恢复的回合上下文、单一历史真相、可验证的发布生命周期**。这四件事不解决，同类问题会继续以不同形式出现。

## 目录

- [0. 摘要](#0-摘要)
- [1. 方法与边界](#1-方法与边界)
- [2. P0-1：wheel 安装依赖不可重复](#2-p0-1wheel-安装依赖不可重复)
- [3. P0-2：回合运行上下文未持久化](#3-p0-2回合运行上下文未持久化)
- [4. P0-3：历史存在多套真相](#4-p0-3历史存在多套真相)
- [5. P1-1：MiniApp 发布生命周期太薄](#5-p1-1miniapp-发布生命周期太薄)
- [6. P1-2：事件平面已知缺口](#6-p1-2事件平面已知缺口)
- [7. P1-3：可观测性不足](#7-p1-3可观测性不足)
- [8. P1-4：工作区媒体路径靠字符串传递](#8-p1-4工作区媒体路径靠字符串传递)
- [9. P2-1：单进程--同步-sqlite-池是规模边界](#9-p2-1单进程--同步-sqlite-池是规模边界)
- [10. P2-2：密钥备份与保留期](#10-p2-2密钥备份与保留期)
- [11. P2-3：MiniApp 运行时契约没有版本](#11-p2-3miniapp-运行时契约没有版本)
- [12. 建议路线图](#12-建议路线图)
- [13. 不建议做的事](#13-不建议做的事)
- [14. 附录：关键代码索引](#14-附录关键代码索引)
- [15. 结论](#15-结论)

---

## 0. 摘要

| ID | 优先级 | 问题 | 影响 | 建议 | 工作量 |
|----|--------|------|------|------|--------|
| P0-1 | P0 | wheel 安装依赖不可重复 | 新部署可能直接起不来 | 直接锁定 `deepagents`，增加 wheel 安装/启动冒烟 | S |
| P0-2 | P0 | 回合运行上下文未持久化 | HITL resume 后模型、MCP、技能、知识库等配置丢失 | 引入 `TurnRuntimeContext`，暂停时快照、恢复时原样还原 | M |
| P0-3 | P0 | 历史存在多套真相 | 重试文本拼接、空消息、重复行、历史重写成本高 | `thread_messages` 做 append-only canonical，checkpoint 只做执行状态 | L |
| P1-1 | P1 | MiniApp 发布生命周期太薄 | 旧公开链接 404、无法回滚、发布前无法验证 | 不可变 publication versions + 发布前 smoke + 回滚 | M |
| P1-2 | P1 | 事件平面已知缺口 | 乱序、payload PII | ordering_key、payload 治理（重复执行/retention/replace 水位已补） | M |
| P1-3 | P1 | 可观测性不足 | 超时、卡顿、工具慢无法快速定位 | turn span + first-token/chunk-gap 指标 + trace | M |
| P1-4 | P1 | 工作区/媒体路径靠字符串传递 | 预览、下载、artifact 反复出现路径解析问题 | 统一 `WorkspaceFileRef`，禁止从文本反解路径 | M |
| P2-1 | P2 | 单进程 + 同步 SQLite 池 | 慢查询阻塞事件循环，难以横向扩展 | DB 调用线程化/异步化；明确单进程边界 | L |
| P2-2 | P2 | 密钥、备份、保留期 | 备份含明文密钥，控制表无限增长 | 备份加密/排除 secrets，统一 retention | S–M |
| P2-3 | P2 | MiniApp SDK 无版本契约 | 旧发布页面可能被平台升级悄悄破坏 | `sdk_version` + 兼容性测试 + 弃用策略 | M |

建议顺序：**P0-1 → P0-2 → P0-3 → P1-1 → P1-2/P1-3/P1-4 → P2**。  
如果只能先做一件事：先做 P0-1，因为它决定“新部署能不能启动”；其次是 P0-2/P0-3，它们决定“跑起来之后数据可不可信”。

---

## 1. 方法与边界

本文基于以下证据来源：

- 代码路径与实现；
- `docs/event-model.md` 已声明的缺口；
- 本机实际出现的安装与运行问题；
- 最近修复媒体路径、HITL resume、PII、空回复时暴露出的结构性薄弱点。

本文**不**把某一轮对话的具体内容、某个 MiniApp 的数据或某次模型输出当作问题本身；只把它们当作症状，追溯平台层根因。

---

## 2. P0-1：wheel 安装依赖不可重复

### 现象

从 wheel 全新安装后，OctopOS 可能在启动阶段失败。典型表现是 `octop-harness` 的传递依赖 `deepagents` 被解析到不兼容版本，移除或改动了内部符号，服务 import/启动直接报错。

### 根因

1. `pyproject.toml:24` 只声明 `octop-harness[all]>=1.0.4`，没有直接约束 `deepagents`。
2. 仓库里的 `uv.lock:858` 锁的是 `deepagents 0.7.16`，但 **pip/普通 wheel 安装不会读取 `uv.lock`**，会重新解析依赖，可能拿到 0.7.41 等版本。
3. 当前 CI 主要跑源码环境下的 lint/typecheck/test（`.github/workflows/ci.yml:32-42`），缺少“构建 wheel → 干净环境安装 → 启动”的冒烟门槛。
4. 依赖兼容性依赖上游包的内部实现（如 `_messages_reducer`），没有契约测试或版本上界。

### 影响

- 新用户第一次部署就失败，属于发布阻断级问题。
- 同一份源码在不同时间安装出不同行为，问题难以复现。
- Docker 镜像可能正常，但 wheel/PyPI 用户失败，发布渠道之间不一致。

### 解决方案建议

**短期（必须）**

1. 在 `pyproject.toml` 增加直接约束：
   - `deepagents==0.7.16`，或经验证兼容的 `>=0.7.16,<0.8`；
   - 对 `octop-harness` 增加兼容上界（例如 `~=1.0.4`），避免 1.x 内不兼容升级。
2. 增加 `constraints.txt` 或在打包配置中固化关键传递依赖。
3. CI 新增 wheel smoke job：
   ```bash
   python -m build --wheel
   python -m venv /tmp/octop-wheel-smoke
   /tmp/octop-wheel-smoke/bin/pip install dist/*.whl
   /tmp/octop-wheel-smoke/bin/octop --version
   /tmp/octop-wheel-smoke/bin/octop run --help
   # 可选：临时 OCTOP_HOME 启动一次并请求 /api/health
   ```
4. release 流程以 wheel 安装结果为准，不以源码测试通过为准。

**中期**

- 增加依赖兼容性测试：在 CI 中安装“最低支持版本”和“当前锁定版本”两套依赖。
- 生成并归档 SBOM，发布前对比依赖差异。
- 对 `octop-harness` / `octop-gateway` / `octop-memory` 建立版本兼容矩阵。

### 验收标准

- 干净虚拟环境中 `pip install octop-*.whl` 成功；
- `octop --version`、`octop run --help` 成功；
- 使用临时 `OCTOP_HOME` 启动后 `/api/health` 返回 200；
- CI 中该 job 为 required check；
- 发布后 24 小时内无“安装即失败”类反馈。

### 证据

- `pyproject.toml:24`
- `uv.lock:858`
- `.github/workflows/ci.yml:32-42`

---

## 3. P0-2：回合运行上下文未持久化

### 现象

HITL 暂停后恢复，回合可能使用错误的模型、丢失用户身份、丢失 MCP/技能/知识库配置，或让浏览器类工具拿不到正确的用户上下文。最近修复了“模型选择丢失”和“browser_use 缺少 user id”，但同类问题仍可能出现在其他中间件上。

### 根因

1. HITL resume 只传 `thread_id`（`src/octop/infra/agents/manager.py:2053`），恢复时创建的是“只带 thread_id 的新图调用”。
2. `_hitl_resume_context()`（`manager.py:1991`）主要恢复 channel identity，不包含模型、MCP servers、skills、knowledge bases、reasoning effort、locale、conversation mode、权限集合等。
3. 当前实现靠 `thread_registry`、`tool_scope`、`turn_model_scope` 等运行时缓存“补”上下文；这些缓存是可变状态，进程重启或多路径恢复时容易缺失。
4. 暂停记录 `hitl_pending` 的 payload 只保存审批动作与会话信息，没有保存“这一回合是用什么配置跑的”。

### 影响

- 审批后行为与审批前不一致，用户看到“怎么换了模型/怎么没有连接器了”。
- 安全上下文可能错位（例如本应使用 IM 身份，却按 dashboard 身份执行）。
- 每次新增中间件都要单独修一次 resume 路径，长期不可维护。

### 解决方案建议

**引入显式的 `TurnRuntimeContext`**

建议字段至少包括：

```text
turn_id
thread_id
agent_id
user_id
identity / owner_verified
model_ref / provider / reasoning_effort
mcp_servers
skills
knowledge_base_ids
conversation_mode
locale
tool_scope / policy
workspace_backend_ref
prompt_hash / config_version
```

落地方式：

1. 在回合开始时构建一次 `TurnRuntimeContext`，作为该回合的唯一运行时配置。
2. HITL 暂停时，把 context 快照写入 `hitl_pending.payload` 或新表 `turn_contexts`。
3. `resume_hitl()` 从快照恢复，而不是从 thread registry 猜。
4. 所有 middleware 只读 context，不再分别从 `configurable`、`tool_scope`、thread row 取不同来源。
5. 增加恢复测试矩阵：进程重启、dashboard 审批、IM 审批、跨用户审批、多 MCP、多技能、知识库、reasoning 开关。

### 验收标准

- 暂停后重启进程，再恢复，模型/MCP/技能/知识库/身份与暂停前一致；
- 审批人不是原用户时，权限与 locale 仍按审批人正确切换；
- 新增一个中间件时，不需要修改 resume 代码即可拿到上下文；
- HITL 相关回归测试覆盖上述组合。

### 证据

- `src/octop/infra/agents/manager.py:2053`（`resume_hitl` 只接收 `thread_id`）
- `src/octop/infra/agents/manager.py:1991`（`_hitl_resume_context` 仅恢复 channel identity）
- `src/octop/infra/gateway/hitl/coordinator.py:461`（resume 传 `user_id`，但其余上下文仍靠运行时补）

---

## 4. P0-3：历史存在多套真相

### 现象

- 模型重试或流式中断后，历史里出现重复文本、拼接文本或空白 assistant 消息；
- 同一线程在不同读取路径（checkpoint、projection、legacy）下看到不同内容；
- 修复历史需要写脚本重写消息行，无法通过正常迁移完成；
- 空回复、HITL 合成消息、工具调用的展示规则分散在多个投影逻辑里。

### 根因

1. 当前同时存在：
   - LangGraph checkpoint（执行状态）；
   - `thread_messages`（归档投影）；
   - `thread_history_projection`（投影状态）；
   - legacy 读取路径。
2. `TurnHistoryTracker` 把 token 直接累加（`src/octop/infra/history/projection.py:203`），没有“模型第几轮/第几次尝试”的边界。模型重试或流式重放时，文本会拼在一起。
3. 完成回合依赖 checkpoint 的最终 assistant 消息；失败回合依赖合成 stream 消息；两套路径对“空内容、空白、工具调用、HITL”处理不一致。
4. `thread_messages` 的写入依赖 projection 状态（`src/octop/infra/db/repos/thread_messages.py:241`），投影逻辑变更后旧数据不会自动按新规则重建。
5. 缺少稳定的 `turn_id` / `attempt` / `source` 字段，无法幂等写入，也无法区分“同一回合的第几次尝试”。

### 影响

- 用户看到重复、空白或顺序错乱的消息；
- 修复只能事后清洗数据，不能靠重放恢复；
- Dashboard、IM、CLI 可能读到不同历史；
- 历史迁移和备份恢复风险高。

### 解决方案建议

**把 `thread_messages` 升级为 append-only canonical 记录**

1. 每条记录增加：
   - `turn_id`：一次用户输入对应的回合；
   - `attempt`：同一回合第几次模型尝试；
   - `source`：`user` / `assistant_final` / `assistant_partial` / `tool` / `error` / `hitl`；
   - `status`：`streaming` / `completed` / `failed` / `paused`；
   - `message_id`：稳定幂等键。
2. 写入规则：
   - 用户消息只写一次；
   - 每次模型尝试可写 partial，但同一 `turn_id + attempt` 幂等；
   - 最终只保留一个 `assistant_final`（或一个 `error`）；
   - 空内容/纯空白不落 canonical 行。
3. checkpoint 只作为执行状态，不再作为历史真相；历史读取默认走 canonical。
4. projection 改为可重建的物化视图，带 `projection_version`；需要时从 canonical 重建，而不是原地修补。
5. 迁移：先双写并对比，再切换读路径；旧线程通过 backfill 生成 canonical，保留 legacy 只读回退。

### 验收标准

- 模拟模型重试、流式中断、HITL 暂停/恢复、工具调用多轮，最终历史只有一条用户消息和一条最终 assistant（或 error）；
- 不会出现重复文本或空白 assistant 行；
- 删除 projection 后可从 canonical 完整重建，Dashboard/IM/CLI 读取一致；
- 历史迁移可重复执行且幂等。

### 证据

- `src/octop/infra/history/projection.py:203`
- `src/octop/infra/db/repos/thread_messages.py:241`
- `src/octop/api/routers/chat/serialize.py:884`（投影规则）

---

## 5. P1-1：MiniApp 发布生命周期太薄

### 现象

公开链接在应用更新后仍展示旧版本；旧页面引用了新表但快照里没有该表，公开接口返回 404，页面显示“数据加载失败”；发布后无法回滚到上一个版本，也无法对比差异。

### 根因

1. `publish()`（`src/octop/infra/apps/service.py:7391`）只保存一份 HTML + tables snapshot，并且原地覆盖。
2. 没有不可变的 publication version 表；只有一个 `previous_html`（`service.py:3395`）用于单步撤销，无法形成发布历史。
3. 发布前只做 HTML 安全校验，没有校验“HTML 引用的表是否都在公开快照里”，也没有真实加载公开页的 smoke test。
4. `public_apps.py:196` 对快照中不存在的表直接返回 404；旧页面没有降级路径。
5. Dashboard 的 stale 提示主要在发布弹窗里，缺少常驻可见状态。

### 影响

- 已经发出去的公开链接可能长期不可用；
- 发布错误无法快速回滚；
- 用户以为“已更新”，外部访问者看到的却是旧页面；
- 排查需要人工比对 HTML 长度、快照表和线上表。

### 解决方案建议

**发布模型**

1. 新增 `light_app_publication_versions`：
   - `app_id`、`version`、`html`、`tables_json`、`digest`、`created_by`、`created_at`、`note`；
   - 当前版本用指针或 `current_version` 标记；
   - 发布 = 插入新版本 + 切换指针，不覆盖历史。
2. 支持：
   - 列出版本、查看 diff、回滚到指定版本；
   - 旧公开链接默认仍指向“当前版本”，回滚即切换指针；
   - 需要固定版本的场景可生成 version-specific token。

**发布前验证**

1. 静态校验：解析 HTML 中的 table key / `listRows` 调用，确认都在快照表集合中。
2. 动态 smoke：headless 加载公开页，捕获 JS error、HTTP 404、空白页、关键选择器缺失。
3. 校验失败时拒绝发布或要求显式 `force`，并把原因返回给 Agent/用户。
4. 发布后保留一次“公开页健康检查”记录。

**公开页降级**

- 对“表未发布/已隐藏”返回结构化错误码，SDK 转为可读提示；
- 页面至少显示“内容已更新，请联系应用所有者重新发布”，而不是裸 404。

**Dashboard**

- 应用详情页常驻 `stale` badge，并显示 `stale_reasons`；
- 发布弹窗提供“预览当前公开版本”和“回滚”。

### 验收标准

- 发布引用不存在表的 HTML 时，发布被拒绝或明确警告；
- 发布后 headless smoke 通过才算成功；
- 任意两个历史版本可 diff、可回滚；
- 回滚后旧链接立即展示回滚版本；
- 公开页对未发布表不再显示“数据加载失败：HTTP 404”。

### 证据

- `src/octop/infra/apps/service.py:7391`（`publish`）
- `src/octop/infra/apps/service.py:3395`（仅单份 `previous_html`）
- `src/octop/api/routers/public_apps.py:196`（快照缺表直接 404）

---

## 6. P1-2：事件平面已知缺口

### 现象

`docs/event-model.md` 已列出多个未闭环项：外部平面没有 `ordering_key`、payload 以原始 JSON 存储且 PII 治理未定义。`expert.turn` receipt、`team_events`/`light_app_events` 清理、`app.import replace` 水位和 `app_event` dashboard 消费者已于 2026-12-06 补齐。

### 根因

1. 投递引擎是 at-least-once，但部分 target 没有幂等实现；`expert.turn` 没有把 `delivery_id` 传到回合/用量层。
2. 保留期按平面各自实现；`team_events`/`light_app_events` 已由 worker cleanup 统一清理，`hitl_pending` 等控制表仍待收口。
3. 单进程 app target 已按 `app_id` 单飞（2026-12-07）；跨进程仍没有 `ordering_key`，多实例时同一 app 仍可能乱序。`app.import` 的 `replace` 已加 snapshot 水位（2026-12-06）。
4. payload 直接存 256 KiB 原文，没有分级、脱敏或 artifact 化。
5. `app_event` WS 帧只发不收，属于“有信号无消费者”的半成品。

### 影响

- 同一条外部事件可能触发两次 LLM 回合、两次审批或两次扣费；
- 数据库长期增长，备份变大；
- 导入顺序错乱导致数据覆盖；
- payload 中可能含 PII，进入日志、备份和投递记录。

### 解决方案建议

1. **幂等**：`expert.turn` 以 `delivery_id` 作为 turn idempotency key；`CronDeliveryService.deliver` 按 `cron_id + delivery_id` 去重；把结果写回 delivery 后再标记完成。
2. **Retention**：统一 `retention_days` 配置，定时清理 `external_events`、`external_deliveries`、`team_events`、`light_app_events`、`hitl_pending`（已过期/已解决）。
3. **Ordering**：为外部事件增加可选 `ordering_key`；`app.import replace` 已加 `snapshot_version` 水位（2026-12-06），旧版本不能覆盖新版本。
4. **Payload 治理**：
   - 大于阈值的内容转 artifact，事件只存引用；
   - 入站时做 PII 检测/脱敏策略；
   - 明确哪些字段允许进入日志和备份。
5. **app_event WS**：要么在 Dashboard 消费并更新收件箱，要么删除该帧，避免“实现了但没人用”。
6. **Dead-letter 可视化**：在事件管理页展示 dead 投递、最后错误、重试按钮。

### 验收标准

- 模拟 `expert.turn` 在 `finish(delivered)` 前崩溃，重试不会产生第二个回合；
- retention 任务可观测、可配置、幂等；
- 并发投递按 `ordering_key` 稳定排序；
- 大 payload 自动 artifact 化，事件表不再存原文；
- dead-letter 有管理入口和重试路径。

### 证据

- `docs/event-model.md:114`（`expert.turn` 无幂等标记）
- `docs/event-model.md:157-180`（P0/P1 缺口）
- `docs/event-model.md:194`（多进程边界）
- `src/octop/infra/events/worker.py:49`（`MAX_ATTEMPTS`）
- `src/octop/infra/events/worker.py:189`（单进程 worker）

---

## 7. P1-3：可观测性不足

### 现象

模型 120 秒无 chunk、工具执行慢、DB 慢、WebSocket 推送失败，排障主要靠翻日志和手动查库；没有 turn 级别的 first-token latency、最大 chunk gap、工具耗时、provider/model/attempt 维度。

### 根因

1. `METRICS` 是进程内计数器（`src/octop/infra/metrics.py:10`），只在 `/api/admin/metrics` 暴露聚合快照（`src/octop/api/routers/admin.py:80`）。
2. 没有统一的 turn span 模型；日志有 `thread_id`，但缺少 `turn_id`、`attempt`、`provider`、`model`、`first_token` 等关联字段。
3. Langfuse 是可选配置，默认关闭；关闭时没有替代的本地 trace 视图。
4. 已有 `trajectory_events`，但没有在产品层形成“这一回合发生了什么”的可视化。

### 影响

- 超时、卡顿、重复调用无法快速归因；
- 用户反馈“卡住了”时只能复现或猜；
- 无法量化 provider/model 的质量与稳定性。

### 解决方案建议

1. **Turn span**：每个回合记录：
   ```text
   turn_id, thread_id, agent_id, user_id
   provider, model, attempt
   started_at, first_token_ms, last_token_ms, max_chunk_gap_ms
   tool_calls, tool_total_ms, tool_max_ms
   input_tokens, output_tokens, reasoning_tokens
   error_class, retry_count, finish_reason
   ```
2. **指标导出**：增加 `/metrics`（Prometheus 格式）或 OTel exporter；至少暴露：
   - `turn_duration_ms`、`first_token_ms`、`max_chunk_gap_ms`；
   - `tool_duration_ms`（按 tool 名）；
   - `db_query_duration_ms`（按 repo/操作）；
   - `event_delivery_attempts`、`event_dead_total`。
3. **日志关联**：所有 turn 相关日志带 `turn_id`，错误日志带 `error_class`。
4. **Dashboard turn trace**：复用 `trajectory_events`，展示每轮模型调用、工具调用、耗时、重试。
5. **告警**：first-token > 30s、chunk gap > 60s、dead delivery 增长、DB 慢查询。

### 验收标准

- 任意一个慢回合可以在 Dashboard 或日志中定位到具体 provider/model/attempt/工具；
- `/metrics` 可被 Prometheus 抓取；
- 超时类问题不再需要人工查库才能归因。

### 证据

- `src/octop/infra/metrics.py:10`
- `src/octop/api/routers/admin.py:80`
- `src/octop/infra/history/trajectory/store.py`

---

## 8. P1-4：工作区/媒体路径靠字符串传递

### 现象

生成图片在 Web/App 无法预览或下载；同一路径在工具输出、历史消息、HTTP API、前端之间被多次解析；虚拟路径（`/tmp`、`/generated`）与宿主机绝对路径、`file://`、反引号、URL 混用。最近通过 `_strip_path_wrappers`、虚拟路径回退、artifact 归一化等修补解决，但根因仍在。

### 根因

1. 文件引用以纯字符串形式穿过“模型 → 工具结果 → 历史 → 前端 → 下载 API”，每一层都尝试猜测路径语义。
2. 缺少统一的 `WorkspaceFileRef` 类型；后端 `BackendWorkspace`、媒体解析、artifact、workspace 下载路由各自维护一套规则。
3. 工具输出既可能是文本路径，也可能是结构化的 `octop_ui` / attachment；前端只能从文本推断媒体。
4. 历史里已经写入了错误路径，只能靠清洗和兼容回退。

### 影响

- 预览/下载类问题反复出现；
- 远程后端、Docker 沙箱、虚拟路径组合下行为不一致；
- 修复需要同时改后端、前端、历史数据，成本高。

### 解决方案建议

1. 定义统一引用类型：
   ```text
   WorkspaceFileRef {
     backend_id
     rel_path
     kind: image | video | audio | file | artifact
     mime
     size
     sha256
     url?          # 服务端生成，不由模型拼
   }
   ```
2. 工具返回文件时只返回 `WorkspaceFileRef`，不再返回可被模型改写的路径字符串。
3. 历史持久化 `WorkspaceFileRef`；前端只消费结构化 attachment，不从 Markdown/文本反解路径。
4. HTTP 层统一解析 `WorkspaceFileRef` → 预览/下载 URL；`BackendWorkspace` 是唯一路径规则入口。
5. 迁移旧消息：能解析的转 ref，不能解析的标记 `legacy_unresolved`，前端不展示破图。
6. 增加跨后端测试矩阵：本地、远程对象存储、Docker 沙箱、虚拟路径、带空格/反引号/`file://` 的输入。

### 验收标准

- 工具生成图片后，Web 和 App 均可预览/下载；
- 远程后端和 Docker 沙箱下同样通过；
- 前端不再从文本推断媒体路径；
- 旧历史中的无效引用不会显示为破图。

### 证据

- `src/octop/infra/gateway/media/backend_files.py:146`
- `src/octop/infra/gateway/media/backend_files.py:455`
- `src/octop/infra/agents/threads/artifact.py:78`
- `src/octop/api/routers/workspace.py:537`
- `dashboard/src/utils/toolMediaBlocks.ts:726`

---

## 9. P2-1：单进程 + 同步 SQLite 池是规模边界

### 现象

所有后台 worker（事件、cron、历史回填、bridge）运行在同一进程；`SqlitePool` 是单连接 + `RLock` + 同步 `execute`；大量 async 路由直接调用同步 repo。TLS 双端口模式还会强制 `workers=1`。

### 根因

1. 单进程是当前产品的明确取舍：无外部队列、无 Redis、部署简单。
2. SQLite 池为了简单使用一个共享连接，所有查询串行化；同步调用在 async 函数中会阻塞事件循环。
3. 限流、coalesce、`WebSocketHub`、HITL 内存记录都是进程内状态，多 worker 会不一致。
4. `docs/event-model.md:194` 已明确“未迁移到 DB/外部分发前，声明单进程边界”。

### 影响

- 一个慢查询/慢备份可能让所有流式响应卡顿；
- 无法通过增加 worker 扩容；
- 重启会丢失内存中的 turn/HITL/WS 状态。

### 解决方案建议

**短期**

1. 对可能慢的 DB 操作使用 `asyncio.to_thread`，至少覆盖备份、历史查询、大批量导入。
2. 为 SQLite 设置 `busy_timeout`，避免瞬时锁竞争直接报错。
3. 在文档和启动日志中明确“单进程模式”的能力边界。

**中期**

1. 将 turn 执行、事件 worker、cron worker 从 API 进程拆出，API 只负责接入与查询。
2. 把限流、幂等、WS 路由状态外置到 DB 或共享存储。
3. 评估异步 DB 驱动；若继续 SQLite，使用连接池 + 线程池，避免单连接锁。

### 验收标准

- 并发 20 个流式回合时，单个慢查询不会导致所有流卡顿；
- 多 worker 启动时能明确拒绝或正确工作，不出现“看似支持、实际状态分裂”；
- 备份/恢复期间服务仍可响应健康检查。

---

## 10. P2-2：密钥、备份与保留期

### 现象

`secrets` 表以明文 bytes 存储密钥（`src/octop/infra/db/repos/secrets.py:43`）；系统备份 tar.gz 默认包含数据库和 config，可能把 JWT secret、connector token、公开链接 token 一起打包；`hitl_pending` 只标记过期不删除（`team_events` 已由 worker cleanup 清理）。

### 根因

1. 本地优先的信任模型：数据目录权限 600，默认认为主机可信。
2. 备份追求“完整可恢复”，没有区分“必须恢复”和“敏感但可重新授权”的数据。
3. 控制表没有统一 retention 策略。

### 影响

- 备份文件泄漏等于密钥泄漏；
- 数据库和备份无限增长；
- 合规场景难以说明敏感数据的生命周期。

### 解决方案建议

1. 备份加密：使用用户口令或系统密钥加密 tar.gz；至少在导出/下载时提示包含密钥。
2. 提供“排除 secrets”的备份模式；恢复后要求重新授权 connector。
3. 统一 retention 任务：`hitl_pending`、`team_events`、`external_events`、`external_deliveries`、`light_app_events`。
4. 首次启动强制修改默认管理员密码；禁止生产环境使用示例密码。
5. 审计密钥读取：谁在何时读取了哪个 secret。

### 验收标准

- 备份文件默认加密，或明确标注“含密钥”；
- 可选不备份 secrets，恢复后 connector 状态可见；
- retention 任务有指标、有日志、可手动触发；
- 默认密码无法直接用于生产登录。

---

## 11. P2-3：MiniApp 运行时契约没有版本

### 现象

已发布的 MiniApp HTML 可能长期存在，但 `window.octopApp` SDK、CSP、capability 语义由平台注入。平台升级后，旧页面可能因为 SDK 方法变更、CSP 收紧或能力重命名而失效。

### 根因

1. 发布快照只存 HTML 和表结构，没有记录 `sdk_version` / `platform_version`。
2. SDK 没有版本协商，也没有“旧版本兼容层”。
3. 缺少“用历史发布版本跑当前平台”的回归测试。

### 影响

- 平台升级变成“旧应用随机坏掉”；
- 用户无法判断是应用问题还是平台问题；
- 回滚只能回 HTML，不能回 SDK 行为。

### 解决方案建议

1. publication snapshot 增加 `sdk_version`、`capability_schema_version`。
2. SDK 保持向后兼容；破坏性变更通过新版本方法 + 弃用周期。
3. CI 保留 2–3 个历史发布样例，每次平台升级跑公开页 smoke。
4. Dashboard 显示“该应用使用的 SDK 版本”，过期时提示重新发布/升级。

### 验收标准

- 旧版本 SDK 的样例应用在新平台仍能加载；
- 破坏性变更前有弃用告警和迁移指引；
- 发布记录可追溯 SDK 版本。

---

## 12. 建议路线图

### Phase 0：发布可信（1–2 周）

- P0-1 依赖锁定 + wheel smoke CI；
- 发布流程以 wheel 启动验证为门槛。

### Phase 1：运行时与历史可信（3–6 周）

- P0-2 `TurnRuntimeContext`；
- P0-3 canonical history + `turn_id/attempt`；
- 两者都先双写/对比，再切换读路径。

### Phase 2：MiniApp 与事件生命周期（4–8 周）

- P1-1 publication versions + publish smoke + rollback；
- P1-2 事件幂等、retention、ordering、payload 治理；
- P1-3 turn span + 指标导出；
- P1-4 `WorkspaceFileRef`。

### Phase 3：架构与运维（持续）

- P2-1 DB/worker 拆分；
- P2-2 备份加密与 retention；
- P2-3 SDK 版本契约。

---

## 13. 不建议做的事

1. **不要为了“统一”引入全平台 EventBus。** 现有五类事件平面的取舍是对的，问题在 target 幂等和治理，不在缺少总线。
2. **不要在未外置状态前承诺多 worker。** 限流、WS、HITL 都是进程内状态，多 worker 会制造更隐蔽的 bug。
3. **不要用“自动重新发布”掩盖发布问题。** 公开页面是对外承诺，必须由 owner 明确触发，并经过 smoke。
4. **不要继续在投影层打补丁。** 历史问题的根因是缺少 canonical 记录；继续加 `if` 只会增加不可预测性。
5. **不要从文本反解文件路径。** 这是媒体问题反复出现的根源，应该用结构化引用替代。

---

## 14. 附录：关键代码索引

| 主题 | 入口 |
|------|------|
| 依赖与打包 | `pyproject.toml`、`uv.lock`、`.github/workflows/ci.yml` |
| HITL resume | `src/octop/infra/agents/manager.py:1991`、`:2053` |
| 历史投影 | `src/octop/infra/history/projection.py:203`、`src/octop/infra/db/repos/thread_messages.py:241` |
| MiniApp 发布 | `src/octop/infra/apps/service.py:7391`、`src/octop/api/routers/public_apps.py:196` |
| 事件平面 | `docs/event-model.md:114`、`:157`、`src/octop/infra/events/worker.py` |
| 指标 | `src/octop/infra/metrics.py:10`、`src/octop/api/routers/admin.py:80` |
| 媒体路径 | `src/octop/infra/gateway/media/backend_files.py:146`、`src/octop/infra/agents/threads/artifact.py:78`、`src/octop/api/routers/workspace.py:537` |
| 数据库池 | `src/octop/infra/db/pool.py:33` |
| 密钥 | `src/octop/infra/db/repos/secrets.py:43` |
| 备份 | `src/octop/infra/backup/system_archive.py` |

---

## 15. 结论

OctopOS 的功能面已经比较完整，当前主要风险不在“缺功能”，而在**平台不变量没有被工程化**：

- 安装结果不唯一；
- 回合上下文不可恢复；
- 历史没有单一真相；
- 发布没有版本与验证；
- 事件与观测缺少闭环。

把这五件事做成平台契约，比继续增加 Agent 能力更能减少线上问题。建议先做 P0-1/P0-2/P0-3，再做 MiniApp 发布生命周期和事件治理；每项都以“可重复的验收场景”作为完成标准，而不是以代码合入为标准。
