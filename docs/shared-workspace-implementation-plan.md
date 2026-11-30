# 多用户共享工作区 · MiniApp · 数据基座 —— 实施落地计划（二次评审修订版）

> 状态：**P1–P4 已实施；P3b 多用户同帖协作已补；P5 数据质量看板 + memory 导出/清理 + 资源配额 + Workspace Pack + 工作区级共享看板已完成，其余候选项未排期**（2026-11-27 本轮）。设计依据是 [shared-workspace-data-foundation-design.md](./shared-workspace-data-foundation-design.md)（下称“设计稿”）。
> 日期：2026-11-26（二次评审修订）
> 分支：`feature/shared-workspace-ontology`（从 `feature/miniapp-ai-native` @ `52800c44` fork）
> 基线：当前 schema **v55**、最大迁移 **055**；但 base 分支尚未合入 `upstream/develop`，所以下文早期 migration 号仍以 base 合并后的最大号 `M` 表示（若合并后 `M=52`，则依次为 053/054/055）。
> 口径：本文回答“按什么顺序做、每个 PR 改什么、怎么验收”。设计取舍以设计稿为准；冲突时先改设计稿。

---

## 实施进度（2026-11-26 本轮）

按本轮决定跳过 PR-00 上游合并，在当前分支 stack，迁移号从 052 顺延为 **053**。

- 已完成：P1-1（迁移 053 + `migrate.py::_ensure_workspace_schema` + `WorkspaceRepo` + DI + 迁移测试）、P1-2（个人空间生命周期、启动 repair、邀请/SSO/LDAP/CLI/init 覆盖、最后 owner 与用户删除 guard）、P1-3（Agent/App/usage/audit 写入 `workspace_id`；Thread 仍为 NULL）、P1-5（MiniApp 天花板 + `workspace_default_role` + 创建者例外 + 移除访问申请自动 `set_shared`）、P1-6（`/api/workspaces` + action registry + 错误码/i18n）、P1-7（WorkspaceContext/切换器/成员页/Agent 共享开关/应用默认角色）、P1-8（单元 + 两用户集成行为测试）、P1-9 的 API/AGENTS 文档、P1-10（`shared_workspaces/` host 隔离、`ws_` agent id ban）。
- P2 已完成：迁移 054（`workspace_files`/`workspace_invites`）、`WorkspaceFileService` + 文件 API、邀请 API/UI、共享文件前端、Agent `workspace_files_*` 工具、`workspace.read` MiniApp 能力、同空间 handover guard、共享根备份/恢复、host 隔离验收。
- P3 已完成：迁移 055（`workspace_memory_entries` + FTS / tsvector）、共享 thread 只读 + fork + 读写 helper 拆分、share/unshare API、`infra/agents/memory/client.py` 下移、WorkspaceMemoryService + 记忆 API/工具、共享会话页与记忆页。
- P4 已完成：迁移 056（ontologies/entities/aliases/links/bindings + `light_app_tables` 绑定列）、本体 schema/validator、EntityService（key 规范化、CAS、PII 呈现、关系基数、merge、软删）、`/api/workspaces/{id}/ontology|entities|links|data-quality`、`entity_*`/`ontology_*` Agent 工具、Data Center 本体/实体/绑定页。
- P4-4/P4-5 已完成：`LightAppRepo` 行写入 `conn` 内 `entity_hook`，source/projection/`entity_ref` 同事务校验；`EntityLabelResolver`；MiniApp `entity.read/write` 能力位与宿主桥。
- P4-7 已完成：客户/订单垂直切片、merge/409/403 测试、1 万行导入 + 实体 upsert 基线 **2.57s（0.26 ms/row）**，实体 key 查询 0.30 ms。
- P3b 已完成：迁移 058（`thread_members` + `last_read_seq`）、同空间 member+ 可把 dashboard session 绑定到共享 thread 并发起 turn（`resolve_thread_id` + `require_thread_post`）；消息 author 以 `additional_kwargs` 持久化并在历史/共享视图中返回；共享线程出现在成员会话列表（`can_post`/`unread_count`/`participant_count`）；viewer 只读；成员之间实时看到对方 prompt；HITL 由发起者或空间 owner/admin 恢复（override 写审计）；共享线程按用户限流（`THREAD_RATE_LIMITED`）；`POST …/read` 按用户清未读。
- P5 已完成：数据质量看板——`/data-quality` 扩展按类型计数、重复候选、孤儿实体、断链绑定、无 source 类型、共享 PII，并在 Data Center 页可视化；Workspace memory 导出（按角色 PII 脱敏）与 owner/admin 清理（默认 dry-run、软删除旧 deprecated/needs_review 条目）已落地到 API 与记忆页；共享文件空间/文件数、Workspace memory 条目数、实体数量配额已接入写入路径（`WORKSPACE_QUOTA_EXCEEDED`）；Workspace Pack 导出/导入（本体/实体/别名/关系/memory/文件清单，不含文件字节，dry-run 默认开启）已落地 API 与 Data Center；工作区级共享看板（迁移 057，`miniapp_boards.visibility/workspace_id/shared_by/shared_at`，owner 共享/取消、成员只读、按读者过滤 MiniApp tile，归档空间拒绝新共享）已落地 API 与前端共享看板页。
- P1-4 已完成：`AgentCapability`/`AgentAccess.resolve`/`require_agent_capability`、workspace 两层 Agent 共享、viewer 禁聊、`WorkspacePathPolicy` 覆盖 workspace/agent_files 读写下载预览 glob/grep；新增 `api/routers/agent_route_capabilities.py` 登记 202 条 Agent 路由（`{agent_id}`/`{team_id}` 路径 + MBTI header），枚举测试防漏登记；管理类路由统一 server-aware `MANAGE`，memory/terminal 使用 `READ_SYSTEM`/`WRITE_SYSTEM`/`TERMINAL`，viewer 不能创建或修改线程。
- 未做：PR-00/PR-00.5（上游合并 + CI dashboard job）、P1-9 的 CLI、P5 其余候选项。
- P3b 验证：`tests/integration/test_shared_threads.py::test_member_can_post_and_author_is_stamped`（member 绑定并发帖、author 落库、viewer 只读/订阅可用但发帖被拒）、`tests/unit/api/test_chat_shared_rate_limit.py`、`tests/integration/test_chat_ws.py` 通过。
- 验证：P2/P3 定向 pytest（含 `tests/integration/test_workspace_files_api.py`、`test_workspace_invites_api.py`、`test_shared_threads.py`、`test_workspace_memory.py`）、`tests/unit/{db,workspaces,apps,agents,api,i18n,backup}`、mypy/ruff、dashboard `tsc -b` 均通过；本机未跑全量 `make all`（按计划策略）。

---

## 0. 结论与执行顺序

**不要先把四个阶段一起开。** 顺序调整为：

```text
PR-00    Base 收敛（合上游、迁移重编号/桥接、合入 develop）       ← 开工门槛
PR-00.5  权限模型对齐（上游 user_group vs workspace 共享；CI 前端门禁）  ← P1 门槛
批次 1    P1 Workspace 内核（M+1）
           └─ 个人空间、成员/角色、Agent 共享、MiniApp ACL 叠加、写入路径打标
批次 2    P2 共享文件树 + 邀请 + MiniApp 使用面（M+2）
           └─ shared/ 共享内容根、WorkspaceFileService、文件 API/工具、邀请链接、桌面共享应用
批次 3    P3 共享会话 + Workspace memory（M+3）
           └─ 只读共享 thread、fork、WorkspaceMemoryService + 主表/FTS + 可选 Memory 索引、记忆页
批次 4    P4 数据基座 / Entity Center（M+4）
           └─ 本体、实体、别名、关系、绑定、跨应用 entity_ref、数据基座页
批次 5    P5 治理与硬化（可选）
```

执行上的五个判断：

1. **PR-00 是硬门槛**：`origin/feature/miniapp-ai-native` 尚未进入 `upstream/develop`（评审时领先 80、落后 23，upstream 迁移只到 024）。在 base 合入 `develop` 之前，workspace 的 PR 不能直接对 `develop` 开。
2. **PR-00.5 是 P1 门槛**：PR-00 会把 `user_group` / `resource_group_grant` / `GroupAccess` 带进来；设计稿的“没有用户组”前提失效。必须先把平台层 `is_shared` + group grant 与工作区层 `workspace_shared` 对齐，补 CI 前端 job，再开 P1。
3. **P1 是权限关键路径**：Workspace 角色、Agent 共享、MiniApp ACL 叠加、viewer 对话限制、文件路径分类一次做对；P2/P3/P4 都依赖它。
4. **P2 与 P3 可并行开发，但迁移必须按编号升序合并**：P2 是文件树 + 邀请 + 共享应用；P3 是共享会话 + Workspace memory。两条流在迁移顺序、Workspace 上下文、工具注册处都会交汇，不能按“互不相干”安排。
5. **P4 最后做**：Entity Center 依赖 P1 的 `workspace_id` 与 P2 的共享应用场景；它最大、最容易过度设计，必须等前两期跑通再做。

**本轮评审已定的关键决策**（详见设计稿 §11.2 与 §12）：

- 个人空间是系统维护的真实 `workspaces` 行，`workspace_id = ws_u<user_id>`，不可邀请/转让/单独删除；协作类能力（共享文件、共享会话、Workspace memory）只对团队空间开放。
- `workspaces.owner_user_id` 移除，改为 `created_by_user_id`（仅审计）；owner 只由 `workspace_members.role='owner'` 决定。
- 共享内容根从 `~/.octop/workspaces/<id>/shared/` 改为 `~/.octop/shared_workspaces/<workspace_id>/`；禁止 agent id 以 `ws_` 开头。
- **Agent 共享分两层**：平台层继续 `is_shared` + `resource_group_grant(RESOURCE_EXPERT)`（API `visibility=owner|all|groups`），工作区层新增 `agents.workspace_shared`；不再新增单一 `visibility` 枚举。
- P2 同时做邀请链接；P3 Workspace memory 需要一张控制面主表 `workspace_memory_entries`（+ FTS，`Memory` 只是可选索引），因此 P3 有控制面迁移。
- **MiniApp 成员权限 = 工作区天花板 + `light_apps.workspace_default_role`（view/edit_data，默认 view）+ 显式协作者**；显式协作者可在天花板内提升，不能超过天花板；`edit_structure` 只给 app owner/空间 owner-admin。
- **Workspace memory = 控制面主表 + FTS 为真相；`Memory` 只是可选、可重建索引；cron/subagent 不冒充创建者**。
- P4 行写入与实体 upsert 必须共用 `conn` 事务；`entity_ref` 使用独立标签解析器；key 列默认不可改；entities key 只对 active 唯一。
- 共享文件 `If-Match` 用 `workspace_files.version`；线程共享读/写权限拆成两个 helper。
- 本机验证策略：**不跑全量、提交仍用 `SKIP_PRECOMMIT=1`**；推送前跑 `make precommit-backend` + 前端 `tsc/lint/test`（PR-00.5 新增 target），合并以 **CI 全量（含 dashboard job）+ 真机两用户/两角色实测反馈** 为准。

