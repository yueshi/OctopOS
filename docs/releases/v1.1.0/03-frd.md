# OctopOS v1.1.0 FRD：可信交付版

> 状态：Draft for review
> 日期：2026-12-03
> 版本基线：`1.0.2`（2026-10-18）→ `1.1.0`
> 主题：**Trusted Delivery / 可信交付**——把已经建成的 AI-native 能力，锚定在可重复安装、可恢复回合、单一历史真相、可验证发布四条平台不变量上。
> 相关文档：[系统架构](./01-architecture.md)、[功能清单](./02-feature-inventory.md)、[开发落地计划](./04-implementation-plan.md)、[平台问题与整改建议](../../platform-issues-and-remediation.md)

---

## 0. 文档信息

| 项 | 内容 |
|---|---|
| 文档类型 | 功能需求文档（FRD），用于版本范围评审与验收 |
| 读者 | 产品、后端、前端、QA、运维、发布负责人 |
| 需求来源 | `[Unreleased]` 已积累功能、`feature/interior-design-miniapp` 分支、`docs/platform-issues-and-remediation.md`（2026-12-03） |
| 版本策略 | 语义化版本；`1.1.0` 为 minor release，允许新增功能与内部 schema 变更，不承诺跨 minor 的数据库回滚 |
| 决策状态 | 本文中的 **D-1 ~ D-6** 为建议决策，需在版本评审会上确认 |

### 0.1 三个前置假设

| # | 假设 | 如果不成立 |
|---|---|---|
| A-1 | `v1.1.0` 是 `1.0.2` 之后的**下一个对外版本**，承载当前 `[Unreleased]` 与分支栈的全部用户可见增量 | 若改为 `1.0.3` 补丁版，FR-5/FR-6 需移出，只保留 FR-1~FR-4 |
| A-2 | 本版本必须同时满足“功能可交付”和“平台可信”，不能只发功能、不修不变量 | 若只发功能，P0-1/P0-2/P0-3 顺延到 `1.1.1`，但需明确“新部署可能装不起来”的发布风险 |
| A-3 | P1-2 事件平面全量治理、P1-4 `WorkspaceFileRef`、P2 架构项**不进入** `v1.1.0` | 若纳入，版本周期从约 10 周扩展到 14–16 周，且需要额外的数据迁移窗口 |

---

## 1. 背景与问题

### 1.1 当前版本事实（2026-12-03）

| 维度 | 事实 |
|---|---|
| 已发布版本 | `1.0.2`（2026-10-18），其后没有新的对外版本 |
| 未发布增量 | `CHANGELOG.md` 的 `[Unreleased]` 已积累 MiniApp AI-native、身份 v3、桌面 Shell、内装设计等大量功能 |
| 分支状态 | `feature/interior-design-miniapp` 相对 `main` 约 128 个提交、951 个文件、约 21.6 万行新增（`git diff --stat main...HEAD`） |
| schema | v52（`049`–`052` 为未发布迁移；`tests/unit/db/test_db_pool.py` 断言 `v == 52`） |
| 安装渠道 | wheel / Docker / Desktop / FnOS；wheel 安装不读取 `uv.lock` |
| 测试基线 | 全量 `make all` 在本机受资源限制无法在合理时间跑完；CI 是唯一可信全量门禁 |

### 1.2 为什么是现在

功能面已经领先于平台不变量。继续加功能，会把四类问题按同样比例放大：

1. **新部署可能起不来**：wheel 安装重新解析传递依赖，`deepagents` 等上游内部符号变化会直接打断启动。
2. **暂停/恢复不可信**：HITL resume 已补频道身份、模型标签与用户 scope，但 MCP、技能、知识库、reasoning、locale 仍未持久化，恢复依赖运行时缓存。
3. **历史不可信**：重试、流式中断、空回复会在 `thread_messages` 里留下重复/拼接/空白行，且无法从 canonical 重建。
4. **公开链接不可信**：发布只有一份快照、单步回滚、发布前不校验页面引用的表，旧链接可能长期 404。

这四件事不解决，内装设计、AI 任务、外部写服务等新能力越完整，线上问题越难归因。

### 1.3 问题定义：四条平台不变量

| 不变量 | 当前缺口 | 影响 | 需求 |
|---|---|---|---|
| **I-1 可重复安装** | `pyproject.toml` 未直接约束 `deepagents`；CI 无 wheel 干净安装冒烟 | 同一份源码在不同时间安装出不同行为，新用户首次部署失败 | FR-1 |
| **I-2 可恢复回合** | HITL resume 已补 channel identity、模型标签与用户 scope；MCP/技能/知识库/reasoning/locale 仍靠运行时缓存补 | 审批后配置与暂停前不一致，进程重启/跨路径恢复易缺失 | FR-2 |
| **I-3 单一历史真相** | `thread_messages` 无 `turn_id`/`attempt`/`source`/`status`；完成回合依赖 checkpoint，失败回合依赖合成 stream 行 | 重复文本、空白 assistant、不同读取路径不一致 | FR-3 |
| **I-4 可验证发布** | 发布原地覆盖 HTML + tables 快照；只有 `previous_html` 单步撤销；公开页缺表直接 404 | 旧链接 404、无法回滚/对比、发布错误无法拦截 | FR-4 |

---

## 2. 版本目标与非目标

### 2.1 版本目标