---

## 1. 范围、前置与假设

### 1.1 本计划覆盖

- PR-00、PR-00.5、P1–P4 的后端、前端、迁移、测试、文档。
- P3a 只读共享会话；P3b 多用户同帖发言已补（2026-11-27）：同空间 member+ 可绑定共享线程并发起 turn，author 随消息持久化。
- P5 只列候选项，不排期、不承诺。

### 1.2 明确不做

- 多租户、公开工作区、工作区市场。
- per-user 私有记忆；合并 `memory.sqlite`；把 `agents/<id>/` 扁平合并。
- 图数据库/OWL/GraphRAG；Entity Center 替代 MiniApp 行数据。
- 重写 MiniApp 沙箱、Dashboard 路由、现有事件平面。
- 个人空间的共享文件、共享会话、Workspace memory UI（v1 不做）。

### 1.3 前置假设与门槛

| 假设/门槛 | 影响 |
|---|---|
| PR-00 已完成：`feature/miniapp-ai-native` 已合入 `upstream/develop`，MiniApp 迁移已重编号并带旧水位桥接 | 未完成则**不开** P1 迁移 PR；workspace 迁移号全部暂定 |
| PR-00.5 已完成：上游 `user_group` / `resource_group_grant` / `GroupAccess` 已对齐，Agent 共享用 `is_shared` + group grant / `workspace_shared` 两维模型；CI 已有 dashboard job | 未完成则**不开** P1；否则组限制专家会被放大、`agents.visibility` 与上游 API 撞名、前端无门禁 |
| 设计稿 §11.2 的关键决策已接受（#18–#23 是二次评审新增） | 若角色档位、共享会话只读、实体单 source、个人空间定位、Agent 共享模型改变，先改设计稿再开工 |
| 后端 2 人 + 前端 1 人 + 兼职 QA | 人手不同时按批次串行/并行调整，不按周承诺 |
| PR 以短分支从 `develop` 开，PR 目标 `develop` | 不把所有 PR 堆在当前 staging 分支 |
| 合并门槛为 CI 全量（后端 + dashboard job）+ 真机实测 | 本机不跑全量、提交用 `SKIP_PRECOMMIT=1`；推送前跑 `make precommit-backend` + 前端 tsc/lint/test；不能拿本机定向测试当合并依据；CI 当前没有前端 job，必须先补 |

### 1.4 开工前检查

```bash
git status --short --branch          # 工作树干净
# 按本机验证策略：不安装/不依赖 pre-commit 钩子
uv run pytest tests/unit/db -x -q    # 迁移基线（定向）
uv run pytest tests/unit/i18n -q     # i18n 基线（定向）
# PR-00.5 门槛：确认 CI 有 dashboard job，或本仓库 PR 规则禁止 skip pre-commit
```

本机不跑 `make all`；如果定向测试在未改动代码时已红，先记录并修基线，不要在红底上叠加迁移。

---

## 2. 迁移与版本编排

### 2.0 PR-00：base 收敛（开工门槛）

在 workspace 迁移之前完成，步骤见 `docs/miniapp-implementation-plan.md` Phase 0.1：

1. 把 `upstream/develop` 合入 `feature/miniapp-ai-native`（共享分支用 merge，不 rebase），解决落后 23 个提交的冲突；
2. 把 MiniApp 迁移重编号到上游最大号之后；若上游新增 `025_user_mfa` 等，本分支原 `025_light_apps` 必须让位，否则 `_discover()` 抛 `Duplicate migration version`；
3. 为旧水位库加幂等桥接，覆盖**旧 v31 和本分支当前的 v52**，不只是文档里的 v31；
4. 验收四条路径：全新 SQLite、全新 PG、旧 v31/v52 库、上游 v24/v25 库；
5. 合入 `develop`，记录新的最大迁移号 `M`；
6. 再把 `feature/shared-workspace-ontology` rebase 到 `develop`；workspace 迁移改为 `M+1` 起。workspace 迁移从未发布，可直接重编号，不需要桥接；需要桥接的只有 base 的 025–052。

**PR-00.5 权限模型对齐（P1 门槛）**：

1. 合并后重新核对 `upstream/develop` 的 `user_group` / `resource_group_grant` / `GroupAccess` / `expert_visible_to`；把设计稿 §1.1、§2.3、§3.3、§4.1/§4.2 的“没有用户组”旧前提改掉。
2. 确认 Agent 共享的两维模型：平台层 `is_shared` + group grant（API `visibility=owner|all|groups` 不变），工作区层 `agents.workspace_shared`；禁止再加单一 `agents.visibility` 枚举。
3. 逐个复核 `is_shared == 1` 读点（`api/common/agent.py`、`infra/apps/service.py`、`infra/apps/host_policy.py`、`infra/agents/teams/service.py`、`infra/agent_mcp/service.py`、`infra/bridge/manager.py`、`infra/db/repos/agents.py`）：哪些改走 `GroupAccess`，哪些只服务平台层。
4. 给 `.github/workflows/ci.yml` 增加 dashboard job：`npm ci`、`npx tsc -b`、`npm run lint`、`npm run test`、`npm run build`；在补上之前，含 `dashboard/` 的 PR 不允许 `SKIP_PRECOMMIT=1`。同时新增 `make precommit-backend`（后端 format-all + lint + typecheck + test-affected，不含 dashboard build），本机推送前使用。
5. 验收：组限制专家对非组成员仍 403；CI 前后端全绿；再开 P1。

### 2.1 Workspace 迁移表（编号暂定）

| 阶段 | 迁移 | 内容 | `_schema_version` | 测试断言 |
|---|---|---|---|---|
| P1 | `M+1_workspaces.sql` / `.pg.sql` | `workspaces`（`created_by_user_id`）、`workspace_members`；`agents.workspace_shared`、`light_apps.workspace_default_role`、`threads`/`light_apps`/`usage_log`/`audit_log` 加列；个人空间、owner 成员行与归属回填；**不动 `is_shared` + group grant** | M+1 | `tests/unit/db/test_db_pool.py` → M+1 |
| P2 | `M+2_workspace_files_invites.sql` / `.pg.sql` | `workspace_files`、`workspace_invites`；无数据回填 | M+2 | → M+2 |
| P3 | `055_workspace_memory.sql` / `.pg.sql` | `workspace_memory_entries` 主表 + FTS（SQLite FTS5 / PG tsvector）；`atom_id` 可空；无数据回填 | 055 | → 055 |
| P4 | `056_entity_center.sql` / `.pg.sql` | 本体/实体/别名/关系/source/binding；`light_app_tables` 绑定列；entities key partial unique | 056 | → 056 |
| P3b（已补） | `058_thread_members.sql` / `.pg.sql` | `thread_members` + `last_read_seq`；active member 绑定共享线程并发起 turn；author 写入 `additional_kwargs`；viewer 只读；HITL 发起者或空间 owner/admin（override 审计）；共享线程限流 | v58 | 回填共享线程 creator |

规则：

- 每个迁移必须有 SQLite + PostgreSQL 成对文件；`migrate.py` 的 `_ensure_*` helper 与 SQL 等价且幂等。
- 只做 additive migration：新列可空或带默认；不重建大表；不强制 `workspace_id NOT NULL`；不出现运行期 `legacy`。
- 一个阶段一个迁移；不要把 P1/P2/P4 塞进同一个文件。P2 的 `workspace_files` 与 `workspace_invites` 同属 P2，可以共用一个迁移。
- `tests/unit/db/test_db_pool.py` 当前有 9 处 v52 断言（116、250、390、415、450、533、739、842、865），建议收敛成一个常量；每期同步更新，不是只改一处。
- 新增一个迁移号唯一性/连续性测试（`_discover()` 返回 version 不重复、连续）作为 CI 门槛。
- **迁移 PR 必须按编号升序合并**：`run_migrations` 只应用 `version > _current_version`（`infra/db/migrate.py:3766`），乱序合并会让较小编号永久跳过；`_reconcile_pre_squash_schema_version`（`:3356`）还会把开发库水位降回去。P2/P3 可以并行开发，但合并顺序固定。如果确实要让 P2/P3/P4 的迁移 PR 并行合入，就把 M+2/M+3/M+4 合并成一个 post-P1 migration（都未发布、纯 additive）；否则按编号串行合并。
- 纯 SQLite/PG 的 partial unique index 都支持；`entity_links` 唯一索引只对 `status='active'`；`entities` key 也只对 `status='active'` 唯一。

---

## 3. 阶段拆解

## 3.1 P1 — Workspace 内核（M+1）

### P1 目标

- 引入 `workspaces` / `workspace_members`；每个 member 自动有个人空间；现有 Agent/应用/会话回填。
- 建立单一 Workspace 权限内核：角色、Agent 共享（平台层 + 工作区层）、MiniApp ACL 叠加、viewer 对话限制、文件路径分类。
- 前端有 Workspace 切换器与成员页；Agent/应用列表按空间过滤；Agent 共享 UI 分成“共享到工作区”和平台可见性两组。
- **不做**共享文件树、Workspace memory、共享会话、Entity Center。

### P1 任务