| # | 目标 | 可验证结果 |
|---|---|---|
| G-1 | 新部署一次装成、一次启动成功 | 干净环境 `pip install` wheel 后，`octop --version`、`octop run --help`、`/api/health` 全部通过 |
| G-2 | 暂停的回合可以原样恢复 | 进程重启、Dashboard/IM 审批、跨用户审批后，模型/MCP/技能/知识库/身份与暂停前一致 |
| G-3 | 会话历史只有一个可重建的真相 | 重试/中断/HITL/多轮工具场景下无重复、无空白；删除投影可从 canonical 完整重建 |
| G-4 | 公开链接可验证、可回滚、可解释 | 发布前静态校验 + smoke；任意两个版本可 diff/回滚；缺表返回结构化提示而非裸 404 |
| G-5 | 内装设计从“能演示”变成“可交付” | 两套真实户型 fixture 通过；专家-页面-内核三链路 e2e 通过；DXF/DWG 导出可用 |
| G-6 | 已积累功能以可回归的基线发布 | Linux + Windows CI 全绿；前端构建通过；升级/备份/恢复演练通过 |

### 2.2 成功指标

| 指标 | 目标值 | 采集方式 |
|---|---|---|
| wheel 干净安装成功率 | 100%（Linux + Windows） | CI `wheel-smoke` job |
| HITL 恢复场景矩阵通过率 | 100% | 集成测试 + 真机走查 |
| 历史重复/空白缺陷 | 0（验收场景） | e2e 断言 + 投影重建对比 |
| 投影重建一致率 | 100% | `canonical == rebuild(projection)` 对比 |
| 公开页发布 smoke 通过率 | 100%（owner 触发发布） | 发布记录 + CI 样例 |
| 回滚生效时间 | < 5 秒（指针切换） | 集成测试 |
| 内装设计 blocking 诊断收敛 | 修复后仅剩 `not_verifiable` | fixture + 真实户型走查 |
| 全量测试 | `make all` 绿（Linux + Windows） | CI required checks |

### 2.3 非目标（本版本明确不做）

| 非目标 | 原因 | 后续 |
|---|---|---|
| 事件平面全量治理（retention/ordering/payload 分级/PG 多进程） | 与四条不变量正交；需要单独的数据治理窗口 | `v1.2.0`（P1-2） |
| `WorkspaceFileRef` 全链路改造 | 改动面横跨工具/历史/前端/下载 API，风险高 | `v1.2.0`（P1-4） |
| SQLite 池线程化 / worker 拆分 / 多 worker | 与 ADR 001 单进程模型冲突，需单独架构决策 | `v1.3.0` 评估（P2-1） |
| 备份加密与统一 retention | 运维增强，不阻塞功能交付 | `v1.2.0`（P2-2） |
| AgentOS M1–M4（能力合约/边界三态/执行信封/预算硬闸门） | 治理内核是独立版本主题 | `v1.2.0` 起 |
| 公开看板、Bundle v2、MCP Apps 门面 | MiniApp 自身路线图 S8，需外部需求验证 | 待定 |
| 多租户 SaaS、多节点集群、通用 EventBus | 与产品定位和 ADR 冲突 | 不做 |

---

## 3. 用户与场景

### 3.1 角色

| 角色 | 关注点 | 本版本收益 |
|---|---|---|
| 部署者 / 运维 | 一次装成、可升级、可回滚 | FR-1、FR-6 |
| 团队管理员 | 审批可追溯、历史可信、公开面可控 | FR-2、FR-3、FR-4 |
| 业务用户 | 对话不丢上下文、分享链接不突然失效 | FR-2、FR-4 |
| 外部访客 | 打开公开链接能看到内容或明确提示 | FR-4 |
| 装修设计师 / 业主 | 对话出方案、页面复核、图纸导出 | FR-5 |
| Agent / 插件开发者 | 上下文契约稳定、历史可重放 | FR-2、FR-3 |

### 3.2 关键用户故事

| ID | 故事 | 验收要点 |
|---|---|---|
| US-1 | 作为部署者，我在全新机器上 `pip install octop` 后能直接启动 | FR-1 |
| US-2 | 作为审批人，我在第二天打开昨天的暂停回合，模型和工具配置与暂停前一致 | FR-2 |
| US-3 | 作为用户，模型重试后我只看到一条最终回复，没有重复段落 | FR-3 |
| US-4 | 作为应用 owner，我发布后发现页面引用了未发布的表，发布被拒绝并告诉我原因 | FR-4 |
| US-5 | 作为外部访客，我打开旧链接时看到“内容已更新，请联系所有者重新发布”，而不是裸 404 | FR-4 |
| US-6 | 作为设计师，我用一句话开始，专家完成录入、校验、修复、算量，并导出 DXF | FR-5 |
| US-7 | 作为管理员，我回滚公开链接到上一版，旧链接立即展示回滚版本 | FR-4 |
| US-8 | 作为开发者，我能用 `turn_id` 在日志和轨迹里定位一次慢回合 | FR-7 |

---

## 4. 版本范围

### 4.1 需求清单

| ID | 需求 | 优先级 | 来源 | 估算 |
|---|---|---|---|---|
| FR-1 | 可重复安装与启动 | P0（发布阻断） | P0-1 | S |
| FR-2 | 回合运行上下文 `TurnRuntimeContext` | P0（发布阻断） | P0-2 | M |
| FR-3 | 单一历史真相（canonical messages） | P0（发布阻断） | P0-3 | L |
| FR-4 | MiniApp 发布生命周期 | P0（公开面阻断） | P1-1 | M |
| FR-5 | 内装设计 GA | P0（版本主题） | 当前分支 | M |
| FR-6 | 已积累功能发布基线 | P0（发布门槛） | `[Unreleased]` | M |
| FR-7 | Turn 级可观测性最小闭环 | P1（容量允许） | P1-3a | S–M |
| FR-8 | `expert.turn` 投递幂等 | P1（容量允许） | P1-2a | S |

> **P0 定义**：不满足则不允许发布 `v1.1.0`。**P1**：不满足不阻断发布，但必须在 CHANGELOG 的“已知问题”中列明。

### 4.2 与后续版本的分界

```text
v1.1.0  本版本：功能栈 + I-1/I-2/I-3/I-4 + 内装设计 GA + 最小 turn 观测
v1.1.x  只修回归与安全问题，不引入 schema 变更
v1.2.0  事件平面治理（P1-2）、WorkspaceFileRef（P1-4）、AgentOS M1/M3、MiniApp 预算治理（S1/S2）
v1.3.0  P2 架构项（DB/worker 边界、备份加密、SDK 版本契约）与 AgentOS M2/M4
```

---

## 5. 功能需求

### FR-1 可重复安装与启动

#### 5.1.1 需求陈述

从 wheel 全新安装的 OctopOS，必须在干净环境中稳定启动；安装结果不能因上游 `deepagents` 等传递依赖的漂移而变化。

#### 5.1.2 规则

| # | 规则 | 说明 |
|---|---|---|
| R1-1 | 直接约束关键传递依赖 | `pyproject.toml` 增加 `deepagents>=0.7.16,<0.8`；对 `octop-harness`、`octop-gateway`、`octop-memory`、`octop-browser` 增加兼容上界（建议 `~=1.0.x`，以实际兼容矩阵为准） |
| R1-2 | 源码环境与 wheel 环境使用同一组约束 | `uv.lock` 固定 0.7.16；wheel 安装读取 `pyproject.toml` 的约束，不依赖 `uv.lock` |
| R1-3 | CI 增加 wheel 冒烟 | 独立 job：`python -m build --wheel` → 干净 venv → `pip install dist/*.whl` → `octop --version` → `octop run --help` → 临时 `OCTOP_HOME` 启动 → `GET /api/health` |
| R1-4 | 发布以 wheel 冒烟为准 | `release.yml` 在发布前依赖 wheel-smoke；失败则阻止 PyPI/GitHub Release |
| R1-5 | Windows 覆盖 | wheel-smoke 至少在 Linux 必跑；Windows 作为 required 或 nightly，视 CI 成本决定 |

#### 5.1.3 接口与配置

- 无新增用户 API。
- 新增 CI job 名称：`wheel-smoke`。
- 可选：`constraints.txt` 固化 `deepagents`、`langchain-core`、`langgraph` 等关键传递依赖。

#### 5.1.4 错误处理

| 场景 | 行为 |
|---|---|
| wheel 构建失败 | CI 红，阻止发布 |
| 干净安装失败 | 输出 `pip install` 完整日志与依赖树，阻止发布 |
| 启动失败 | 输出 `octop run` 日志与 `OCTOP_HOME` 路径，阻止发布 |
| 健康检查失败 | 输出 `/api/health` 响应与进程日志，阻止发布 |

#### 5.1.5 验收标准

- [ ] 干净 Linux venv 中 `pip install octop-*.whl` 成功；
- [ ] `octop --version`、`octop run --help` 成功；
- [ ] 临时 `OCTOP_HOME` 启动后 `/api/health` 返回 200；
- [ ] CI `wheel-smoke` 为 required check；
- [ ] 在 `pyproject.toml` 中能直接看到 `deepagents` 约束。

---

### FR-2 回合运行上下文 `TurnRuntimeContext`

#### 5.2.1 需求陈述

一次用户输入对应的回合，必须有一份显式、可持久化、可恢复的运行时上下文；HITL 暂停后恢复时，模型、MCP、技能、知识库、身份、locale、工具策略必须与暂停前一致。

#### 5.2.2 上下文模型

新增 `TurnRuntimeContext`（建议放在 `src/octop/infra/agents/turn_context.py`）：

```text
turn_id            # 稳定回合 ID
 thread_id
 agent_id
 user_id            # 回合发起人
 acting_user_id     # 当前恢复/审批人（可与 user_id 不同）
 identity           # source / chat_type / owner_verified / sender_user_id / sender_id / account_key
 model_ref          # provider/model
 reasoning_effort
 mcp_servers        # 归一化后的 server 列表
 skills             # skill_package_ids
 knowledge_base_ids
 conversation_mode
 locale
 tool_scope         # policy / permissions / app scope
 workspace_backend_ref
 prompt_hash
 config_version     # 上下文结构版本
 created_at
```

#### 5.2.3 生命周期规则

| # | 规则 |
|---|---|
| R2-0 | `turn_id` 在请求入口生成（ULID），贯穿日志/历史/轨迹/用量；Dashboard/IM/CLI/cron/事件共用同一生成器 |
| R2-1 | 回合开始时构建一次 `TurnRuntimeContext`，作为该回合唯一运行时配置来源 |
| R2-2 | HITL 暂停时把 context 快照写入 `hitl_pending.payload_json["turn_context"]`，或写入新表 `turn_contexts`（二选一，见 D-1） |
| R2-3 | `resume_hitl()` 优先从快照恢复；快照缺失时回退到当前 `_hitl_resume_context()` 行为，并记 warning/指标 |
| R2-4 | 恢复人不是发起人时，`user_id`/`locale`/`identity` 按恢复人切换，`model_ref`/`mcp_servers`/`skills`/`knowledge_base_ids` 保持快照值 |
| R2-5 | 所有 middleware 通过统一 accessor 读取 context，不再分别从 `configurable`、`tool_scope`、thread row 取值 |
| R2-6 | context 结构变更必须提升 `config_version`，旧快照按版本迁移或回退 |

#### 5.2.4 与现有实现的关系