| ID | 任务 | 主要文件 | 依赖 | 规模 | 验收 |
|---|---|---|---|---|---|
| P1-1 | 迁移 M+1 + 幂等 helper + repo + DI + 迁移测试 | `infra/db/migrations/M+1_workspaces*.sql`、`infra/db/migrate.py`、`infra/db/repos/workspaces.py`、`infra/db/services.py`、`tests/unit/db/test_db_pool.py` | PR-00.5 | L | 旧 v52 水位 fixture 迁移两次一致；个人空间 + owner 成员行；`workspace_shared` 默认 0；`light_apps.workspace_default_role` 默认 view；`is_shared` + group grant 不变；单用户数据全部回填 |
| P1-2 | 个人空间生命周期 | `infra/workspaces/{service,members}.py`、`infra/users/{manager,invites}.py`、`infra/auth/ldap/service.py`、`cli/commands/init.py`、`cli/support/offline_ops.py` | P1-1 | M | API/邀请兑换/SSO(OIDC)/LDAP/CLI `user add`/`octop init` 都有唯一个人空间；启动 repair 补缺；guest 不建；删除用户/最后 owner 有 guard |
| P1-3 | 新写入路径打标 | `infra/agents/manager.py`、`infra/gateway/threads.py`、`infra/apps/service.py`、`infra/db/repos/{usage,audit}.py` | P1-2 | M | 新 Agent/App/usage/audit 都写 `workspace_id`；**Thread 的 `workspace_id` 在 P1 保持 NULL**，共享时（P3-2）再写 |
| P1-4 | Workspace access 内核 + Agent 共享 + 能力枚举 | `infra/workspaces/access.py`、`api/common/agent.py`、`api/routers/agent_route_capabilities.py`、`api/routers/agents.py`、`api/routers/experts.py`、`api/routers/workspace.py`、`api/routers/agent_files.py`、`api/routers/chat/{turn,ws,routes}.py`、`infra/agents/teams/service.py`、`infra/agent_mcp/service.py`、`infra/bridge/manager.py` | P1-3 | L | `AgentCapability` 枚举 + `require_agent_capability()`；`private/workspace/groups/all` 行为；组限制专家仍只对组可见；团队空间 Agent 禁止 `is_shared`；viewer 不能发起对话；管理权只给创建者/owner/admin；文件路径分类覆盖读/写/下载/预览/glob/grep |
| P1-5 | MiniApp ACL 叠加 + 应用默认角色 | `infra/db/repos/apps.py`、`infra/apps/access.py`、`infra/apps/service.py`、`infra/apps/tools.py`、`infra/apps/host_policy.py`、`api/routers/apps.py`、`infra/events/{service,worker}.py`、`infra/apps/boards.py` | P1-4 | M | `workspace_admin` 标志；创建者例外；`workspace_default_role` 默认 view；显式协作者可升到天花板但不能超过；宿主 Agent 不在当前空间时创建返回 `WORKSPACE_RESOURCE_CONFLICT`；访问申请不再自动 `set_shared(True)` |
| P1-6 | Workspace API + 错误码 + action registry + i18n | `api/routers/workspaces.py`、`api/routers/workspace_route_actions.py`、`infra/errors.py`、`i18n/{en,zh}.json`、`dashboard/src/locales/{en,zh}.json` | P1-4 | M | OpenAPI 可读；中英 key 对齐；路由 action 全部登记 |
| P1-7 | 前端 Workspace 切换器 + 成员页 + 应用权限 | `dashboard/src/context/WorkspaceContext.tsx`、`pages/Workspaces/`、`pages/Apps/detail/`、`api/modules/workspaces.ts` | P1-5/6 | M | 切换空间过滤 Agent/应用；个人空间不显示邀请/成员；共享 UI 区分工作区共享与平台可见性；应用设置可选空间成员只读/可编辑 |
| P1-8 | 测试与验收 | `tests/unit/workspaces/`、`tests/integration/test_workspaces_api.py` | P1-1..7 | M | 两用户 + 单用户回归；403/404 行为断言；团队/共享/组限制专家回归；路径分类测试 |
| P1-9 | 文档与 CLI（可选） | `docs/api.md`、`AGENTS.md`、`cli/workspace_cmd.py` | P1-6 | S | 文档补路由与新包；CLI 可后置 |
| P1-10 | Host 路径隔离 | `infra/utils/host_dirs.py`、`infra/agents/workspace/dir.py`、`infra/agents/manager.py`、`infra/utils/paths.py` | P1-1 | S | `shared_workspaces/` 进 denylist；`workspace_dir` 不得落在共享根；`ws_` agent id ban |

### 迁移 M+1 的具体步骤

1. 新建 `workspaces`（`created_by_user_id`，无 `owner_user_id`）与 `workspace_members`。
2. 为每个 `users.kind='member'`（含 disabled，排除 guest）建个人空间 `ws_u<user_id>` + owner 成员行（幂等：先查后插 / UPSERT）。`_ensure_workspace_schema` 必须在每次启动时补缺，覆盖 `octop init`、LDAP、邀请兑换等在建表之后才创建的用户。
3. `agents.workspace_id`：`user_id IS NOT NULL` → `ws_u<user_id>`；`user_id IS NULL` 保留 NULL。
4. `agents.workspace_shared`：`INTEGER NOT NULL DEFAULT 0`；**不回填、不改 `is_shared` + group grant**。`kind='team'` 的历史 Agent 若 `is_shared=1`，按 `TEAM_NOT_SHAREABLE` 置 0 并写审计。
5. `threads.workspace_id`：**不回填，全部保持 NULL**；`visibility='private'`；`shared_by/shared_at` 为空。共享时由 `POST /share` 写目标空间。
6. `light_apps.workspace_id` 从 Agent 回填；新增 `workspace_default_role TEXT NOT NULL DEFAULT 'view'`（view/edit_data），不根据旧 ACL 推断，旧应用保持最小权限。
7. `usage_log.workspace_id`、`billing_subject` 历史行可空；`audit_log.workspace_id` 可空。
8. 索引：`workspace_members(user_id,status)`、`workspace_members(workspace_id,role,status)`、`agents(workspace_id)`、`agents(workspace_id,workspace_shared)`、`threads(workspace_id)`、`light_apps(workspace_id)`、`usage_log(workspace_id)`、`audit_log(workspace_id,ts)`。
9. 更新 `_schema_version=M+1`、`test_db_pool.py` 全部断言、`migrate.py` helper。
10. SQLite 不能 `ALTER ... ADD CONSTRAINT`；外键只在新建表里声明，旧表新增列用应用层校验 + 索引。PostgreSQL 文件可以加 `REFERENCES`。

### P1 的关键实现点

- **Owner 模型**：`workspaces.created_by_user_id` 只审计；owner 由 `workspace_members.role='owner'` 决定；最后一个 active owner 不能被降级/移除；**删除用户账号同样过这个 guard**。admin 不能管理 owner/其他 admin。
- **个人空间创建路径**：`UserManager.create`、邀请兑换（`InviteRepo.redeem_creating_user`）、SSO/OIDC、LDAP `_provision`、CLI `user add`、`octop init` 都要覆盖；`octop init` 是先 `run_migrations` 再建 admin，必须靠启动 repair 或显式调用补齐。启动 repair 用 set-based `INSERT ... SELECT`（按 `users.kind='member'` 排除 guest，NOT EXISTS 个人空间），不要每次 boot 跑 per-user Python 循环。
- **成员移除**：先预检；成员名下有 Agent/App/用户级行时，必须提供 `transfer_to`；运行中 Agent 阻止移除；cron/channel 禁用；同一事务转移 `agents.user_id`、`light_apps.owner_user_id`、`light_app_rows.row_owner_user_id`；**共享 Agent 的 connector 显式重绑/停用**；Agent 名称冲突先报 `WORKSPACE_RESOURCE_CONFLICT`。
- **归档**：只做 `status='archived'` 只读门禁，不物理删除；个人空间不可归档；归档不强制停 Agent，但 chat/turn/WS、Agent 启动、cron、MiniApp 写入、共享文件/记忆/实体写入都调用 `WorkspaceService.assert_writable()`；Agent/应用/邀请创建也要拒绝。
- **个人空间**：不可邀请/转让/归档/删除；`name` 留空由前端本地化；不计入 20 个团队空间上限。
- **Agent 共享**：平台层 `is_shared` + `resource_group_grant` 保持上游语义；工作区层 `workspace_shared` 仅团队空间；个人空间强制 0；`kind='team'` host 强制 0。instance/groups/all 受众必须走 `expert_visible_to()` / `GroupAccess`，不能把 `is_shared=1` 当全实例。`workspace_shared` 只通过 `AgentAccess` 读写，路由/app/teams/MCP/bridge 不直接读列；若 P5 要做同一 Agent 多 workspace 共享，改为 grant 表。
- **Agent 能力枚举**：在 `infra/workspaces/access.py` 定义 `AgentCapability`（`USE`、`READ_CONTENT`、`WRITE_CONTENT`、`WRITE_ROLE_FILES`、`READ_SYSTEM`、`WRITE_SYSTEM`、`READ_USER_MEMORY`、`WRITE_USER_MEMORY`、`TERMINAL`、`MANAGE` 等），`AgentAccess.resolve()` 返回能力集合；路由调用 `require_agent_capability()`。新增 `api/routers/agent_route_capabilities.py` 登记每条 Agent 路由的能力，测试枚举所有路由防漏；76 个 `assert_agent_access_row` / `require_agent_owner_row` 调用点机械映射到能力，不再靠人肉逐条分类。
- **应用 ACL**：`ceiling = owner/admin→owner, member→edit_data, viewer→view`；`base = explicit_collaborator_role or light_apps.workspace_default_role`（默认 `view`）；`effective = min_rank(ceiling, base)`。显式协作者可以在应用默认之上提升到天花板，但不能超过；owner/admin 不能被显式 ACL 降到 owner 以下；member 创建的 app 保留 app owner（创建者例外）；`edit_structure` 只给 app owner/空间 owner-admin。`workspace_default_role` 由 app owner/空间 owner-admin 修改，写审计；团队应用创建/Agent 创建工具接受该字段，未指定用 `view`。**创建应用时校验调用者当前 workspace == 宿主 Agent 的 workspace，不一致返回 `WORKSPACE_RESOURCE_CONFLICT`**；审批访问申请不再自动 `set_shared(True)`。`light_apps.workspace_id IS NULL` 的 system/legacy 应用保持现有 app ACL + agent owner 兜底。
- **文件路径分类**（P1 最小集）：`MEMORY.md`/`USER.md`/`.octop`/auth/sessions 仅创建者 + 平台管理员；普通内容文件按成员读/写；角色文件 `SOUL.md`/`skills/` 写仅创建者/空间 owner-admin。必须改 `api/routers/workspace.py` 与 `api/routers/agent_files.py` 的读/写/下载/预览/glob/grep，不只在 `api/common/agent.py` 放宽。
- **Host 路径**：`shared_workspaces/` 加入 `host_dirs._is_denied_host_path` 与 `_safe_agent_dir`；`workspace_dir` 落在共享根时拒绝；`ws_` agent id ban 落到 `validate_custom_agent_id`。
- **不做**：共享文件树、共享记忆、共享会话写入、Entity Center。