| 现有机制 | 处理 |
|---|---|
| `_hitl_resume_context()`（`manager.py:1991`） | 保留为 fallback；新路径优先读快照 |
| `turn_model_scope()` | 保留，作为当前回合模型标签的运行时载体；`e86f93d` 已让它跨 resume 保留模型标签 |
| `tool_scope()` | 保留，参数由 context 统一填充；`e86f93d` 已补 acting user |
| `thread_registry` | 不再作为恢复上下文的唯一来源 |
| `hitl_pending.payload_json` | 当前存 pending_id、agent/user、channel_type、action_requests、review_configs、resume id、ask answers；新增 `turn_context` 键，保留原有审批字段以兼容旧行 |

#### 5.2.5 错误处理

| 场景 | 行为 |
|---|---|
| 快照缺失（旧暂停） | 回退到现有逻辑，记录 `turn_context_fallback_total` |
| 快照版本不兼容 | 尝试迁移；失败则回退并告警，不阻塞恢复 |
| 快照中的 MCP/技能已被删除 | 恢复时跳过并记录 `turn_context_missing_resource_total`，在回合内提示 |
| 恢复人无权限 | 按现有审批权限拒绝，不创建上下文 |

#### 5.2.6 验收标准

- [ ] 暂停后重启进程，再恢复，模型/MCP/技能/知识库/身份与暂停前一致；
- [ ] Dashboard 审批、IM 审批、跨用户审批三种路径均通过；
- [ ] 多 MCP、多技能、知识库、reasoning 开启/关闭组合均通过；
- [ ] 新增一个 middleware 时，不需要修改 resume 代码即可拿到 context；
- [ ] 旧 `hitl_pending` 行仍可恢复（fallback）。

---

### FR-3 单一历史真相（canonical messages）

#### 5.3.1 需求陈述

`thread_messages` 必须升级为 append-only canonical 记录；checkpoint 只作为执行状态，不再作为历史真相。任何读取路径（Dashboard/IM/CLI）看到的同一条线程历史必须一致。

#### 5.3.2 数据模型

在 `thread_messages` 上增加：

| 列 | 类型 | 语义 |
|---|---|---|
| `turn_id` | TEXT | 一次用户输入对应的回合 ID |
| `attempt` | INTEGER | 同一回合第几次模型尝试（默认 0） |
| `source` | TEXT | `user` / `assistant_final` / `assistant_partial` / `tool` / `error` / `hitl` |
| `status` | TEXT | `streaming` / `completed` / `failed` / `paused` / `partial` |

幂等键沿用现有 `(thread_id, message_id)`，`message_id` 按记录类型派生：

| source | message_id |
|---|---|
| `user` | `turn:{turn_id}:user` |
| `assistant_partial` / `assistant_final` | `turn:{turn_id}:{attempt}:assistant`（两者共用，final 覆盖 partial 并把 source 改为 final） |
| `tool` | `turn:{turn_id}:{attempt}:tool:{tool_call_id}` |
| `error` | `turn:{turn_id}:{attempt}:error` |
| `hitl` | `turn:{turn_id}:hitl:{pause_id}` |

另加**非唯一**查询索引 `(thread_id, turn_id, attempt, source)`，用于按回合回放与重建。

建议新增回合表 `thread_turns`：

```text
thread_id, turn_id, status, started_at, completed_at,
model_ref, error_code, context_version, context_json
```

> **“append-only”的口径**：不删除、不改写其他回合的既有记录；唯一允许的受控更新是同一 `message_id` 的 `assistant_partial` → `assistant_final`，且必须保留原 `seq`。历史清洗不得通过 UPDATE 旧行完成，必须走重建/迁移。

#### 5.3.3 写入规则

| # | 规则 |
|---|---|
| R3-1 | 用户消息只写一次；`message_id` 由 `turn_id` 稳定派生 |
| R3-2 | 每次模型尝试可写 `assistant_partial`；同一 `(turn_id, attempt)` 共用一个 `message_id`，幂等 upsert |
| R3-2a | `seq` 在首次插入时分配，后续 upsert 不改变；同一 `message_id` 保留原 `seq`，保证 partial→final 不跳位 |
| R3-3 | 最终只保留一个 `assistant_final`（或一个 `error`）；final 覆盖同 `message_id` 的 partial |
| R3-4 | 空内容/纯空白不落 canonical 行 |
| R3-5 | 工具调用与结果按 `(turn_id, tool_call_id)` 幂等记录 |
| R3-6 | HITL 暂停/恢复不产生重复用户消息；恢复后的尝试使用新 `attempt` |
| R3-7 | 写入在向 Dashboard/IM 转发前提交；失败不得标记回合成功 |

#### 5.3.4 读取与投影

| # | 规则 |
|---|---|
| R3-8 | 历史读取默认走 canonical；旧线程走兼容读取/懒回填 |
| R3-9 | `thread_history_projection` 降级为可重建的物化视图，增加 `projection_version` |
| R3-10 | 提供重建入口（CLI/内部服务），删除投影后可从 canonical 完整重建 |
| R3-11 | `history_v2` 分段归档与 canonical 兼容：v2 回合以 v2 为准，旧回合经兼容读取；不要求本期统一两套存储 |

#### 5.3.5 迁移与切换

| 阶段 | 动作 | 回退 |
|---|---|---|
| M3-a | 加列 + 双写（旧读路径不变） | 关闭双写 flag |
| M3-b | 新线程默认 canonical 读；旧线程懒回填 | 切回 projection 读 |
| M3-c | 全量对比 + 修复差异 | 保留 projection 只读回退 |
| M3-d | 默认全量 canonical；projection 仅作缓存 | 保留 1 个 minor 的回退开关 |

迁移必须幂等；旧行回填 `turn_id = "legacy:" || seq`，`source` 按 role 映射，无法判定的标记 `legacy`。