### P1 验收

```bash
uv run pytest tests/unit/db tests/unit/workspaces -q
uv run pytest tests/integration/test_workspaces_api.py \
  tests/integration/test_agents_shared.py \
  tests/integration/test_agents_list_scope.py -q
uv run pytest tests/unit/i18n -q
cd dashboard && npx tsc -b && npm run lint && npm run test
```

本机不跑全量；CI 跑全量 + dashboard job，真机做两用户验收。

手工：

- A 创建团队空间，邀请 B；B 能看到 A 的 workspace Agent，不能改配置；viewer 不能发起对话。
- A 的现有个人 Agent/应用/会话仍按单用户方式工作；`is_shared` + group grant 的专家仍只对原组可见；workspace 成员身份不能放大它。
- 空间 owner/admin 能管理成员；最后一个 owner 不能被降级；删除最后 owner 账号被拒绝；成员移除先转移资源并处理 connector。
- 文件路径：viewer/member 读 `.octop/auth`、`MEMORY.md`、`USER.md` 返回 403；member 可写普通内容文件，不能写别人的 `SOUL.md`/`skills/`。
- MiniApp：默认 `workspace_default_role='view'` 时 member 写数据 403；app owner 改为 `edit_data` 后 member 可写；显式协作者可在天花板内提升；viewer 永远只读；团队应用创建向导默认 view；宿主 Agent 不在当前空间时创建返回 `WORKSPACE_RESOURCE_CONFLICT`。
- `octop init` 新建 admin 后，启动 repair 能补出个人空间；LDAP/invite 新用户同样有。
- 外部协作者仍能访问被共享 MiniApp；访问 `/api/workspaces/*` 返回 403。

---

## 3.2 P2 — 共享文件树 + 邀请 + MiniApp 使用面（M+2）

### P2 目标

- 新增 `~/.octop/shared_workspaces/<workspace_id>/shared/` 共享内容根；Agent 私有根不移动。
- `WorkspaceFileService` + `workspace_files` 索引 + 文件 API/Agent 工具；邀请链接。
- 前端共享文件页；桌面显示 Workspace 共享应用。
- **不做**：Agent 文件树合并、MiniApp 迁到 `shared/apps`、空间级 connector、文件夹 ACL（P5）、跨空间移动。

### P2 任务

| ID | 任务 | 主要文件 | 依赖 | 规模 | 验收 |
|---|---|---|---|---|---|
| P2-1 | 迁移 M+2 `workspace_files` + `workspace_invites` + helper + 测试 | `M+2_workspace_files_invites*.sql`、`migrate.py`、`test_db_pool.py` | P1 | M | 版本 M+2；重复执行安全；invite token 只存 hash |
| P2-2 | WorkspaceFileService | `infra/workspaces/{files,wiring}.py`、`infra/db/repos/workspace_files.py`、`infra/utils/paths.py` | P2-1 | L | `BackendProtocol` + 自己的 POSIX 路径策略；list/read/write/move/delete；version If-Match；sha256 指纹；路径规范化；索引重建；目录子树移动 |
| P2-3 | 文件 API | `api/routers/workspace_files.py` | P2-2 | M | `{path:path}`；428/409；大小上限；OpenAPI；错误码/i18n |
| P2-4 | Agent 文件工具 + 路径策略 | `infra/workspaces/tools.py`、tool catalog/policy | P2-2 | M | `workspace_files_*`（只挂团队空间 Agent）；权限按调用者（dashboard 用 `configurable.user`；IM 仅私聊+已验证 sender；cron 显式 owner）；非成员拒绝；256 KB 读上限；只暴露 shared 根 |
| P2-5 | 共享应用使用面 + handover | `infra/apps/service.py`、`api/routers/apps.py`、桌面组件 | P1-5 | M | 应用访问与 Agent 共享范围解耦；托管 Agent 只能在同一 workspace 内转移（跨空间拒绝）；外部协作者不变 |
| P2-6 | 邀请 API + 前端 | `api/routers/workspace_invites.py`、`pages/Workspaces/` | P2-1 | M | 创建/撤销/接受；角色不得 owner；归档/禁用/guest 拒绝 |
| P2-7 | 前端共享文件页 | `pages/WorkspaceFiles/`、`api/modules/workspaceFiles.ts` | P2-3/5 | M | 上传/编辑/冲突提示；个人空间不显示入口 |
| P2-8 | 备份/恢复共享根 | `infra/backup/system_archive.py` | P2-2 | M | 归档前缀 `shared-workspaces/<id>/shared`（磁盘 `shared_workspaces/`）；随 `include_workspaces` 开关；恢复时整根替换，与 `workspace_files` 索引同点；旧归档无该目录则不动 |
| P2-9 | 测试 | `tests/unit/workspaces/test_files.py`、`tests/integration/test_workspace_files_api.py`、`test_workspace_invites_api.py` | P2-1..8 | M | 并发 409、路径逃逸、ACL、备份恢复、host 路径、两用户端到端 |
| P2-10 | MiniApp `workspace.read` 能力位 | `infra/apps/capabilities.py`、`api/routers/apps.py`、SDK 宿主桥 | P2-5 | M | `workspaceList`/`workspaceRead` 桥方法；默认关闭、旧应用不自动获得、Agent 工具不能自行开启；页面读取仍需 workspace 成员（外部协作者/guest 拒绝） |
| P2-11 | 共享根 host 隔离验收 | `infra/utils/host_dirs.py`、`infra/agents/workspace/dir.py`、`api/routers/filesystem.py` | P1-10 | S | `~/.octop/shared_workspaces` 不能 list/mkdir/rename；删 Agent 不误删共享根 |

### P2 的关键实现点

- **共享根**：`~/.octop/shared_workspaces/<workspace_id>/shared/` 与 `memory/`；Agent 私有根仍 `agents/<id>/`；不把共享根指向 Agent 根或反向；`PathLayout` 增加 `shared_workspaces_dir`，路由/服务不拼 `~/.octop/...`。
- **backend**：v1 只用本地 filesystem backend；`WorkspaceFileService` 直接使用 `resolve_backend({"type":"filesystem","root_dir":...}, workspace_dir=...)` 返回的 `BackendProtocol` + 自己的 POSIX 路径策略；**不要包 `BackendWorkspace`**（它是 Agent 工作区语义）。路由/工具不拼 `Path`。远程 backend 后置。
- **索引不是文件本体**：`workspace_files` 只存 path/sha256/version/size；内容在 backend；索引可重建；不一致返回 `WORKSPACE_FILE_INDEX_STALE`。
- **并发**：写/删/移动必须带 `If-Match: "<version>"`；已存在文件缺失前置条件返回 428 `WORKSPACE_FILE_PRECONDITION_REQUIRED`；冲突 409；写路径用 DB 事务/CAS（或临时文件 + rename），不能只靠进程内锁；不静默 last-write-wins。
- **路径安全**：POSIX 相对路径；拒绝 `..`/绝对路径；`.octop/`、auth、sessions、memory.sqlite 不在共享根；单文件 50 MB 安全上限；读工具 256 KB 文本上限。
- **备份**：`system_archive` 增加独立 `shared-workspaces/<workspace_id>` 前缀（磁盘目录是 `shared_workspaces/` 下划线，归档名连字符，代码显式映射）；不能复用 agent 的 `workspaces/<agent_id>` 前缀；`memory.sqlite` 只是可重建索引，可选 `snapshot_sqlite_file`，不作为备份真相。
- **恢复 remap**：`_OWNERSHIP_TABLES` 是硬编码列表，必须把 `workspace_members` 加进去；个人空间 `ws_u<uid>` 与 `agents/light_apps/threads.workspace_id` 一起改写；同一 workspace 的重复成员 UPSERT。
- **MiniApp**：`app.html` 仍在 owning Agent 的 `apps/<id>/`；应用可见性由 `light_apps.workspace_id` + workspace 基线 + app ACL 决定，托管 Agent 的 `workspace_shared`/`is_shared` 只影响 Agent 能力；同 workspace 换托管 Agent 放 P2，跨 workspace 放 P5。
- **邀请**：P2 做 `workspace_invites`；owner/admin 创建，admin 只能邀请 member/viewer，owner 可邀请 admin；token 只存 hash；接受时校验空间未归档、用户未禁用、非 guest；重新邀请成员走 UPSERT。
- **个人空间 v1 不暴露共享文件/邀请入口**。
- **Host 路径**：`shared_workspaces/` 加入 `host_dirs._is_denied_host_path` 与 `_safe_agent_dir`；`workspace_dir` 落在共享根时拒绝；`ws_` agent id ban 落到 `validate_custom_agent_id`。

### P2 验收

```bash
uv run pytest tests/unit/db tests/unit/workspaces -q
uv run pytest tests/integration/test_workspace_files_api.py \
  tests/integration/test_workspace_invites_api.py \
  tests/integration/test_apps_api.py -q
uv run pytest tests/unit/i18n -q
cd dashboard && npx tsc -b && npm run lint && npm run test
```

手工：

- A 上传 `files/客户名单.xlsx`；B 和 A/B 的 Agent 都能读；Agent 的 `SOUL.md`/`.octop/auth` 不可见；50 MB 文件不会直接塞进 Agent prompt。
- A/B 同时编辑同一文件：先提交成功，后提交 409；用旧 version 提交返回 409，重新加载后不丢数据；目录移动后子树索引正确。
- `../agents/x/.octop/auth`、`/etc/passwd` 等路径被拒绝；`/api/filesystem/dirs?path=~/.octop/shared_workspaces` 被拒绝；`workspace_dir` 指向共享根时 Agent 创建/删除被拒绝。
- viewer 只能读；member 可写；删除/移动有审计。
- 邀请链接可创建/撤销/接受；过期/用尽/角色越权被拒绝。
- 共享 MiniApp 在空间桌面可见；托管 Agent 为 private 时成员仍能打开应用；`workspace.read` 默认关闭，外部协作者仍只看到被共享应用。
- 备份 → 恢复后共享文件、索引、Workspace memory 一致；旧用户 remap 后成员/个人空间不丢。

---

## 3.3 P3 — 共享会话与 Workspace memory（M+3）

### P3 目标

- P3a：共享 thread 只读 + fork；私有 thread 默认私有。
- Workspace memory：控制面 `workspace_memory_entries` 主表 + FTS；`Memory`（`workspace_<workspace_id>`）作为可选、可重建的语义索引；团队空间生效。
- Agent memory 保持 `agent_id` 私有；`MEMORY.md`/`USER.md` 仍 owner-only。
- P3b 已补多用户同帖发言（member+ 可发言，viewer 只读）；不做 per-user 私有记忆；不合并 `memory.sqlite`；v1 不做自动 prompt 注入。

### P3 任务

| ID | 任务 | 主要文件 | 依赖 | 规模 | 验收 |
|---|---|---|---|---|---|
| P3-1 | 共享 thread 只读 | `api/routers/chat/history.py`、`api/routers/chat/trajectory.py`、`infra/gateway/threads.py`、`api/routers/chat/turn.py` | P1 | M | 拆 `_require_thread_read` / `_require_thread_write`；共享读只开 history/projection；POST/rename/delete/rebind/trajectory/export 403；member+ fork |
| P3-2 | 共享/取消共享 API | `api/routers/chat/history.py`、`infra/db/repos/threads.py` | P3-1 | S | 创建者/admin；body `workspace_id`（默认当前空间）；写 audience/shared_by/shared_at；取消共享回 private；Agent `workspace_shared=1` 或 `is_shared=1`；每个读者仍需能访问 Agent |
| P3-3 | memory client 下移 | `infra/agents/memory/client.py`、`api/common/memory_client.py` | P1 | M | `infra` 不 import `api`；缓存按 namespace；授权留在调用方 |
| P3-4 | WorkspaceMemoryService + 主表 + FTS + 可选 Memory 索引 | `infra/workspaces/memory.py`、`infra/db/repos/workspace_memory.py`、`055` 迁移 | P3-3 | L | `workspace_memory_entries` 主表 + FTS 为真相；`Memory` 可重建索引；来源/作者/PII/去重/审查；不写 agent memory；`atom_id IS NULL` 重索引 |
| P3-5 | 记忆 API + Agent 工具 | `api/routers/workspaces.py`、工具注册 | P3-4 | M | search/add/delete；调用者身份解析；cron/subagent 显式策略；OpenAPI |
| P3-6 | 前端共享会话 + 记忆页 | `pages/Chat/`、`pages/Workspaces/Memory.tsx` | P3-1/5 | M | 只读徽标/fork；来源/PII/审查 |
| P3-7 | 测试 | `tests/integration/test_shared_threads.py`、`test_workspace_memory.py` | P3-1..6 | M | 私有隔离；共享成员写操作 403；跨 Agent 检索；FTS/重索引；Agent memory 不串；归档只读 |

### P3 的关键实现点

- **P3a 只读**：不改 session key；不改 `sessions.user_id`；只有创建者/平台管理员能读私有 thread；空间 admin 不默认读私聊。
- **读/写拆分**：`_require_thread` 同时保护 rename（`history.py:525`）、delete（`:655`）、mark-read（`:448`）、rebind（`:501`）、fork（`:476`）和 trajectory/export；必须拆成 `_require_thread_read` / `_require_thread_write`。共享读只返回消息文本与工具显示名，不返回 thinking/tool payload/附件；trajectory/export/context-usage/artifacts 仍 creator-only。
- **thread 受众**：`threads.workspace_id` 只在 `POST /share` 时写，私有 thread 恒为 NULL；迁移不回填；共享时校验调用者是目标空间成员且能访问 Agent；取消共享回 private、保留 audience 审计；IM/MCP 线程 v1 不允许共享。
- **共享可见性**：`threads.visibility='workspace'` 仅当 `threads.workspace_id IS NOT NULL` 且 Agent `workspace_shared=1` 或 `is_shared=1`（后者仍需 GroupAccess）；服务层校验。
- **Workspace memory 主表**：`workspace_memory_entries` 是唯一真相源（content/metadata/status + FTS）；`Memory`（`workspace_<workspace_id>`）是可重建语义索引，不是真相；只对团队空间启用。
- **写入/检索**：控制面事务写主表 + FTS；提交后 best-effort `Memory.create_atom(note=entry_id)` 回填 `atom_id`；索引失败由 `atom_id IS NULL` 重索引任务补建；检索合并 `Memory.search_atoms()` 与 FTS，按 entry_id/atom_id 去重；删除 = `deprecate_atom` + 主表 `deleted`。
- **调用者身份**：dashboard 从 LangGraph configurable 取；IM 从 `ToolScope.sender_user_id` / identity 取；HITL resume 从 `ToolScope` 取；cron/subagent **不静默回退创建者**，以 `source_kind='agent'`、`author_user_id=NULL`、`source_ref=agent_id` 记录，按显式策略决定是否允许写（默认拒绝写、允许检索）；非成员不能读写 Workspace memory。
- **PII**：写入时检测 + 显式标记；viewer 不返回 PII 正文；member 默认脱敏/警告；owner/admin 可见；外部/guest 不可读。
- **审计/备份**：`workspace.memory.add/delete/review`；`assert_writable` 阻止归档空间写入；主表随 control DB 备份，`memory.sqlite` 只是可重建索引，可选快照，恢复后重索引。
- **不做**：把 Agent memory 合并到 Workspace memory；把 `MEMORY.md` 放进共享记忆；v1 自动 prompt 注入。

### P3 验收

```bash
uv run pytest tests/integration/test_shared_threads.py \
  tests/integration/test_workspace_memory.py -q
uv run pytest tests/unit/i18n -q
```

手工：

- A 在共享对话框选目标 workspace 后共享 thread；B 能读历史（只含消息文本/工具显示名），POST 返回 403；B fork 后可在自己的 thread 继续；B 对 rename/delete/rebind/mark-read/trajectory/export 仍 403；取消共享后 B 不再可见。
- B 不能读 A 的私有 thread；私有 thread `workspace_id` 为 NULL；viewer 能读共享 thread；IM/MCP 线程不能被共享。
- A 写 Workspace memory「客户等级规则」；B 的 Agent 能检索；A 的 Agent 私有 memory 不被 B 的 Agent 检索；`MEMORY.md`/`USER.md` 仍只有 owner 可见；非成员（含 instance Agent 外部使用者）读写 Workspace memory → 403。
- 归档空间后记忆写入被拒，检索仍可读；清理/审查有审计；主表随 control DB 备份；删除 Memory 索引后能从主表重索引，检索结果一致；cron/subagent 写入 author_user_id 为 NULL 且走显式策略。

---

## 3.4 P4 — 数据基座 / Entity Center（M+4）

### P4 目标

- 工作区级本体（类型/属性/关系/约束/版本）+ 实体/别名/关系/绑定。
- MiniApp 表绑定 `source/projection`；跨应用 `entity_ref`；写入同事务校验。
- 数据基座 UI、Agent 工具、MiniApp SDK 能力位。
- **不做**图数据库/OWL/GraphRAG；不做多应用同时写共享属性；不做自动实体消歧/合并；不做公开实体标签。

### P4 任务

| ID | 任务 | 主要文件 | 依赖 | 规模 | 验收 |
|---|---|---|---|---|---|
| P4-1 | 迁移 056 + helper + 测试 | `056_entity_center*.sql`、`migrate.py`、`test_db_pool.py` | P1 | M | 版本 056；旧应用 `entity_mode='none'`；`entity_links` partial unique；`entities` key partial unique；dst/entity 索引 |
| P4-2 | 本体 schema/validator | `infra/ontology/{schema,validator}.py` | P4-1 | M | 类型/属性/关系/约束；版本/破坏性变更 |
| P4-3 | 实体/别名/关系/绑定 repo + service | `infra/db/repos/{ontology,entities}.py`、`infra/ontology/{entities,bindings,service}.py` | P4-1/2 | L | key 规范化；合并；source 唯一；同 workspace 校验；事务；version conflict |
| P4-4 | MiniApp 写入接入 + conn seam | `infra/db/repos/apps.py`、`infra/apps/{models,service}.py`、`infra/ontology/bindings.py` | P4-3 | L | 行+实体同事务；`entity_ref`；导入 dry-run；同 workspace |
| P4-5 | 实体标签解析 + API + Agent 工具 + SDK | `infra/ontology/labels.py`、`api/routers/{ontology,entities}.py`、`infra/apps/capabilities.py`、工具 | P4-3/4 | M | 独立 `EntityLabelResolver`；公开面不展开；`entity.read/write` 能力位默认关闭 |
| P4-6 | 前端数据基座 + 绑定 UI | `pages/DataCenter/`、`pages/Apps/detail/` | P4-5 | M | 本体/实体/关系/质量；绑定预检 |
| P4-7 | 测试与性能 | `tests/unit/ontology/`、`tests/integration/test_entities_api.py` | P4-1..6 | L | 垂直切片；409/403；1 万行导入；neighbors 走索引 |

### P4 的关键实现点

- **同事务**：给 `LightAppRepo.append_data_row/append_data_rows/update_data_row/delete_data_row/replace_data_rows` 加 `conn=` seam；`AppService` 在一次事务里写行 + 行历史 + data_version + 实体 upsert/binding；禁止后台补偿。
- **一个实体类型一个 source**：`entity_type_sources UNIQUE(workspace_id, type_key)`；第二个 source 返回 `ENTITY_SOURCE_CONFLICT`；projection 写共享属性返回 `ENTITY_READONLY`。
- **`entity_ref`**：值存 `entity_id`；写入校验存在、**同 workspace**、类型/active/merged；读取用独立 `EntityLabelResolver`，公开/guest 不展开，返回不透明 id/本地标签；导出 entity_id；导入校验。
- **key 列变更**：默认拒绝 `ENTITY_KEY_IMMUTABLE`；要求显式 rebind/人工处理。
- **合并**：写 `merged_into`；绑定/关系/别名迁到赢家；别名重复跳过；重复边去重、自环丢弃；读取沿 `merged_into` 解析；写入旧 id 返回 `ENTITY_MERGED`；不批量改 `light_app_rows`。
- **唯一约束/索引**：`entities` key partial unique 只对 `status='active'`（合并/软删后同 key 可重建）；`entity_links` partial unique active + `(workspace_id, src/dst_entity_id, status)` 索引；`entity_aliases` 合并时跳过冲突；`entity_bindings UNIQUE(app_id, table_key, row_id, column_name, binding_kind)` + `(entity_id)` 索引。
- **版本冲突**：`entity_update` 的 `version` 不匹配返回 `ENTITY_VERSION_CONFLICT`。
- **应用行仍是应用字段权威**：Entity 只存共享属性；不做反向迁移/双写。
- **Agent 工具**：`entity_merge/delete` 仅 owner/admin + HITL；`ontology_propose` 只产 draft；发布人工。
- **不做**：`graph_*` 平行表；LLM 抽取/GraphRAG；自动合并。