#### 5.3.6 验收标准

- [ ] 模拟模型重试、流式中断、HITL 暂停/恢复、工具多轮，最终历史只有一条用户消息和一条最终 assistant（或 error）；
- [ ] 不出现重复文本或空白 assistant 行；
- [ ] 删除 projection 后可从 canonical 完整重建，Dashboard/IM/CLI 读取一致；
- [ ] 迁移/回填可重复执行且幂等；
- [ ] 旧线程不因迁移丢失消息。

---

### FR-4 MiniApp 发布生命周期

#### 5.4.1 需求陈述

公开发布必须是不可变版本 + 指针切换；发布前必须验证页面引用的表存在于快照中；公开页在表缺失时必须给出结构化可读提示，而不是裸 404。

#### 5.4.2 版本模型

新增 `light_app_publication_versions`：

```text
app_id, version, html, tables_json, digest,
sdk_version, created_by, created_at, note, is_current
```

- 发布 = 插入新版本 + 切换 `is_current` 指针；
- 回滚 = 切换指针，不删除历史；
- 同一应用只能有一个 `is_current`：用唯一部分索引 `(app_id) WHERE is_current` 或 `light_apps.current_publication_version` 指针保证；
- `UNIQUE(app_id, version)`；`version` 单调递增；
- 同一 `digest` 重复发布返回既有版本，不新增行（幂等）；
- 保留最近 N 版（建议 20）或按保留期清理。

#### 5.4.3 发布前验证

| 层 | 检查 | 阻断策略 |
|---|---|---|
| 静态 | 解析 HTML 中的 `octopApp.listRows("table")` / 表 key / 数据表引用，确认都在快照表集合中 | **阻断**（可 `force` 覆盖，需 owner/admin） |
| 静态 | 快照中的每张公开表都存在于当前 schema | **阻断** |
| 动态 | headless 加载公开页，捕获 JS error、HTTP 404、空白页、关键选择器缺失 | v1.1.0 先告警并记录；v1.1.x 视稳定性转为阻断 |
| 安全 | HTML 安全扫描、PII 列检查、能力清单 | 沿用现有规则 |

#### 5.4.4 公开页降级

| 场景 | 行为 |
|---|---|
| 请求的表不在快照 | 返回结构化错误码 `APP_TABLE_NOT_PUBLISHED`（HTTP 409/404 二选一，见 D-4），带 `hint` |
| 快照版本缺失 | 回退到当前版本；仍缺失则返回 `APP_PUBLICATION_MISSING` |
| 页面 JS 初始化失败 | 宿主 wrapper 显示“内容已更新，请联系应用所有者重新发布” |
| PII 列被隐藏/取消标记 | 沿用现有规则：隐藏立即生效；取消 PII 标记需重新发布 |

#### 5.4.5 页面与 API

| 类型 | 内容 |
|---|---|
| API | `GET /api/apps/{id}/publications`（版本列表） |
| API | `POST /api/apps/{id}/publish`（新增 `force` 参数） |
| API | `POST /api/apps/{id}/publications/{version}/rollback` |
| API | `GET /api/apps/{id}/publications/{version}`（详情/diff 数据） |
| Dashboard | 应用详情常驻 stale badge；发布弹窗显示版本列表、diff、预览、回滚 |
| 公开页 | 缺表提示；`/p/{token}` 始终解析 `is_current` 版本 |

#### 5.4.6 验收标准

- [ ] 发布引用不存在表的 HTML 时，发布被拒绝或明确警告（`force` 可覆盖并记录审计）；
- [ ] 发布后 headless smoke 结果被记录；
- [ ] 任意两个历史版本可 diff、可回滚；
- [ ] 回滚后旧链接立即展示回滚版本；
- [ ] 公开页对未发布表不再显示“数据加载失败：HTTP 404”；
- [ ] `previous_html` 单步撤销保留为兼容入口，但不再是主路径。

---

### FR-5 内装设计 GA

#### 5.5.1 需求陈述

内装设计是 v1.1.0 的旗舰垂直样板：专家（对话面）+ MiniApp（复核面）+ 确定性几何内核（微服务）三件协同，必须从“能演示”达到“可交付”。

#### 5.5.2 范围

| 组件 | 交付 | 现状 |
|---|---|---|
| 系统模板 `interior-plan` | 平面图 / 2.5D、诊断清单、房间面积、BOM、导出 | 已实现 |
| 专家 `interior-design` | SOUL/AGENTS/BOOTSTRAP + 6 个 skill（意图澄清、尺寸录入、检查、连接器、交付、IR 契约） | 已实现 |
| 几何内核 `octop.infra.design` | IR、34 条规则、算量、`apply_ops`、REST/MCP、DXF/DWG | 已实现 |
| 自动配置 | 模板 `services.json` + `auto_grant_capabilities` 自动供给 extension 服务 | 已实现（`8878a44e`） |
| 部署 | 内核启动脚本、systemd/Docker 示例、健康检查、端口说明 | **需补齐** |
| 文档 | 部署、阈值校准、已知限制、IR 契约 | 部分完成 |
| 验收 | 两套 fixture + 真实户型走查 + Chromium 回归 | 已实现 |

#### 5.5.3 规则

| # | 规则 |
|---|---|
| R5-1 | 规则只在几何内核实现；页面只渲染诊断，专家不得把未跑的规则说成已通过 |
| R5-2 | IR 变更通过 `apply_ops` 聚合 + 一次确认，不逐条 HITL |
| R5-3 | 内核支持 `changed_ids` 增量校验，避免全量 IR 进上下文 |
| R5-4 | `not_verifiable` 必须显式展示“待专业确认”，不得伪装成通过 |
| R5-5 | 图纸导出与校验同源（同一 `main`/`rooms` 表 + 同一 `ir_from_rows`） |
| R5-6 | 未知 `kind` / `mep.type` 报 `not_verifiable`，不得静默失效 |

#### 5.5.4 GA 验收标准

- [ ] 两套 fixture（84.24㎡ 两室两厅、38.88㎡ 客餐厨）快照稳定；
- [ ] 真实户型走查：录入 → 校验 → 修复 → 复检 → 算量 → 页面复核 → DXF 导出；
- [ ] 修复后 blocking 仅剩 `not_verifiable`（通风等需专业确认项）；
- [ ] Chromium 回归覆盖页面 IR 契约与 `row_meta` 形状；
- [ ] 全新实例按文档可完成部署（内核 + custom MCP + extension 服务）；
- [ ] 已知限制（模型长规划只回 thinking、DWG 依赖 ODA）写入文档。

---

### FR-6 已积累功能发布基线

#### 5.6.1 需求陈述

`1.0.2` 之后积累的功能必须以可回归、可升级、可回滚的基线发布，不能以“分支上能用”作为交付标准。

#### 5.6.2 范围

| 主题 | 内容 | 验收 |
|---|---|---|
| MiniApp AI-native | AI 任务（摘要/表摘要/内容初审）、页面图片上传、查询下推、任务通知 | 既有测试全绿；模板与任务生命周期 e2e |
| MiniApp 身份 v3 | `PrincipalDirectory`、app/guest token、成员/邀请/加入码、host policy、IM `/link`、`/viewer` 身份快照 | 身份矩阵测试；guest 门户；`octopApp.me()` 角色快照 |
| MiniApp 身份授权收口（Gate 0） | `participate` 内容管理 action 拒绝、agent owner 授权下限、全部 app router 注册、rank 清零 | 见 identity WP7；不通过不得开放 guest |
| MiniApp 外部服务 | V1-B extension、幂等账本、两阶段确认、分片上传、媒体 Range、动态 CSP | 定向集成测试 |
| 桌面 Shell | 窗口注册表、Dock 2.0、Mission Control、命令面板、通知中心、会话恢复 | 前端 `tsc -b` + 构建 |
| 内装设计 | 见 FR-5 | 见 FR-5 |
| 品牌 | OctopOS 更名；包名/CLI/数据目录保持兼容 | README/CHANGELOG/i18n 一致性 |

#### 5.6.3 规则

- 不新增用户可见功能；只做回归、修复、文档与发布工程。
- 所有 schema 变更必须成对（`.sql` + `.pg.sql`），并更新版本断言。
- 所有新错误码必须同时进入 `infra/errors.py`、后端 i18n、Dashboard `apiErrors`。
- 前端变更必须通过 `npx tsc -b` 与生产构建。

#### 5.6.4 验收标准

- [ ] `make all` 绿（Linux + Windows）；
- [ ] `make build` 产出 wheel + dashboard；
- [ ] 从 `1.0.2` 数据目录升级到 `1.1.0` 成功，旧数据可读；
- [ ] 备份/恢复演练通过；
- [ ] CHANGELOG、README、API 文档、i18n 同步。

---

### FR-7（P1）Turn 级可观测性最小闭环

#### 5.7.1 需求陈述

每个回合至少能被定位：谁、用什么模型、第几次尝试、首 token 延迟、最大 chunk 间隔、工具耗时、token 用量、错误分类。

#### 5.7.2 最小字段

```text
turn_id, thread_id, agent_id, user_id
provider, model, attempt
started_at, first_token_ms, last_token_ms, max_chunk_gap_ms
tool_calls, tool_total_ms, tool_max_ms
input_tokens, output_tokens, reasoning_tokens
error_class, retry_count, finish_reason
```

#### 5.7.3 交付

- 所有 turn 相关日志带统一 `turn_id`/`attempt`；
- 复用现有 `trajectory_events` 与 Dashboard `TrajectoryInspector`，补齐 `max_chunk_gap_ms` 与统一 turn span；
- `METRICS` 增加 `turn_duration_ms`、`first_token_ms`、`max_chunk_gap_ms`、`tool_duration_ms`；
- `/api/admin/metrics` 暴露聚合；Prometheus `/metrics` 可作为 stretch；
- Dashboard 轨迹页可按 `turn_id` 查看一次回合（已有入口，补字段）。

#### 5.7.4 验收标准

- [ ] 任意慢回合可在日志或 Dashboard 定位到 provider/model/attempt/工具；
- [ ] 指标可在 `/api/admin/metrics` 读到；
- [ ] 超时类问题不再需要人工查库。

---

### FR-8（P1）`expert.turn` 投递幂等

#### 5.8.1 需求陈述

外部事件 / cron 的 `expert.turn` 投递在“LLM 回合成功但 `finish(delivered)` 前崩溃”时，重试不得产生第二个回合或第二次扣费。

#### 5.8.2 规则

- 以 `delivery_id` 作为 turn 幂等键；
- `CronDeliveryService.deliver` 按 `cron_id + delivery_id` 去重；
- 结果写回 delivery 后再标记完成；
- 重试时若发现已完成，直接返回既有结果。

#### 5.8.3 验收标准

- [ ] 模拟崩溃后重试，只产生一个 LLM 回合；
- [ ] 用量账本只有一条记录；
- [ ] 既有事件投递测试全绿。

---

## 6. 非功能需求

### 6.1 兼容性