### P4 验收

```bash
uv run pytest tests/unit/db tests/unit/ontology -q
uv run pytest tests/integration/test_entities_api.py \
  tests/integration/test_apps_api.py -q
uv run pytest tests/unit/i18n -q
cd dashboard && npx tsc -b && npm run lint && npm run test
```

手工（垂直切片）：

- 建 `customer` / `order` 本体；客户台账表为 `source`；订单台账 `entity_ref` 指向客户。
- 新建客户行自动建实体并绑定；重复 key 拒绝；订单引用不存在的客户拒绝；跨 workspace entity_id 拒绝。
- 第二个 source 绑定同类型被拒绝；projection 写共享属性返回 `ENTITY_READONLY`。
- 合并两个客户后，旧 id 读取解析到赢家，写入返回 `ENTITY_MERGED`；关系/绑定迁移正确；旧 key 可以重新建 active 实体。
- `entity_update` 旧 version 返回 `ENTITY_VERSION_CONFLICT`。
- 外部协作者/公开链接看不到实体标签；PII 按角色脱敏；`entity.read/write` 默认关闭。
- 1 万行导入 + 1 万实体 upsert 先记录基线，再定 p95；neighbors 走 dst 索引。

---

## 3.5 P5 — 治理与硬化（候选项，不排期）

- 配额/预算/限流；共享文件单文件/空间限额强制。
- 文件版本历史、文件夹 ACL、导出/导入、Pack 规范。
- Workspace memory 导出/清理策略；数据质量告警。
- 原生 harness 多根挂载 / 多 Memory scope。
- MiniApp 从 `agents/<id>/apps/` 迁到 `shared_workspaces/<id>/shared/apps/`（如确有必要）。
- 跨空间复制/迁移、物理删除工作区。

---

## 4. PR 顺序与并行

### 4.1 PR 序列（修订）

| PR | 内容 | 依赖 | 可独立合并 |
|---|---|---|---|
| PR-00 | Base 收敛：合上游、MiniApp 迁移重编号/桥接、合入 develop | — | ✅（但必须先于 workspace PR） |
| PR-00.5 | 权限模型对齐：上游 user_group vs `workspace_shared`、is_shared 读点复核、CI dashboard job | PR-00 | ✅（但必须先于 P1） |
| PR-01a | M+1 迁移 + repos + `RepoBundle`/`SharedServices` 接线 + 迁移测试 | PR-00.5 | ✅ |
| PR-01b | 新写入路径：personal workspace、用户/Agent/Thread/App/usage/audit 打标 | PR-01a | ✅ |
| PR-02 | Workspace access 内核 + Agent 共享（两层模型）+ 能力枚举 + 路由登记 | PR-01b | ✅ |
| PR-03 | MiniApp ACL 叠加 + `workspace_default_role` + `workspace_admin` + 创建者例外 + 访问申请去除自动 `set_shared` | PR-02 | ✅ |
| PR-04 | Workspace API + 错误码/action registry/i18n | PR-02 | ✅ |
| PR-05 | 前端 Workspace 切换器 + 成员页 + Agent 共享 UI | PR-04 | ✅ |
| PR-06 | M+2 `workspace_files` + `workspace_invites` + WorkspaceFileService | PR-01a + PR-02/03 | ✅ |
| PR-07 | 文件 API + Agent 文件工具 + `workspace.read` 能力位 | PR-06 | ✅ |
| PR-08 | 前端共享文件页 + 邀请 UI + 桌面共享应用 | PR-07 + PR-05 | ✅ |
| PR-09 | 共享 thread 只读 + fork + 读写 helper 拆分 | PR-02 | ✅ |
| PR-10 | memory client 下移 + M+3 主表/FTS + WorkspaceMemoryService + 可选 Memory 索引 | PR-02 | ✅ |
| PR-11 | 记忆 API/工具 + 前端共享会话/记忆页 | PR-09/10 + PR-05 | ✅ |
| PR-12 | M+4 迁移 + 本体 validator | PR-01a | ✅ |
| PR-13 | 实体/绑定 service + MiniApp 写入接入（`conn=` seam） | PR-12 + PR-03 | ✅ |
| PR-14 | 实体标签解析 + 实体 API + Agent 工具 + SDK 能力位 | PR-13 | ✅ |
| PR-15 | 前端数据基座 + 绑定 UI | PR-14 + PR-05 | ✅ |
| PR-16 | 硬化、文档、指标、备份/恢复、导出、host 路径隔离验收 | 全部 | ✅ |

### 4.2 并行建议

```text
后端 A：PR-00 → PR-00.5 → PR-01a → PR-01b → PR-02 → PR-03 → PR-04 → PR-06 → PR-07 → PR-12 → PR-13 → PR-14
后端 B：                          PR-09 → PR-10（P3）                 PR-15 支持
前端：              PR-05（P1） → PR-08（P2） → PR-11（P3） → PR-15（P4）
QA：     每个 PR 的权限矩阵 + 阶段末端到端 + 真机验收
```

- **关键路径**：PR-00 → PR-00.5 → P1 → P2 → P4。
- **P3 可并行开发，但迁移合并顺序固定**：PR-09/10 可在 P1 的 Workspace/Agent 权限完成后启动；`M+3` 的迁移 PR 必须等 `M+2` 合并，不能先合 M+3。
- **前端按 API 契约先行**：PR-05 建立 `WorkspaceContext` 后，P2/P3/P4 页面可以先用 mock/接口草案并行；但 CI dashboard job 必须先到位。
- **迁移 PR 单独合并**：不要和 UI/业务逻辑混在一个 PR；迁移先上，后续 PR 才有稳定 schema；所有迁移 PR 按编号升序合并。
- **每个 PR 从 `develop` 开短分支**，不要把所有 PR 堆在当前 staging 分支；P1–P4 分别走独立的 `release/*` → `main`。

### 4.3 分支与合并

- 当前分支 `feature/shared-workspace-ontology` 只作为 staging/评审分支。
- PR-00 / PR-00.5 完成前，workspace 的 PR 不要对 `develop` 开；如确需并行，stack 在 base 分支上，但合并顺序必须先 base。
- PR 目标 `develop`；发布走 `release/*` → `main`；不 bulk merge `develop` → `main`。
- 每个 PR 前跑定向测试；CI 在 PR-00.5 后跑后端 + dashboard job；本机按 §7.1 的策略执行。

---

## 5. 文件级改动地图

### 5.1 后端

| 层 | 文件 |
|---|---|
| Workspace 域 | `src/octop/infra/workspaces/{__init__,service,access,members,files,memory,wiring,tools}.py` |
| Workspace repo | `src/octop/infra/db/repos/{workspaces,workspace_files,workspace_memory}.py` |
| Ontology 域 | `src/octop/infra/ontology/{__init__,schema,validator,entities,bindings,service,labels,tools}.py` |
| Ontology repo | `src/octop/infra/db/repos/{ontology,entities}.py`；`src/octop/infra/db/repos/apps.py`（行写入 `conn=` seam） |
| 平台共享/用户组 | `src/octop/infra/users/groups.py`、`src/octop/infra/db/repos/resource_group_grants.py`、`src/octop/api/common/agent.py`（`apply_agent_audience`） |
| 权限接入 | `src/octop/api/common/agent.py`、`src/octop/api/common/workspace.py`、`src/octop/api/routers/{workspace,agent_files,experts,apps}.py`、`src/octop/infra/apps/{service,access,tools}.py`、`src/octop/infra/apps/{boards,host_policy,capabilities}.py`、`src/octop/infra/events/{service,worker}.py`、`src/octop/infra/agents/teams/service.py`、`src/octop/infra/agent_mcp/service.py`、`src/octop/infra/bridge/manager.py` |
| 会话 | `src/octop/api/routers/chat/{history,trajectory,turn,ws,routes}.py`、`src/octop/infra/gateway/threads.py` |
| API | `src/octop/api/routers/{workspaces,workspace_files,workspace_invites,entities,ontology}.py`、`src/octop/api/routers/workspace_route_actions.py`、`src/octop/api/routers/agent_route_capabilities.py`、`src/octop/api/routers/app_route_actions.py`（entity-binding 路由） |
| Agent 工具 | `src/octop/infra/apps/tools.py`、`src/octop/infra/workspaces/tools.py`、`src/octop/infra/ontology/tools.py`、`src/octop/infra/agents/settings/tool_catalog.py`、`src/octop/infra/apps/tool_policy.py` |
| 数据库 | `src/octop/infra/db/migrations/M+1_*`、`M+2_*`、`M+3_*`、`M+4_*`、`infra/db/migrate.py`、`src/octop/infra/db/services.py` |
| DI | `src/octop/infra/db/services.py`、`src/octop/infra/server.py`、`src/octop/infra/workspaces/wiring.py` |
| 备份/恢复 | `src/octop/infra/backup/{system_archive,manifest,snapshot}.py` |
| 记忆 | `src/octop/infra/agents/memory/client.py`、`src/octop/api/common/memory_client.py` |
| 用户生命周期 | `src/octop/infra/users/{manager,invites}.py`、`src/octop/infra/auth/ldap/service.py`、`src/octop/cli/commands/init.py`、`src/octop/cli/support/offline_ops.py` |
| Host 路径 | `src/octop/infra/utils/{host_dirs,paths}.py`、`src/octop/infra/agents/workspace/dir.py`、`src/octop/api/routers/filesystem.py` |
| 错误/i18n | `src/octop/infra/errors.py`、`src/octop/i18n/{en,zh}.json` |
| OpenAPI | `src/octop/api/openapi_meta.py` |

### 5.2 前端

| 层 | 文件 |
|---|---|
| Context | `dashboard/src/context/WorkspaceContext.tsx` |
| Pages | `dashboard/src/pages/Workspaces/`、`WorkspaceFiles/`、`DataCenter/` |
| API modules | `dashboard/src/api/modules/{workspaces,workspaceFiles,workspaceInvites,entities,ontology}.ts` |
| 聊天 | `dashboard/src/pages/Chat/`（共享会话只读/fork） |
| MiniApp 桌面 | `dashboard/src/pages/Apps/DesktopGrid.tsx`、`DesktopManageDrawer.tsx` |
| 应用详情 | `dashboard/src/pages/Apps/detail/`（实体绑定） |
| i18n | `dashboard/src/locales/{en,zh}.json` |