| 维度 | 要求 |
|---|---|
| 数据库 | SQLite 与 PostgreSQL 共用 schema；每个迁移成对提供 |
| 操作系统 | Linux + Windows CI 全绿；POSIX-only 行为按 AGENTS.md 约定加 skipif |
| Python | 3.12+ |
| API | `v1.1.0` 不删除既有公开路由；新增路由保持向后兼容 |
| 数据目录 | `~/.octop/`、包名 `octop`、CLI `octop`、`OCTOP_*` 不变 |
| 历史 | `history_v2` 默认关闭；canonical 改造不要求开启 v2 |

### 6.2 性能

| 场景 | 目标 |
|---|---|
| canonical 历史写入 | 相对现有投影写入额外开销 < 20%（P95） |
| 历史读取 | 首屏 P95 不劣于现有；2 万行 MiniApp 查询下推 ≤ 50ms（既有目标） |
| 发布静态校验 | < 2 秒（典型 2MB HTML） |
| 发布动态 smoke | < 30 秒；超时不阻断（v1.1.0） |
| 内装内核校验 | 15m×12m、24 件家具 ≤ 500ms（现约 240ms） |

### 6.3 安全

| 要求 |
|---|
| 公开链接仍是 bearer token 语义；版本切换不泄露历史 token |
| 发布校验不得执行页面中的任意服务端代码；headless smoke 在沙箱中运行 |
| `TurnRuntimeContext` 不得持久化明文密钥；connector token 只存引用 |
| 新增错误码不得泄露内部路径/堆栈 |
| PII 规则沿用：公开面脱敏、行级归属、表级 `public_visible` |

### 6.4 可运维性

| 要求 |
|---|
| 迁移可重复执行、幂等；失败可重试 |
| 升级前自动备份；升级失败给出回滚步骤 |
| 新开关（canonical 读、发布 smoke）可通过 config/env 控制 |
| 发布检查清单进入 `docs/releases/v1.1.0/04-implementation-plan.md` |

### 6.5 i18n

- 新增错误码（`APP_TABLE_NOT_PUBLISHED`、`APP_PUBLICATION_MISSING`、`TURN_CONTEXT_MISSING` 等）同时更新 `src/octop/i18n/{en,zh}.json`、`infra/errors.py`、Dashboard `apiErrors.*`。
- 面向用户的发布/恢复提示使用服务端 bundle，不硬编码英文。

---

## 7. 数据与迁移

### 7.1 新增 schema（建议 v53）

| 表/列 | 用途 | 迁移 |
|---|---|---|
| `thread_messages.turn_id/attempt/source/status` | canonical 历史 | `053_canonical_history.{sql,pg.sql}` |
| `thread_turns` | 回合状态 + context 引用 | 同上 |
| `light_app_publication_versions` | 不可变发布版本 | `053_publication_versions.{sql,pg.sql}` |
| `light_apps.current_publication_version` | 当前版本指针 | 同上 |
| `turn_contexts`（若 D-1 选择独立表） | 回合上下文快照 | 同上或 `054` |

> AGENTS.md 规定：未发布的 schema 工作可折叠进当前未发布 `00N`；但 `049`–`052` 已各自有明确主题，本版本新增能力应使用 `053`，并在 `tests/unit/db/test_db_pool.py` 更新断言。

### 7.2 迁移顺序

1. 备份现有 DB；
2. 应用 `053` DDL（加列/建表/索引）；
3. 双写开启（不切读）；
4. 回填旧 `thread_messages`（幂等）；
5. 对比 canonical 与 projection；
6. 切换新线程读路径；
7. 观察一个发布周期后切换全量；
8. 保留 projection 只读回退一个 minor。

### 7.3 回滚

| 变更 | 回滚方式 |
|---|---|
| canonical 读 | 关闭 `history_canonical_read`，回退 projection |
| canonical 写 | 关闭双写；保留已写行，不删除 |
| 发布版本 | 指针切回旧版本；版本表保留 |
| wheel 依赖约束 | 回退 `pyproject.toml` + 重新构建；不涉及数据 |

---

## 8. 验收与发布门槛

### 8.1 功能验收矩阵

| 需求 | 单元 | 集成 | e2e / 真机 | 人工走查 |
|---|---|---|---|---|
| FR-1 | — | — | wheel-smoke CI | 全新机器安装 |
| FR-2 | 上下文序列化/恢复 | HITL 恢复矩阵 | Dashboard + IM 审批 | 跨天恢复 |
| FR-3 | 写入规则/幂等 | 重试/中断/HITL | 历史重建对比 | Dashboard/IM/CLI 一致性 |
| FR-4 | 版本模型/校验 | 发布/回滚/diff | 公开页 smoke | 旧链接回滚 |
| FR-5 | 规则/算量 | 三链路 e2e | Chromium + 真机 | 真实户型 |
| FR-6 | 既有测试 | 升级/备份恢复 | 前端构建 | 发布检查清单 |
| FR-7 | 指标 | 日志关联 | 慢回合定位 | — |
| FR-8 | 幂等 | 崩溃重试 | 用量账本 | — |

### 8.2 发布门槛（Definition of Done）

- [ ] `make all` 绿（Linux + Windows CI）；
- [ ] `make build`（frontend + wheel）成功；
- [ ] `wheel-smoke` required check 绿；
- [ ] Identity Gate 0：`participate` 高风险 action 全拒绝、agent owner max、全部 app router 注册、rank 清零；
- [ ] 前端 `npx tsc -b` 与生产构建通过；
- [ ] schema v53 双库迁移演练通过（SQLite + PostgreSQL）；
- [ ] `1.0.2` → `1.1.0` 升级演练通过；
- [ ] 备份/恢复演练通过；
- [ ] CHANGELOG、README、docs/api.md、i18n 同步；
- [ ] 已知问题清单（P1 未完成项）写入 Release Notes。

### 8.3 发布后观测（首两周）