### 5.3 测试

| 层 | 文件 |
|---|---|
| 单元 | `tests/unit/workspaces/`、`tests/unit/ontology/`、`tests/unit/db/`、`tests/unit/api/` |
| 集成 | `tests/integration/test_workspaces_api.py`、`test_workspace_files_api.py`、`test_workspace_invites_api.py`、`test_shared_threads.py`、`test_workspace_memory.py`、`test_entities_api.py`、`test_agents_shared.py`、`test_agents_list_scope.py` |
| 前端 | `dashboard/src/**/*.test.ts(x)`（Workspace context、成员页、文件页、邀请页、绑定表单）；CI 跑 `npm run test` |
| i18n | `tests/unit/i18n/` |
| 迁移 | `tests/unit/db/test_db_pool.py`、旧 v52/v31 fixture、迁移连续编号测试 |
| 备份 | `tests/unit/backup/test_system_archive.py` 扩展 |
| 跨平台 | 按 `AGENTS.md §7` 使用 `tmp_path`/`fake_bin_path` |

---

## 6. 测试矩阵

| 类型 | 必测 | 说明 |
|---|---|---|
| 迁移 | base 版本 → M+1/M+2/M+3/M+4；连续执行两次；PG 语法；迁移编号连续 | 单用户数据回填；旧应用 `entity_mode='none'`；旧 v31/v52 水位；**迁移 PR 升序合并** |
| 权限 | 角色矩阵表驱动；403/404；外部协作者/guest；组限制专家；MiniApp 应用默认 view/edit_data | 不测“配置是否正确”，测真实响应；workspace 角色不能绕过 group grant；显式协作者不能超过天花板 |
| Agent | `private/workspace/groups/all`；管理权；viewer 禁聊；团队/共享回归 | 会话/记忆不串；`workspace_shared` 与 `is_shared` 正交 |
| 成员/owner | 最后 owner、admin 权限、移除前转移、归档只读、用户删除 guard | 运行中 Agent 阻止移除；名称冲突；cron/channel 禁用；connector 重绑 |
| MiniApp | `workspace_default_role` view/edit_data；显式协作者在天花板内提升；创建者例外；viewer 只读；宿主 Agent workspace 校验 | 默认 view 下 member 写 403；应用 owner 可改；不能超过天花板；Agent 不在当前空间返回 409 |
| 文件 | 路径逃逸；`If-Match` version 409/428；目录移动；sha256 指纹；backend mock；索引 stale/重建；备份恢复；host picker 拒绝共享根 | Windows/Linux 路径语义；个人空间无文件入口；工具读上限 |
| 邀请 | token hash、过期、次数、角色越权、归档/禁用/guest | 重新邀请 UPSERT |
| 会话 | 私有隔离；共享时写 audience；共享只读；fork；读写 helper 拆分；trajectory/export 403 | 私有 thread workspace_id 为 NULL；空间 admin 不默认读私聊；IM/MCP 线程不共享 |
| 记忆 | Workspace 跨 Agent；Agent 私有；PII；去重；主表+FTS；索引重索引；调用者身份；cron/subagent；归档只读 | 主表是真相；`Memory` 可删可重建；不写 `agents/<id>/memory.sqlite`；v1 无自动注入 |
| 本体/实体 | key 规范化；required/enum；source 唯一；合并；`entity_ref`；同 workspace；PII；标签公开面；version 冲突 | 行+实体同事务回滚；key 不可改；partial unique；neighbors 走索引 |
| 前端 | 切换器/成员页/文件页/邀请页/记忆页/绑定页；`tsc -b`、`npm run lint`、`npm run test`、`npm run build` | 不绕过 `api/`；时间用服务器时区 |
| i18n | 新错误码与 UI key 双端对齐；工具标签 | `uv run pytest tests/unit/i18n -q` |
| 工具/路由 | 工具注册/风险/分类；`WORKSPACE_ROUTE_ACTIONS`；`AGENT_ROUTE_CAPABILITIES`；`APP_ROUTE_ACTIONS`；能力位 | 新路由漏登记即红；旧应用不自动获得新能力 |
| 性能 | 1 万行/实体导入；文件列表分页；邻域 3 跳 | 先记录基线再定 p95 |

---

## 7. 出门条件与验证策略

### 7.1 本机 / CI / 真机

按 2026-11-26 评审决定：

- **本机不跑全量**：推送前跑 `make precommit-backend`（PR-00.5 新增：后端 format/lint/typecheck/test-affected）+ 前端 `npx tsc -b && npm run lint && npm run test`；不跑 `make all`、不跑 dashboard build。
- **本机跳过 pre-commit**：提交用 `SKIP_PRECOMMIT=1 git commit ...`；dashboard build 交给 CI dashboard job。
- **CI 是唯一全量门槛，但当前 CI 没有前端 job**：`.github/workflows/ci.yml` 只跑后端 lint/typecheck/test。PR-00.5 必须增加 dashboard job（`tsc -b`、`npm run lint`、`npm run test`、`npm run build`）；在补上之前，含 `dashboard/` 的 PR 不允许 skip pre-commit。
- **真机实测是合并门槛**：每期至少两用户/两角色手工验收 + 迁移实测；反馈必须回来并修复。
- 不能拿本机定向测试当合并依据；CI/真机未通过的阶段不能标完成。
- PostgreSQL 不在 CI 服务里：PG 迁移/行为需要在真机或专用环境单独跑，并作为独立出门项。

分阶段命令：

```bash
# 公共：推送前本机门禁（不含 dashboard build）
make precommit-backend
# 公共：迁移 PR 合并顺序检查
uv run pytest tests/unit/db/test_db_pool.py tests/unit/db/test_migrate_discovery.py -q

# P1
uv run pytest tests/unit/db tests/unit/workspaces -q
uv run pytest tests/integration/test_workspaces_api.py \
  tests/integration/test_agents_shared.py \
  tests/integration/test_agents_list_scope.py -q
uv run pytest tests/unit/i18n -q
cd dashboard && npx tsc -b && npm run lint && npm run test

# P2
uv run pytest tests/unit/workspaces tests/unit/db -q
uv run pytest tests/integration/test_workspace_files_api.py \
  tests/integration/test_workspace_invites_api.py \
  tests/integration/test_apps_api.py -q
uv run pytest tests/unit/i18n -q
cd dashboard && npx tsc -b && npm run lint && npm run test

# P3
uv run pytest tests/integration/test_shared_threads.py \
  tests/integration/test_workspace_memory.py -q
uv run pytest tests/unit/i18n -q

# P4
uv run pytest tests/unit/db tests/unit/ontology -q
uv run pytest tests/integration/test_entities_api.py \
  tests/integration/test_apps_api.py -q
uv run pytest tests/unit/i18n -q
cd dashboard && npx tsc -b && npm run lint && npm run test
```

附加：

- PR-00.5 先确认 CI 有 dashboard job；没有则含 `dashboard/` 的 PR 不 skip pre-commit；
- 迁移在 base 版本 fixture 上连续跑两次结果一致；
- SQLite + PostgreSQL 都跑（CI 或真机）；PG 不在 CI 服务里，需单独记录；
- `/api/docs` 手工检查新 tag/summary/response model；
- 新 UI 在真机上走一遍两用户流程；
- 没有新增 route-local ACL；action registry 测试通过；
- 组限制专家、文件路径、线程写操作、host 路径的 403 行为测试通过。

### 7.2 回滚

- **迁移是 additive**：代码回退后新列/新表保留但不用；不回滚 DDL。
- **P1 回滚**：团队空间归档；个人空间与旧字段不影响单用户；平台层 `is_shared` + group grant 保持；`workspace_shared` 列保留但不读。
- **P2 回滚**：停用共享文件/邀请 API/UI；`workspace_files`/`workspace_invites` 保留；`shared_workspaces/` 保留但不暴露。
- **P3 回滚**：停用共享会话/记忆 UI；Workspace memory 主表保留；Memory 索引可删；不改 Agent memory。
- **P4 回滚**：旧应用 `entity_mode='none'`；实体表保留；不删除 MiniApp 行。
- **数据备份**：每期上线前做 control DB（含 Workspace memory 主表）+ `shared_workspaces/` 备份；`memory.sqlite` 索引可重建，可选快照；P5 再做正式导出。

---

## 8. 风险与观测

| 风险 | 触发信号 | 缓解 |
|---|---|---|
| Base 分支未合入 | PR 无法对 develop 开；迁移撞号 | PR-00 硬门槛；每期迁移 PR 前重查 upstream |
| 上游用户组撞车 | 组限制专家被放大；`visibility` 字段冲突 | PR-00.5 权限模型对齐；`workspace_shared` 与 `is_shared`+group grant 正交；组限制专家回归 |
| 前端门禁缺失 | dashboard 构建/类型/格式/单测坏了仍合并 | PR-00.5 加 CI dashboard job；含 `dashboard/` 的 PR 不 skip |
| 权限回归 | 403 测试漏、越权报告 | 单内核 + action registry + Agent 能力枚举/路由登记 + 阶段权限评审 + 真机验收 |
| 迁移失败 | 启动失败、版本断言红 | additive + 幂等 helper + v52/v31 fixture + PG 测试；迁移升序合并 |
| 共享根误删/备份遗漏 | 文件丢失、备份缺目录 | 独立 `shared_workspaces/` 根；host denylist；备份/恢复测试；禁止 `ws_` agent id |
| 共享文件并发/泄露 | 409 频繁、敏感文件进 shared | version If-Match、路径策略、审计、工具读上限、目录 ACL（P5） |
| Workspace memory 污染 | 跨 Agent 错误事实 | 主表来源/作者/置信度、审查/清理、去重、Agent memory 隔离 |
| Memory 索引与主表不一致 | atom 有、entry 无/反之 | 主表是唯一真相；`atom_id IS NULL` 重索引；索引可删可重建 |
| 线程越权 | 成员改名/删除/导出别人的共享会话 | `_require_thread_read` / `_require_thread_write` 拆分；trajectory/export creator-only；写操作 403 测试 |
| Host 路径旁路 | 共享根被 filesystem picker 浏览/改名；删 Agent 误删共享根 | `host_dirs` / `_safe_agent_dir` denylist；`workspace_dir` 校验；测试 |
| 备份恢复丢成员 | `workspace_members` 未 remap，旧用户被删后空间无成员 | `_OWNERSHIP_TABLES` 加 `workspace_members`；个人空间/三张表 `workspace_id` remap；UPSERT 合并 |
| Entity 双写 | 行/实体不一致 | 一个 source；`conn=` 同事务；数据质量页 |
| 远程 backend | 文件 404/索引不一致 | 只走 WorkspaceFileService；索引重建；backend mock 测试 |
| Windows 路径 | 文件测试红 | POSIX 相对路径 + `tmp_path`；CI 双平台；大小写重复索引 |
| 性能 | 导入/查询慢 | 分批、limit、索引；先记录基线；neighbors 走 dst 索引 |

观测指标：

- Workspace 成员/Agent/文件数；文件写入冲突率；邀请接受率。
- Workspace memory 写入/清理量；`atom_id IS NULL` 待重索引数；FTS/语义检索命中率。
- Entity 导入失败率、source 冲突、断链、重复候选。
- 每期上线后看 `audit_log` 与错误码分布；P5 再做面板。

---

## 9. 决策门槛

| 阶段 | 已确认决策 | 未确认时的默认 |
|---|---|---|
| 全局 | 个人空间为系统 workspace；owner 由 members 决定；共享根 `shared_workspaces/`；本机不跑全量、提交用 `SKIP_PRECOMMIT`，但推送前跑 `make precommit-backend`；PR-00.5 权限模型对齐 | 按本文执行；若改，先改设计稿与测试 |
| P1 | 角色四档；workspace 角色天花板；应用创建者例外；MiniApp `workspace_default_role` 默认 view、可设 edit_data；显式协作者只能在天花板内调整；空间 admin 不碰 terminal/User memory；普通内容 member 可写、角色文件仅创建者/admin；`workspace_shared` 与 `is_shared`+group grant 正交 | 按设计稿推荐执行；若改，先改设计稿 |
| P2 | 邀请在 P2；共享根本地 backend；文件 If-Match version 428/409；备份覆盖共享根 + memory；个人空间无文件入口；host denylist | 远程 backend 后置；文件夹 ACL P5 |
| P3 | 共享会话只读；读/写 helper 拆分；`workspace_memory_entries` 主表 + FTS；`Memory` 可选索引；团队空间生效；v1 无自动注入 | 若改，先改设计稿与迁移 |
| P4 | 实体单 source；`conn=` 同事务；独立 `EntityLabelResolver`；key 不可改；`entity_links`/`entities` partial unique；同 workspace entity_ref | 关系表 + 一类型一 source；GraphRAG 后置 |

---

## 10. 第一批执行清单（PR-00 后照做）

1. 完成 PR-00：base 合上游、重编号/桥接、合入 develop；记录 `M`。
2. 完成 PR-00.5：复核上游 `user_group`/`GroupAccess`；确认 `workspace_shared` 与 `is_shared`+group grant 正交；给 CI 加 dashboard job；新增 `make precommit-backend`。
3. `git switch` 新的 `feature/workspace-schema` 分支；确认工作树干净。
4. 跑 §1.4 的定向基线测试。
5. 写 `M+1_workspaces.sql` + `.pg.sql`：workspaces/members、列、索引、个人空间 + owner 成员行、回填；`created_by_user_id`、无 `owner_user_id`、`workspace_shared` 默认 0；**不动 `is_shared` + group grant**。
6. 加 `migrate.py::_ensure_workspace_schema`（每次启动补个人空间）；加 v52 fixture 迁移测试；`test_db_pool.py` 全部断言改 M+1。
7. 写 `infra/db/repos/workspaces.py`；接 `RepoBundle`/`SharedServices`；单测个人空间幂等创建。
8. 写 `infra/workspaces/{wiring,service,access,members}.py`；角色矩阵单测；先不接路由。
9. 接新写入路径：UserManager/邀请/LDAP/SSO/CLI `user add`/`octop init`；AgentManager.create；ThreadRegistry 四处 insert（thread.workspace_id 保持 NULL）；AppService.create；usage/audit。
10. 接 `api/common/agent.py` 的 Agent 共享两层模型、`AgentCapability` + `agent_route_capabilities`、viewer 对话、文件路径分类；覆盖 `api/routers/workspace.py`、`agent_files.py`；同时加 `shared_workspaces/` host denylist 与 `ws_` agent id ban；跑共享/团队/单用户/组限制回归。
11. 接 `infra/apps/service.py` 的 `access_role`/`permission_for` 叠加 + 创建者例外 + `workspace_admin` + `workspace_default_role`；应用创建校验宿主 Agent workspace；删除访问申请里的自动 `set_shared(True)`；跑应用 ACL 行为测试。
12. 写 `/api/workspaces` + 成员 API + action registry + 错误码/i18n；OpenAPI 检查。
13. 写前端 `WorkspaceContext` + 切换器 + 成员页 + Agent 共享 UI；`npx tsc -b && npm run lint && npm run test`。
14. 两用户真机验收；CI 全量（后端 + dashboard job）绿；开 PR-01a/01b。
15. P1 合并后再开 P2 的 M+2；不要提前改 `shared_workspaces/` 或 `agents/<id>/` 布局。

---

## 11. Definition of Done（修订版）

- CI `make all` + dashboard job 全绿（本机不跑全量、提交用 `SKIP_PRECOMMIT`、推送前跑 `make precommit-backend` 是本机策略，不是合并门槛的替代）；
- 真机两用户/两角色验收 + 迁移实测反馈已回来并修复；
- 迁移从 base 版本连续跑两次一致；SQLite/PG 都通过；迁移 PR 按编号升序合并；
- 权限矩阵行为测试覆盖 403/404；没有 route-local ACL；组限制专家回归通过；
- 单用户所有原有流程回归通过；`is_shared` + group grant、团队/共享专家行为不变；
- Agent 共享两层模型落地；`workspace_shared` 与 `is_shared` 不互相覆盖；
- MiniApp 应用级 `workspace_default_role` 落地（默认 view，可设 edit_data）；显式协作者可在天花板内提升；
- 文件路径分类覆盖 `workspace.py`/`agent_files.py`；`shared_workspaces/` 不在 host picker 范围；
- 共享文件/记忆/实体的新增路径有审计与错误码；i18n 双端对齐；
- 共享根能被 `system_archive` 备份/恢复；Workspace memory 主表随 control DB 备份，`Memory` 索引可重建；恢复 remap 成员/个人空间/workspace_id；
- `/api/docs` 新路由可读；`tsc -b` / `npm run lint` / `npm run test` / `npm run build` 通过；
- 文档更新：设计稿 §10 状态、`docs/api.md`、`AGENTS.md`、产品架构边界、本计划勾选；
- 没有遗留 TODO、temporary flag、未使用代码；新增模块边界符合 `AGENTS.md §5`。

---

## 附录 A：依赖图

```text
PR-00 base 收敛
  └─► PR-00.5 权限模型对齐 + CI dashboard job
        └─► M+1 Workspace schema/repo ──► 写入路径 ──► access/Agent 共享 ──► MiniApp ACL ──► API ──► 前端切换器
              │
              ├──► M+2 workspace_files + workspace_invites ──► WorkspaceFileService ──► 文件 API/工具/邀请 ──► 前端文件页
              │
              ├──► 共享 thread 只读 + 读写 helper 拆分 ──► fork ──► 前端共享会话
              │
              ├──► M+3 memory 主表/FTS ──► WorkspaceMemoryService ──► 记忆 API/工具 ──► 前端记忆页
              │
              └──► M+4 Entity Center ──► 本体 validator ──► 实体/绑定 ──► API/标签/工具 ──► 数据基座页
```

关键路径：`PR-00 → PR-00.5 → M+1 → M+2 → M+4`；P3 两条流可在 M+1 后并行开发，但迁移必须按编号升序合并。

## 附录 B：阶段完成勾选

- [ ] PR-00 base 收敛 + 迁移重编号/桥接 + develop
- [ ] PR-00.5 上游用户组对齐 + `workspace_shared` 模型 + CI dashboard job
- [ ] P1-1 M+1 迁移 + repo + DI + 回填 + 幂等测试
- [ ] P1-2 个人空间生命周期（API/邀请/SSO/LDAP/CLI/init + 删除 guard）
- [ ] P1-3 新写入路径打标（thread 受众语义）
- [x] P1-4 Access 内核 + Agent 共享 + 能力枚举/路由登记 + viewer 禁聊 + 路径分类
- [ ] P1-5 MiniApp ACL 叠加 + `workspace_default_role` + 创建者例外 + 移除自动 set_shared
- [ ] P1-6 Workspace API + 错误码/action registry/i18n
- [ ] P1-7 前端切换器/成员页/Agent 共享 UI
- [ ] P1-8 两用户 + 组限制专家 + CI + 真机验收
- [ ] P1-9 文档与 CLI（可选）
- [ ] P1-10 Host 路径隔离
- [x] P2-1 M+2 workspace_files + workspace_invites
- [x] P2-2 WorkspaceFileService + 索引重建
- [x] P2-3 文件 API（version If-Match）
- [x] P2-4 Agent 文件工具 + 调用者身份 + 读上限
- [x] P2-5 应用访问解耦 + 同空间 handover
- [x] P2-6 邀请 API/UI
- [x] P2-7 前端共享文件页
- [x] P2-8 备份/恢复共享根
- [x] P2-9 并发/路径/ACL/备份/host 验收
- [x] P2-10 `workspace.read` 能力位
- [x] P2-11 共享根 host 隔离验收
- [x] P3-1 共享 thread 只读 + fork + 读写 helper 拆分
- [x] P3-2 共享/取消共享 API
- [x] P3-3 memory client 下移
- [x] P3-4 M+3 主表/FTS + WorkspaceMemoryService + 可选 Memory 索引/重索引
- [x] P3-5 记忆 API/工具
- [x] P3-6 前端共享会话 + 记忆页
- [x] P3-7 记忆隔离/PII/归档/备份验收
- [x] P4-1 056 Entity Center + partial unique entities/links + 索引
- [x] P4-2 本体 schema/validator
- [x] P4-3 实体/绑定 service + 同 workspace + version conflict
- [x] P4-4 MiniApp 写入接入 + `conn=` 同事务
- [x] P4-5 实体标签解析 + API/工具/SDK 能力位
- [x] P4-6 前端数据基座 + 绑定 UI
- [x] P4-7 客户/订单垂直切片 + 性能验收（1 万行基线：2.57s，0.26 ms/row）
- [ ] P5 治理与硬化（另排期）