| 指标 | 阈值 | 动作 |
|---|---|---|
| `turn_context_fallback_total` | 持续 > 0 | 排查旧暂停/快照写入 |
| `history_canonical_mismatch_total` | > 0 | 暂停全量切换，回退 projection |
| `publication_smoke_fail_total` | 上升 | 检查发布校验与模板 |
| wheel 安装失败反馈 | > 0 | 立即补丁版本 |
| `make all` 失败 | 任意 | 阻断后续发布 |

---

## 9. 风险与缓解

| # | 风险 | 概率 | 影响 | 缓解 |
|---|---|---|---|---|
| R-1 | P0-3 canonical 改造范围失控 | 高 | 高 | 先双写、后切读；保留 projection 回退；不要求本期统一 `history_v2` |
| R-2 | P0-2 上下文快照遗漏中间件 | 中 | 高 | 建立 middleware 清单；新增中间件必须读取统一 accessor；恢复矩阵测试 |
| R-3 | 发布 smoke 在 CI/无头环境不稳定 | 中 | 中 | v1.1.0 动态 smoke 只告警；静态校验阻断；提供 `force` |
| R-4 | 依赖上界与用户环境冲突 | 中 | 中 | 先做兼容矩阵；wheel-smoke 覆盖最低/锁定版本 |
| R-5 | 分支栈过大，合并/回归困难 | 高 | 高 | M0 冻结功能；按主题切分 PR；CI 全量基线 |
| R-6 | 内装内核部署依赖（ODA、X display、端口） | 中 | 中 | 文档 + 包装脚本 + 明确 `503` 错误；非阻塞主流程 |
| R-7 | 公开版本表增长 | 低 | 低 | 保留最近 N 版 + 保留期清理 |
| R-8 | 旧数据回填失败 | 中 | 高 | 幂等回填 + 备份 + 失败可重试；不删除旧投影 |

---

## 10. 开放问题（需拍板）

| # | 问题 | 选项 | 建议 |
|---|---|---|---|
| D-1 | `TurnRuntimeContext` 存哪里 | A. `hitl_pending.payload_json`；B. 新表 `turn_contexts`；C. `thread_turns.context_json` | **C**：与回合状态同表，便于观测和回填；HITL 只存 `turn_id` 引用 |
| D-2 | canonical 读切换策略 | A. 新线程默认 canonical；B. 全量双写后一次性切换；C. 按用户/租户灰度 | **A**，旧线程懒回填，风险最低 |
| D-3 | 发布动态 smoke 是否阻断 | A. 告警；B. 阻断；C. owner 可 `force` | **A + C**（v1.1.0），稳定后转 B |
| D-4 | 公开页缺表 HTTP 状态 | A. 404 + 结构化 body；B. 409；C. 200 + 空数据 + 警告 | **A**：保持语义，body 带 `code`/`hint` |
| D-5 | 是否在本版本引入 `deepagents` 精确 pin | A. `==0.7.16`；B. `>=0.7.16,<0.8` | **B**：留补丁空间，同时挡住 0.7.41 |
| D-6 | FR-7/FR-8 是否纳入 | A. 纳入；B. 容量不足时顺延 | **A**，工作量小且直接支撑 FR-2/FR-3 验收 |

---

## 11. 附录

### 11.1 新增错误码

| 错误码 | 场景 | HTTP |
|---|---|---|
| `APP_TABLE_NOT_PUBLISHED` | 公开页请求的表不在当前发布快照 | 404（body 带 `hint`） |
| `APP_PUBLICATION_MISSING` | 应用没有可用发布版本 | 404 |
| `APP_PUBLICATION_SMOKE_FAILED` | 发布 smoke 失败（force 可覆盖） | 422 |
| `TURN_CONTEXT_MISSING` | 恢复时快照缺失（可回退） | 内部 warning，不直接返回 |
| `HISTORY_PROJECTION_STALE` | 投影与 canonical 不一致 | 内部指标/诊断 |

### 11.2 关键代码索引

| 主题 | 入口 |
|---|---|
| 安装依赖 | `pyproject.toml`、`uv.lock`、`.github/workflows/ci.yml`、`release.yml` |
| HITL resume | `src/octop/infra/agents/manager.py:1991`、`:2053` |
| HITL 持久化 | `src/octop/infra/db/repos/hitl.py`、migration `025` |
| 历史投影 | `src/octop/infra/history/projection.py`、`src/octop/infra/db/repos/thread_messages.py` |
| 历史归档 | `src/octop/infra/history/store.py`、`docs/versioned-history.md` |
| MiniApp 发布 | `src/octop/infra/apps/service.py:7391`、`:3395`、`src/octop/api/routers/public_apps.py:196` |
| 内装模板 | `src/octop/infra/apps/system_templates/interior-plan/` |
| 内装专家 | `src/octop/infra/agents/experts/library/interior-design/` |
| 几何内核 | `src/octop/infra/design/` |
| 指标 | `src/octop/infra/metrics.py`、`src/octop/api/routers/admin.py` |
| 事件投递 | `src/octop/infra/cron/delivery.py`、`src/octop/infra/events/worker.py` |

### 11.3 术语

| 术语 | 含义 |
|---|---|
| 回合 / turn | 一次用户输入到最终回复（或暂停/失败）的完整执行 |
| attempt | 同一回合中第几次模型尝试（重试/恢复） |
| canonical | 唯一、append-only 的历史记录 |
| projection | 从 canonical 派生的可重建读模型 |
| HITL | Human-in-the-loop，人工审批/问答暂停 |
| publication version | 一次不可变的公开发布快照 |
| IR | 内装设计的结构化中间表示（毫米整数坐标） |
