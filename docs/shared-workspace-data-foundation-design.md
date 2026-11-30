# 多用户共享工作区 · MiniApp · 数据基座/本体规则（设计）

> 状态：**设计已评审收敛，未实现**。2026-11-26 评审修订已并入正文；开工前以 §11.2 决策记录与 §12 约束为准。
> 日期：2026-11-26
> 分支：`feature/shared-workspace-ontology`（从 `feature/miniapp-ai-native` @ `52800c44` fork）
> 基线：schema **v52**；MiniApp 现状以 [miniapp-overview.md](./miniapp-overview.md) 为准。
> 实施计划：[shared-workspace-implementation-plan.md](./shared-workspace-implementation-plan.md)（阶段拆解、PR 顺序、验收清单）。
> 相关：[miniapp-product-plan.md](./miniapp-product-plan.md)、[miniapp-identity-access-plan.md](./miniapp-identity-access-plan.md)、[knowledge-graph-ontology-agent-plan.html](./knowledge-graph-ontology-agent-plan.html)、[event-model.md](./event-model.md)。
>
> **2026-11-26 评审修订（以此为准）**：
> - 共享内容根从 `workspaces/<id>/shared/` 改为 `~/.octop/shared_workspaces/<workspace_id>/shared/`；禁止 agent id 以 `ws_` 开头。
> - 个人空间是系统维护的真实 `workspaces` 行（`ws_u<user_id>`）；协作类能力（共享文件 / 共享会话 / Workspace memory）只对团队空间开放。
> - `workspaces.owner_user_id` 移除，改为 `created_by_user_id`（仅审计）；owner 只由 `workspace_members.role='owner'` 决定。
> - P2 增加 `workspace_invites`；P3 Workspace memory 增加 `workspace_memory_entries` 控制面主表（`Memory` 只是可选语义索引），因此 P3 有控制面迁移。
> - P4 行写入与实体 upsert 共用 `conn` 事务；`entity_ref` 使用独立标签解析器；key 列默认不可改。
> - 迁移编号在 base 合入 `develop` 前均为暂定；本机不跑全量、跳过 pre-commit，合并以 CI 全量 + 真机实测为准。
>
> **2026-11-26 二次评审修订（PR-00 后必须执行，P1 开工前生效）**：
> - `upstream/develop` 已包含 `user_group` / `user_group_member` / `resource_group_grant` 与专家分组可见性（迁移 `023_user_groups` / `024_user_group_profile` 及 `infra/users/groups.py` 的 `GroupAccess`）。本文 §1.1 的“没有用户组”只描述当前 fork；PR-00 合并后，平台层受众由 `is_shared` + `resource_group_grant(RESOURCE_EXPERT)` 决定。
> - Agent 共享改为**平台层 + 工作区层两个正交维度**：平台层继续用 `is_shared` + group grant（API `visibility=owner|all|groups` 不改名），工作区层新增 `agents.workspace_shared`。不再新增单一 `agents.visibility` 枚举，避免与上游 API 字段撞名，也避免把组限制专家误放大成全实例（详见 §3.3）。
> - `threads.workspace_id` 表示**共享会话的受众**，不是托管 Agent 的 `workspace_id`；私有 thread 为 NULL，只在共享时写入；共享读与写操作必须拆成两个权限检查（详见 §3.5）。
> - 共享文件并发控制统一用 `workspace_files.version` 做 `If-Match`；`sha256` 只做内容指纹与 stale 检测（详见 §3.4、§7.2）。
> - `shared_workspaces/` 必须加入 host filesystem picker 与 Agent 目录删除的拒绝路径；`workspace_dir` 不得落在共享根下（详见 §3.4）。
> - `entities` 的 key 唯一约束改为只对 `status='active'` 生效，并补 `entity_links` / `entity_bindings` 查询索引（详见 §6.3、§7.3）。
> - CI 当前不构建前端；P1 前必须补 dashboard job，否则含 `dashboard/` 的 PR 不得跳过 pre-commit（详见 §10.7、§12.6）。
>
> 旧的 2026-11-26 决策仍然有效：共享 workspace 采用"共享内容根 + 隔离运行时根"；记忆分 Workspace memory / Agent memory / User memory 三层；不把 `agents/<id>/` 扁平合并，也不合并 `memory.sqlite`。详见 §3.4、§3.6、§11.2。

---

## 0. 结论摘要

一句话：**把今天"每个用户各自拥有 Agent、应用靠逐项分享"的模型，升级为"Workspace（协作空间）作为一等共享边界；MiniApp 是成员日常使用的主界面；Entity Center 在工作区级提供跨应用的主数据与本体规则"。**

三条主线不能同时开写，顺序必须是：

```text
PR-00 Base 收敛 → PR-00.5 权限模型对齐（上游 user_group ↔ workspace 共享；CI 前端门禁）
  → P1 Workspace 内核（成员/角色/归属/迁移）
    → P2 共享文件树与 MiniApp（shared root + workspace_files）
      → P3 共享会话与共享记忆（先只读会话；workspace memory）
        → P4 数据基座 / Entity Center（本体 + 实体 + 跨应用引用）
          → P5 治理、配额、导入导出、硬化
```

| 维度 | 设计结论 |
|---|---|
| Workspace 定位 | 多用户协作边界，**不是多租户**；平台管理员仍可见全部；单实例产品 |
| 个人兼容 | 每个 `users.kind='member'` 自动拥有一个真实的 `kind='personal'` workspace（`ws_u<user_id>`，含 owner 成员行）；现有 Agent/应用/会话全部回填，单用户行为不变 |
| Agent 共享 | **两个正交维度**：平台层 `is_shared` + `resource_group_grant(RESOURCE_EXPERT)`（owner/all/groups）；工作区层 `agents.workspace_shared`（仅团队空间）。不新增单一 `visibility` 枚举 |
| 资源归属 | `agents.workspace_id`、`light_apps.workspace_id`、`threads.workspace_id`；**共享内容根与 Agent 私有根分离**；`threads.workspace_id` 是共享 thread 的受众，私有为 NULL |
| Owner 模型 | `workspaces.created_by_user_id` 仅做审计；owner 由 `workspace_members.role='owner'` 决定，最后一个 active owner 不可降级/移除 |
| MiniApp 权限 | 工作区天花板 + 应用级 `light_apps.workspace_default_role`（view/edit_data，默认 view）+ 显式协作者；显式协作者可在天花板内提升；`edit_structure` 仅 app owner/空间 owner-admin |
| 共享文件树 | `~/.octop/shared_workspaces/<workspace_id>/shared/` 是同空间成员与该空间 Agent 的共享内容根；`agents/<agent_id>/` 保留为 Agent 私有/SOUL/skills/运行时，**不扁平合并** |
| 共享记忆 | 三层：**Workspace memory**（控制面 `workspace_memory_entries` 主表 + 可选 `Memory` 语义索引，仅团队空间）+ **Agent memory**（`agent_id` 命名空间，Agent 私有）+ **User memory**（`MEMORY.md`/`USER.md` owner-only）；不做 per-user 记忆 |
| 运行时隔离 | `sessions`、checkpoints、`.octop/auth`、缓存、进程状态**不共享**；共享的是内容面，不是运行时面 |
| 角色 | `owner / admin / member / viewer` 四档；应用数据继续用 MiniApp 现有 ACL 细化 |
| 权限叠加 | 平台管理员 > Workspace 角色 > 资源 ACL > 默认拒绝；**Workspace 角色是成员的天花板**，外部协作者不受天花板约束 |
| 共享会话 | P3 先做**只读共享 + fork**；同一 thread 多用户发言放 P3b，需先解决 session key、发言者身份、HITL 与限流 |
| 数据基座 | 工作区级本体（类型/属性/关系/约束）+ 实体/别名/关系/绑定；**一个实体类型只有一个 source 应用**；不引入图数据库、不做 OWL/GraphRAG |
| 权威模型 | Entity Center 是"身份与共享属性的主数据"；应用行仍是应用自身字段的权威源；二者不双写同一属性 |
| 迁移 | 先完成 base 收敛（PR-00，含 MiniApp 迁移重编号与旧 v31/v52 桥接），再新增 `M+1_workspaces`、`M+2_workspace_files_invites`、`M+3_workspace_memory`、`M+4_entity_center`；编号在 base 合并前均为暂定；只做 additive migration；`migrate.py` 幂等修复；`test_db_pool.py` 断言随版本更新 |

**本分支第一阶段只交付本文**，不改代码。评审通过后再按 §10 开工。

> 评审重点：§3.2 角色矩阵、§3.3 Agent 共享两维模型、§3.4 共享文件树与私有根、§3.5 共享会话读写拆分、§3.6 三层记忆、§6.1 实体权威模型、§11.2 决策记录、§12 关键设计约束。

---

## 1. 现状与问题

### 1.1 今天的事实（以代码为准）

| 主题 | 事实 | 位置 |
|---|---|---|
| 平台用户（当前 fork） | `users` 有 `role`（平台角色模板）与 `permissions`（模块权限）；**当前 fork 没有用户组/团队空间表** | `infra/db/migrations/001_initial.sql:16`、`infra/users/permissions.py` |
| 平台用户（PR-00 后） | `upstream/develop` 已有 `user_group` / `user_group_member` / `resource_group_grant`；资源/专家可按用户组收窄 | `upstream/develop:src/octop/infra/db/migrations/023_user_groups.sql`、`upstream/develop:src/octop/infra/users/groups.py:94` |
| Agent 归属（当前 fork） | `agents.user_id` 是创建者；`is_shared=1` 表示全实例可访问；管理动作仍只认 owner | `001_initial.sql:30`、`005_shared_experts_sso_knowledge.sql:2`、`api/common/agent.py:18` |
| Agent 可见（PR-00 后） | `is_shared=1` 之上还有 `resource_group_grant(RESOURCE_EXPERT)`；`expert_visible_to()` 才是平台层可见性判定；无 grant 才等于全实例 | `upstream/develop:src/octop/infra/users/groups.py`、`upstream/develop:src/octop/api/common/agent.py:84` |
| Agent 可见（当前 fork） | 非 owner 只能通过 `is_shared` 使用；`assert_agent_access_row` 只判断 owner / shared / admin | `api/common/agent.py:26` |
| Agent 工作区 | 文件目录按 `agent_id` 隔离；读写走 `BackendWorkspace`；`workspace_dir` 是 Agent 配置，不是协作边界 | `agents/manager.py:1514`、`AGENTS.md §7` |
| Agent 文件权限 | 文件 API 使用 `require_agent_row`（shared 可读）；写/强记忆/用户画像等使用 owner-only；`read_file`/`download` 没有系统路径分类 | `api/common/workspace.py:37`、`api/routers/workspace.py:344`、`api/routers/agent_files.py:89` |
| 会话 | `threads` 按 `user_id` 归属；dashboard session key 含 user id；历史接口硬校验 `row.user_id == effective_uid` | `001_initial.sql:133`、`gateway/threads.py:87`、`api/routers/chat/history.py:85` |
| 记忆 | octop-harness 的 Memory 命名空间是 `_memory_namespace(agent_id)`；同一 Agent 的使用者共享 **Agent memory**；没有 Workspace memory 层 | `agents/manager.py:185` |
| MiniApp 归属 | `light_apps.agent_id` + `owner_user_id`；应用挂在 Agent 工作区下 | `025_light_apps.sql:5` |
| MiniApp ACL | `light_app_collaborators` 五档角色；`authorize()` 是单一判定内核；`permission_for()` 负责解析角色 | `infra/apps/access.py:162`、`infra/apps/service.py:1254` |
| MiniApp 列表 | owner + 显式协作者 + Agent owner 只读兜底；没有"工作区成员"维度 | `infra/apps/service.py:1364` |
| MiniApp 数据 | `light_app_tables.schema_json`；`rules_json` 已有状态机 + 收件箱触发器 | `028_light_app_rows.sql:10`、`034_light_app_table_rules.sql:4`、`service.py:2724` |
| 引用列 | `reference` 只能引用**同一应用内**的表；值存目标行 `row_id`；无跨应用引用 | `infra/apps/models.py:291`、`service.py:2970`、`miniapp-overview.md:131` |
| 本体/图谱 | 只有设计稿，没有 `graph_*` / `entity_*` 代码 | `docs/knowledge-graph-ontology-agent-plan.html` |
| 产品边界 | 产品架构明确写着"团队不共享工作区" | `docs/octop-product-architecture.html:845` |

### 1.2 真正的问题

1. **共享粒度是"资源"而不是"边界"**：共享一个 Agent 要逐个用户/用户组设置；`is_shared` + group grant 仍无法表达"这个团队共享、其他团队看不到"的工作区边界。
2. **共享 Agent 已经共享 Agent 私有文件与 Agent memory，却没有角色**：今天 shared Agent 的成员可以读文件、聊天，但不能按角色写；owner-only 与全实例可见之间没有中间态。
3. **会话没有共享语义**：`threads.user_id` 与 session key 都把会话锁在单用户；团队无法共读同一段对话。
4. **应用数据是孤岛**：`reference` 只能应用内；"客户"在客户台账和订单台账里是两份互不相干的数据，没有主数据与跨应用引用。
5. **没有本体层**：`schema_json` 只描述列，不描述"客户/订单/商品"这类业务对象、关系与约束；Agent 每建一个应用都重新发明字段。
6. **未来会越改越贵**：以上四件事分别改 `agents`、`threads`、`light_apps`、`light_app_tables`；如果先做应用级共享再补工作区，会把 ACL 写进 86 条应用路由，迁移成本翻倍。

> 这意味着产品架构里"团队不共享工作区"（`docs/octop-product-architecture.html:845`）的边界要更新为：**团队可以共享 Workspace，但成员仍不能被嵌套为团队，多租户仍不做**。这是一次产品口径变更，需要同步到销售/方案文档。

### 1.3 目标

- 用户能在同一个 **Workspace** 内共享 Agent、**共享文件树**、MiniApp、会话、**共享记忆**与数据。
- 共享有明确角色；成员能按角色使用，而不是只能 owner 操作。
- 工作区级 **Entity Center** 让不同 MiniApp 对同一业务对象说同一种语言，并在写入时执行本体规则。
- 单用户/个人空间行为与今天完全一致；现有数据无损迁移。
- 保持单进程、SQLite/PostgreSQL 双栈、无外部队列。

### 1.4 非目标（明确不做）

| 非目标 | 原因 |
|---|---|
| 多租户 SaaS 隔离 | Workspace 是协作边界，不是租户安全边界；平台管理员可见全部 |
| 公开加入工作区 / 工作区市场 | v1 只支持管理员添加已有用户 + 邀请链接；不做公开发现 |
| 共享运行时状态 | `sessions`、checkpoints、`.octop/auth`、缓存、进程状态不放进共享树；否则会串会话/串凭据 |
| 同一 Agent 内 per-user 私有记忆 | 需要 octop-harness 的 Memory 命名空间/检索扩展；v1 明确共享的是 Workspace memory，不是 per-user 私有记忆 |
| 同一 thread 多用户实时发言 | P3b 单独做；v1 先只读共享 + fork，避免 session/并发/HITL 一次性大改 |
| 跨实例工作区联邦 | 单实例产品；需要时走 Bridge/导出，不在本设计内 |
| 图数据库 / OWL 推理 / GraphRAG | 先用 SQLite/PG 关系表 + 递归 CTE；知识图谱抽取后置 |
| 用 Entity Center 替换 MiniApp 行数据 | 应用行仍是应用自有字段的权威源；Entity Center 只管身份与共享属性 |
| 工作区内嵌套团队/子工作区 | 团队 Agent 仍按现有模型；成员不能被嵌套为团队 |
| 任意服务端 JS / 工作区级 workflow runner | 不改变 MiniApp 的零后端定位 |

---

## 2. 核心模型

### 2.1 五个概念

| 概念 | 定义 | 生命周期 |
|---|---|---|
| **Workspace（协作空间）** | 多用户共享边界；成员、角色、Agent、MiniApp、会话、共享文件树、共享记忆、数据基座都挂在它下面。个人空间是系统维护的兼容作用域，不具备协作能力 | 长期；个人空间随用户存在 |
| **Workspace 共享内容根** | `~/.octop/shared_workspaces/<workspace_id>/shared/`：团队空间成员与所有 Agent 共享的文件/知识内容；与 Agent 私有根分离 | 长期；随 Workspace 归档 |
| **Agent** | 可执行角色；属于一个 Workspace；有一个按 Agent 隔离的私有文件工作区（`workspace_dir`） | 长期；可启停/重载 |
| **MiniApp** | 结构化数据 + 单文件 HTML；属于一个 Workspace，由某个 Agent 托管 | 产品级；可交接 |
| **Entity Center（数据基座）** | Workspace 级的本体 + 实体/关系/绑定；给 MiniApp 和 Agent 提供主数据与规则 | 长期；版本化 |

> 术语区分：本文的 **Workspace** 是新的协作空间；**Workspace 共享内容根**是其中的 `shared/` 子树；现有 **Agent 工作区**（`workspace_dir`）是 Agent 私有目录。三者不是同一个东西。代码里新字段统一用 `workspace_id`，配置文件里的 `workspace_dir` 不改名。

### 2.2 归属关系

```text
Workspace (workspace_id)
├── workspace_members          成员 + 角色（个人空间仅一条 owner 行）
├── shared_workspaces/<workspace_id>/shared/
│   ├── files/                 团队文件
│   ├── knowledge/             团队知识/资料
│   └── apps/                  可选：MiniApp HTML/assets 迁移目标（P5）
├── shared_workspaces/<workspace_id>/memory/
│                              Workspace memory（控制面主表 + 可选 Memory 索引，仅团队空间）
├── agents                     每个 Agent 有 workspace_id / workspace_shared + 平台层受众
│   ├── Agent 私有根           SOUL.md、skills、.octop、sessions、auth、Agent memory
│   ├── threads                 private | workspace
│   └── light_apps              Workspace 应用；agent_id 只表示托管者
└── Entity Center
    ├── ontologies              版本化本体
    ├── entities                实体（主数据）
    ├── entity_aliases          别名
    ├── entity_links            实体关系
    ├── entity_type_sources     每个实体类型的唯一 source 应用
    └── entity_bindings         MiniApp 行/字段 → 实体
```

> 共享文件树不是 `agents/<agent_id>/` 的并集。`shared/` 是显式根；Agent 私有根仍然按 Agent 隔离，运行时状态不进入共享树。

### 2.3 与现有概念的关系

| 现有概念 | 变化 |
|---|---|
| 平台用户 / 平台角色 | 不变；平台管理员仍是最高权限 |
| `user_group` / `resource_group_grant` | PR-00 后保留；平台层资源/专家按组收窄。Workspace 角色是新的协作维度，不能用它绕过或改写 group grant |
| `workspaces.created_by_user_id` | 新增；仅记录创建者用于审计，不参与授权、不做 `ON DELETE CASCADE`；owner 由 `workspace_members` 决定 |
| `agents.user_id` | 保留为"创建者/负责人"，用于审计与兼容；**管理权改为创建者 + 空间 owner/admin；使用范围由 `workspace_shared` + 平台层受众共同决定** |
| `agents.is_shared` | 保留为平台层共享开关；实际受众仍由 `resource_group_grant(RESOURCE_EXPERT)` 收窄；**不再与工作区共享做双向同步** |
| `agents.workspace_shared` | 新增；工作区层共享开关，仅团队空间有效；与 `is_shared` 正交（详见 §3.3） |
| `light_apps.owner_user_id` | 保留为创建者；Workspace 管理员获得管理权；外部协作者仍按 app ACL |
| `light_apps.agent_id` | 保留为托管 Agent；应用不再因 Agent 交接而失去 Workspace 归属 |
| `threads.user_id` | 保留为创建者；`threads.visibility='workspace'` 时同空间成员可读（读/写权限拆分见 §3.5） |
| `sessions` / session key | P3a 不改；P3b 多用户发言时再引入 room session |
| `agents.config_json.workspace_dir` | 保留为 **Agent 私有根**；新增 Workspace 共享内容根（`shared_workspaces/<id>/shared/`）作为独立文件服务/挂载，不替换 `workspace_dir` |
| `octop-memory` | Agent memory 继续 `agent_id` 命名空间；新增 Workspace memory（控制面 `workspace_memory_entries` 主表 + 可选 `Memory` 语义索引，仅团队空间）作为独立记忆层；**不合并 `memory.sqlite`** |
| `MEMORY.md` / `USER.md` | 仍 owner-only；不并入 Workspace memory |
| `light_app_collaborators` | 不变；Workspace 角色提供天花板，应用 `workspace_default_role` 提供默认，显式协作者可在天花板内调整（见 §3.2、§4.2） |
| `users.kind='guest'` | 仍是 app-scoped 参与者，**不能成为 Workspace 成员** |
| 知识库 / 技能包 / 插件 | 不因 Workspace 自动共享；沿用现有用户组/专家共享机制。Workspace 级知识库可见性放 P5 |
| Cron / 主动关怀 | 仍按 Agent 归属；共享 Agent 的定时任务由创建者/空间 admin 管理；空间级调度治理放 P5 |

---

## 3. 共享工作区

### 3.1 Workspace 实体

```sql
CREATE TABLE workspaces (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id        TEXT NOT NULL UNIQUE,      -- 团队 ws_<ulid>；个人 ws_u<user_id>
  name                TEXT NOT NULL DEFAULT '',  -- 个人空间留空，由前端按 kind 本地化
  kind                TEXT NOT NULL DEFAULT 'team', -- personal | team
  created_by_user_id  INTEGER,                   -- 仅审计，不参与授权，不做级联删除
  status              TEXT NOT NULL DEFAULT 'active', -- active | archived
  settings_json       TEXT NOT NULL DEFAULT '{}',
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL
);
```

规则：

- 每个 `users.kind='member'` 用户（含 disabled，排除 guest）自动拥有一个 `kind='personal'` 工作区 `ws_u<user_id>`，并插入一条 `workspace_members` owner 行；`name` 留空，前端按 `kind` 本地化，不在迁移里写死中文。
- 个人空间不能邀请、不能转让、不能归档、不能单独删除；随用户删除；不计入团队空间上限。
- 团队空间由任意 member 创建；创建者自动成为 owner 成员行；`created_by_user_id` 只记录创建者；每个用户最多同时拥有/加入 20 个 active 团队空间。
- `status='archived'` 后内容只读；允许成员/ownership 管理，不允许新增成员；v1 不做物理删除。
- **Workspace 不是租户**：平台管理员默认列出所有团队空间 + 自己的个人空间；`GET /workspaces?include_personal=all` 或明确 id 可进入其他个人空间做支持/审计，但个人空间不出现在默认切换器；不要把它宣传成"数据隔离"。

### 3.2 成员与角色

```sql
CREATE TABLE workspace_members (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id  TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role          TEXT NOT NULL DEFAULT 'member',  -- owner | admin | member | viewer
  status        TEXT NOT NULL DEFAULT 'active',  -- active | removed
  invited_by    INTEGER,
  joined_at     INTEGER NOT NULL,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  UNIQUE(workspace_id, user_id)
);
```

四档角色，不引入 `editor`，避免与应用五档角色叠成九宫格：

| 能力 | owner | admin | member | viewer |
|---|---|---|---|---|
| 改空间名称/设置、归档/恢复 | ✅ | ✅ | ❌ | ❌ |
| 物理删除空间 | P5；v1 不提供 | ❌ | ❌ | ❌ |
| 增删 member/viewer、改其角色 | ✅ | ✅ | ❌ | ❌ |
| 授予/撤销 admin、owner | ✅ | ❌ | ❌ | ❌ |
| 转让 owner | ✅ | ❌ | ❌ | ❌ |
| 创建/管理所有 Agent | ✅ | ✅ | 仅自己创建的 | ❌ |
| 创建 private Agent | ✅ | ✅ | ✅ | ❌ |
| 把 Agent 提升为 workspace 可见 | ✅ | ✅ | ❌ | ❌ |
| 发起 Agent 对话 | ✅ | ✅ | ✅ | ❌ |
| 读 Agent 私有内容文件 | ✅ | ✅ | ✅ | ✅ |
| 写 Agent 私有普通内容文件 | ✅ | ✅ | ✅ | ❌ |
| 写 `SOUL.md` / `skills/` 等角色文件 | ✅ | ✅ | 仅自己创建的 Agent | ❌ |
| 读写 Agent 系统文件（`.octop/`、auth、sessions、`memory.sqlite`） | ✅ | 仅自己创建的 Agent | 仅自己创建的 Agent | ❌ |
| 读写 `MEMORY.md` / `USER.md` | ✅ | 仅自己创建的 Agent | 仅自己创建的 Agent | ❌ |
| 读 Workspace 共享文件树 | ✅ | ✅ | ✅ | ✅ |
| 写 Workspace 共享文件树 | ✅ | ✅ | ✅ | ❌ |
| 管理共享目录/配额/敏感文件夹 ACL | ✅ | ✅ | ❌ | ❌ |
| 读 Workspace memory | ✅ | ✅ | ✅（PII 脱敏） | ✅（PII 脱敏） |
| 写 Workspace memory | ✅ | ✅ | ✅ | ❌ |
| 审查/清理 Workspace memory | ✅ | ✅ | ❌ | ❌ |
| 共享/取消共享会话 | ✅ | ✅ | 仅自己创建的 thread | ❌ |
| 读共享会话 | ✅ | ✅ | ✅ | ✅ |
| 创建 MiniApp | ✅ | ✅ | ✅ | ❌ |
| MiniApp 数据读写 | app owner（创建者例外） | app owner（创建者例外） | 按应用 `workspace_default_role`（view/edit_data，默认 view）+ 显式协作者；天花板 edit_data | 只读 |
| 查看本体/实体 | ✅ | ✅ | ✅ | ✅（PII 脱敏） |
| 编辑实体 | ✅ | ✅ | ✅ | ❌ |
| 发布本体、合并/删除实体 | ✅ | ✅ | ❌ | ❌ |

补充规则：

- owner 只由 `workspace_members.role='owner'` 决定；`workspaces.created_by_user_id` 不参与授权。至少保留 1 个 active owner；转让 owner 是"先加新 owner，再降旧 owner"的两步操作，不能把最后一个 owner 降级或移除。**用户删除 / 禁用同样要过这个 guard**：删除账号前必须先转移团队空间 owner，否则事务拒绝。
- admin 不能管理 owner 或其他 admin；只有 owner 能授予/撤销 admin、owner。admin 可以管理 member/viewer。
- 空间 admin 不默认获得 terminal、`.octop/auth`、sessions、`MEMORY.md`/`USER.md` 的正文；这些只给 Agent 创建者和平台管理员。空间 admin 可以管理 Agent 配置/启停/删除/技能。
- 成员被移除时，其创建的 Agent/MiniApp/用户级行不自动删除：必须先转移到空间内其他 member+，或由 owner/admin 先显式删除；存在运行中 Agent 时拒绝直接移除；绑定在这些 Agent 上的 cron/channel 禁用并写审计；共享 Agent 的 connector 必须显式重绑/停用（不能静默切到目标成员的个人凭据）。
- **MiniApp 访问 = 工作区天花板 + 应用级默认角色 + 显式协作者**：`ceiling = owner/admin→owner, member→edit_data, viewer→view`；`light_apps.workspace_default_role` 默认 `view`，可设为 `edit_data`；有效角色 = `min_rank(ceiling, explicit_collaborator_role or app.workspace_default_role)`。显式协作者可以在应用默认之上提升到天花板（例如默认 view 的应用给某个 member 开 edit_data），但不能超过天花板；owner/admin 不能被显式 ACL 降到 owner 以下。`edit_structure` 只给 app owner / 空间 owner-admin，不作为应用默认角色。创建者例外：空间角色为 owner/admin/member 且 `app.owner_user_id == user` 时保留 app owner；viewer 即使创建应用也仍是 view。
- 重新邀请已移除成员走 UPSERT（`UNIQUE(workspace_id, user_id)` + `status='removed'`），角色按邀请值重设，不自动恢复已转移资源。
- 邀请：v1 支持 owner/admin 直接按用户名添加已有用户；邀请链接 `workspace_invites` 在 P2 实现；admin 只能邀请 member/viewer，owner 才能邀请 admin；禁止邀请 owner。
- 外部人（无平台账号）不能加入 Workspace；他们仍走 MiniApp 的 guest/邀请/加入码路径。

### 3.3 Agent 共享

Agent 共享分**两个正交维度**，不再使用单一 `visibility` 枚举（与上游 API 的 `visibility` 撞名，且会绕过用户组收窄）：

- **平台层受众（PR-00 后的既有机制）**：`is_shared` + `resource_group_grant(RESOURCE_EXPERT)`；API 的 `visibility` 仍为 `owner | all | groups`，不改名、不覆盖。
- **工作区层受众（新增）**：`agents.workspace_shared`，仅团队空间有效。

```sql
ALTER TABLE agents ADD COLUMN workspace_id TEXT;              -- 可空，legacy/system 兼容
ALTER TABLE agents ADD COLUMN workspace_shared INTEGER NOT NULL DEFAULT 0;
-- 平台层继续使用 is_shared + resource_group_grant；workspace_shared 与 is_shared 正交
```

| 组合 | 谁能用 | 说明 |
|---|---|---|
| `workspace_shared=0, is_shared=0`（private） | 创建者 + 空间 owner/admin | 新 Agent 默认；成员自己创建的 Agent 不会自动打扰其他人 |
| `workspace_shared=1`（workspace） | 同空间 active 成员 | 仅团队空间；个人空间写入拒绝 |
| `is_shared=1`（groups/all） | 由 `resource_group_grant` 决定；无 grant 时全实例 | 沿用上游；group grant 永远保留 |
| 两者同时为 1 | 取并集 | 服务层拒绝团队空间同时开启 `is_shared`（`TEAM_NOT_SHAREABLE`）；个人空间强制 `workspace_shared=0`，正常数据不会出现 |

组合规则：

- `workspace_id IS NULL`：强制 `workspace_shared=0`；平台层仍可 `is_shared`。
- 个人空间：强制 `workspace_shared=0`；平台层仍可 `owner/all/groups`（沿用今天）。
- 团队空间：`workspace_shared` 可 0/1；`is_shared` 必须为 0（`TEAM_NOT_SHAREABLE`），用户组/全实例分享在团队空间不开放；归档后所有共享都受 `assert_writable` 只读门禁。
- `kind='team'` 的团队 host 属于创建者个人空间，`workspace_shared=0`；团队成员通过现有团队编排访问，不依赖 `workspace_shared`。
- `is_shared=1` 的 Agent 不因为 `workspace_shared` 或 workspace 角色而跳过 `GroupAccess`；**instance/groups/all 受众必须由 `expert_visible_to()` / `GroupAccess` 判定**，禁止把 `is_shared=1` 直接当“全实例可用”。
- 现有 `set_shared()` / `apply_agent_audience()` 只负责平台层；不得顺带写 `workspace_shared`。工作区共享用独立的 PATCH 字段/服务方法，避免上游分享弹窗把团队 Agent 变成工作区共享或反向。
- **`workspace_shared` 只能通过 `AgentAccess` 读写**：路由、app、teams、MCP、bridge 不直接读列；v1 保留布尔，如果 P5 要做“同一 Agent 同时共享给多个 workspace”，改为 grant 表（`resource_type=expert, grantee_type=workspace, grantee_id=...`），不先埋单空间布尔。
- 旧代码里的 `is_shared=1 即全实例` 判断（`api/common/agent.py`、`infra/apps/service.py`、`infra/agent_mcp/service.py`、`infra/agents/teams/service.py`、`infra/apps/host_policy.py`、`infra/bridge/manager.py`）必须在 P1 逐个复核：要么改为 `GroupAccess`，要么明确只服务于平台层且不接受 workspace 共享。

解析顺序：

1. 平台管理员：全部可见、可管理。
2. 创建者：可见、可管理。
3. `workspace_shared=1` 且调用者是 `agents.workspace_id` 的 active 成员：可使用。
4. `is_shared=1`：调用 `expert_visible_to()`（`is_shared` + group grant）判定可使用。
5. `workspace_shared=0, is_shared=0` 且调用者是空间 owner/admin：可使用（管理兜底）。
6. 其他：拒绝。

管理动作（改名、改模型、启停、删除、改技能）只给：平台管理员、创建者、空间 owner/admin。成员不能管理别人创建的共享 Agent。`assert_agent_owner` / `assert_agent_access_row` 不再作为分散判断：P1-4 把它们映射到 §4.1 的 `AgentCapability` 能力枚举，用 `AgentAccess.resolve()` + `require_agent_capability()` 统一执行；`terminal`、`memory`、`mbti`、`plugins`、`agent_tools`、`acp`、`teams`、`goals`、`autonomy`、`tasks`、`skills`、`subagents`、`proactive_care`、`experts` 都要有对应能力登记。

团队 Agent：

- 团队 host/成员 Agent 属于创建者的个人空间；`workspace_shared=0`；团队成员不是 workspace 成员，访问仍走现有团队编排，不因 host 共享而自动共享。
- 团队 host 禁止 `is_shared=1`（沿用 `TEAM_NOT_SHAREABLE`）；跨 Workspace 的团队成员不在 v1 范围。
- `workspace_shared` 只对普通 expert Agent 有意义；团队 host 不开放。

### 3.4 Agent 私有文件与 Workspace 共享文件树

"共享文件树"不是把 `agents/<agent_id>/` 合并，而是新增一个显式的 Workspace 共享内容根：

```text
~/.octop/
├── agents/<agent_id>/              # Agent 私有/运行时根（不共享）
│   ├── SOUL.md / skills/           # 角色与技能
│   ├── .octop/                     # sessions、checkpoints、auth
│   └── memory.sqlite               # Agent 私有记忆（运行时）
└── shared_workspaces/<workspace_id>/
    ├── shared/                     # 团队空间共享内容根
    │   ├── files/                  # 团队文件
    │   ├── knowledge/              # 团队知识/资料
    │   └── apps/                   # P5 可选：MiniApp 迁移目标
    └── memory/                     # Workspace memory（仅团队空间）
```

> 不要复用 `~/.octop/workspaces/`：该路径已被 legacy/scoped agent workspace 使用（`agent_host_data_dirs` 会把它当作 agent 目录清理），并会与备份归档前缀 `workspaces/<agent_id>` 冲突。独立 `shared_workspaces/` 根同时解决误删与备份歧义。
>
> **共享根还必须和 host 文件接口隔离**：`/api/filesystem/{dirs,mkdir,rename}` 对所有已登录用户开放，且进程 home 不被拒绝（`infra/utils/host_dirs.py`）；`agent_host_data_dirs` 会把用户配置的 `workspace_dir` 当 agent 目录删除。P1-10 必须把 `shared_workspaces/` 加入 `host_dirs._is_denied_host_path` 与 `_safe_agent_dir` 的拒绝路径，禁止 `workspace_dir` 落在共享根下，并把 agent id 的 `ws_` 前缀 ban 落到 `validate_custom_agent_id`；不能只靠 Workspace ACL。

两层文件的访问规则不同。v1 只对团队空间开放共享文件树；个人空间不显示入口，也不通过 API 暴露（后端服务可预留，后续再启用）。

**A. Workspace 共享内容根**（`shared/`，仅团队空间）：

| 操作 | viewer | member | admin/owner |
|---|---|---|---|
| 浏览/读取文件 | ✅ | ✅ | ✅ |
| 上传/新建/编辑文件 | ❌ | ✅ | ✅ |
| 删除/移动文件 | ❌ | ✅（二次确认） | ✅ |
| 管理目录、配额、敏感文件夹 ACL | ❌ | ❌ | ✅ |
| 读取文件历史/审计 | ❌ | ✅（自己的操作） | ✅ |

- 共享根是**同空间成员与该空间 Agent 共同的内容面**；Agent 通过 workspace 文件工具/服务读写，不直接拿 `Path`；非成员（包括使用 instance Agent 的外部用户）不能通过工具读写。
- 敏感目录（如 `hr/`、`finance/`）P5 支持文件夹级 ACL；v1 先按 Workspace 角色 + 审计。
- 共享根禁止出现 `.octop/`、`auth`、`sessions`、`memory.sqlite` 等运行时文件；路径规范化拒绝 `..` 与逃逸。

**B. Agent 私有根**（`agents/<agent_id>/`）：

下表默认该 Agent 对成员可见（`workspace_shared=1`）；private Agent（`workspace_shared=0, is_shared=0`）只对创建者与空间 owner/admin 生效；平台共享（`is_shared=1`）另受 group grant 收窄。

| 路径 | viewer | member | admin/owner | 创建者 |
|---|---|---|---|---|
| 普通内容文件 | 读 | 读/写 | 读/写 | 读/写 |
| `SOUL.md`、`skills/` 等角色文件 | 读 | 仅自己创建的 Agent 可写 | 仅自己创建的 Agent 可写 | 读/写 |
| Agent 系统文件（`.octop/`、`memory.sqlite`、`.octop/auth`、sessions） | 拒绝 | 仅自己创建的 Agent | 仅自己创建的 Agent | 允许 |
| `MEMORY.md` / `USER.md` | 拒绝 | 仅自己创建的 Agent | 仅自己创建的 Agent | 允许 |
| MiniApp `apps/<id>/app.html` | 按 app ACL | 按 app ACL | 按 app ACL | 按 app ACL |

- 空间 admin 不是 Agent 创建者时，不默认获得系统文件/`MEMORY.md`/`USER.md`/terminal 的正文；避免“共享工作区”变成凭据与个人画像的扩散面。
- 普通内容文件与角色文件的分类由 `WorkspacePathPolicy` 统一实现，路由、文件服务和 Agent 工具共用，不散落在各 handler。**P1 必须覆盖 `api/routers/workspace.py` 与 `api/routers/agent_files.py` 的读/写/下载/预览/目录/glob/grep 路由**；现状 `read_file`/`download` 只做 shared 可读检查、没有系统路径分类，不能只改 `api/common/agent.py`。
- 共享文件写/删/移动写审计：`workspace.file.write/delete/move`，payload 带 `workspace_id/path/version/sha256/actor`。
- 共享根必须纳入 `system_archive` 备份/恢复，归档路径用独立 `shared-workspaces/<workspace_id>` 前缀（磁盘目录是下划线 `shared_workspaces/`，归档名是连字符，需在代码里显式映射），不能复用 agent 的 `workspaces/<agent_id>`；`memory/memory.sqlite` 只是可重建的 Memory 索引，可选 `snapshot_sqlite_file`，不作为备份真相。

**Agent 如何访问共享根（分期）**：

- **P2 v1**：新增 `WorkspaceFileService` + Agent 工具 `workspace_files_list/read/write/delete`；Agent 通过工具读写共享根。`workspace_dir` 不变，harness 不需要多根支持。
- **后续**：如果 harness 支持 `shared_workspace_dir` 多根挂载，再把共享根挂进 Agent 文件工具；仍然是独立根，不替换 `workspace_dir`。
- **远程后端**：共享根属于 Workspace 级 backend；如果 Agent backend 与共享根不同，只能走文件服务/工具，不能用 `Path` 直接跨后端。
- **MiniApp**：P2 的 `app.html` 仍在 owning Agent 的 `apps/<id>/`；P5 再评估迁到 `shared/apps/`，不在 P2 改 `AppService` 路径。

**实现约束**：

- 所有文件 I/O 走 `BackendWorkspace`（Agent 私有）或 `WorkspaceFileService`（共享根），不在路由里直接拼 `~/.octop/...`。`WorkspaceFileService` 直接使用 `resolve_backend(...)` 返回的 `BackendProtocol` + 自己的 POSIX 路径策略，**不要把共享根包成 `BackendWorkspace`**（它的 `workspace_dir` / `system_files_path` / `system_read_roots` 是 Agent 工作区语义）。
- 共享文件路径统一为 POSIX 风格相对路径，禁止 `..`/绝对路径；索引按规范化路径比较；大小写语义由 backend 决定，Octop 不假设大小写不敏感；Windows 大小写不敏感文件系统上的重复索引需要显式规范化或拒绝。
- 写操作写 `audit_log`：`workspace.file.write` / `workspace.file.delete`，payload 带 `workspace_id`、`path`、`version`、`sha256`、`actor`。
- **并发控制统一用 `workspace_files.version`**：覆盖/删除/移动必须带 `If-Match: "<version>"`；`sha256` 只做内容指纹与 stale 检测；缺失返回 428，冲突返回 409；目录同样有 version，移动目录要在一个事务里更新整棵子树。
- 写路径必须在 DB 事务里完成 `check version → 写 backend → 更新索引`（或先写临时文件再 CAS + rename）；不能只靠进程内锁，`octop run --workers N` 下多进程要能串行。
- Agent 文件工具 `workspace_files_read` 必须有读取上限（例如 256 KB 文本；二进制/超限拒绝或返回下载句柄），不能把 50 MB 文件直接塞进 prompt。
- 共享根文件是内容，不是运行时；Agent 的 auth/sessions/checkpoint 永远留在私有根。

### 3.5 共享会话

字段：

```sql
ALTER TABLE threads ADD COLUMN workspace_id TEXT;
ALTER TABLE threads ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private'; -- private | workspace
ALTER TABLE threads ADD COLUMN shared_by INTEGER;
ALTER TABLE threads ADD COLUMN shared_at INTEGER;
```

P3a（只读共享，推荐先做）：

- `threads.workspace_id` 只在**共享时**写入，表示该共享 thread 的受众；私有 thread 恒为 NULL。创建时不写（避免把非成员/instance 外部会话错误挂到团队空间），迁移也不回填历史 thread；旧 thread 由创建者在共享时选择目标空间。
- `POST /agents/{id}/threads/{tid}/share` 接受 `workspace_id`（默认当前空间）；要求调用者是该空间 active 成员、Agent 是 `workspace_shared=1` 或 `is_shared=1`、且调用者能访问该 Agent；写入 `workspace_id`、`shared_by`、`shared_at`、`visibility='workspace'`。取消共享把 `visibility` 设回 `private`，保留 `workspace_id/shared_by/shared_at` 做审计；重新共享可覆盖目标空间。
- 共享 thread 的列表/读取按 `visibility='workspace' AND workspace_id=?` 过滤；每个读者还必须能访问该 Agent（workspace_shared 成员，或通过 `GroupAccess`）。
- 同空间成员且能访问该 Agent（workspace_shared 成员或经 `GroupAccess`）可以在"共享会话"列表读取历史；不能 `POST` 新消息；member+ 可以 fork 到自己的 thread，viewer 只读。
- **读/写权限必须拆成两个 helper**：`_require_thread_read` 与 `_require_thread_write`。`_require_thread`（`api/routers/chat/history.py:77`）当前同时保护改名（`history.py:525`）、删除（`:655`）、标已读（`:448`）、绑定 session（`:501`）、fork（`:476`）和 trajectory/export；直接放宽会把重命名/删除/导出一起放开。
- **共享读面只开 history/projection**：`GET /threads/{id}` 的消息历史可按角色读；thinking、tool args/results、附件下载、`GET /context-usage`、`GET /trajectory*`、`GET /history/export`、artifacts 仍限创建者或平台管理员（或后续显式脱敏后再开）。共享历史里的工具调用只返回显示名，不返回原始 payload。
- 私有 thread 仍只有创建者（平台管理员排障除外）；空间 admin **不能**默认读别人的私有会话，避免"共享工作区 = 老板能看所有聊天"的误解。
- IM 群聊/MCP 线程包含其他参与者消息，v1 **不允许**设为 workspace 共享；只允许 `channel_type in ('dashboard','cli')` 的线程共享。P3b 再评估按参与者同意的共享。
- `threads.visibility` 不能超过 Agent 的共享范围：`workspace_shared=0, is_shared=0` 的 private Agent 的 thread 不能设为 workspace 共享。

P3b（多用户同帖发言，2026-11-27 已补）：

- 迁移 058 新增 `thread_members`（role/last_read_seq/last_active），共享线程创建者回填为 owner；每个成员复用**自己的** dashboard `session_key`，用 `PATCH /agents/{id}/session` 绑定到同一 thread；线程执行锁仍按 `(agent_id, thread_id)` 串行。
- 授权：owner 或共享空间 active member+ 可绑定并发起 turn，viewer 只读；rename/delete/share/export 仍 creator-only。实现见 `api/common/thread_access.py`。
- 消息 author 写入 `HumanMessage.additional_kwargs`（`octop_author_user_id/username/display_name`），历史与共享视图返回；共享线程列表返回 `can_post`，并出现在成员会话列表。
- 成员之间实时收到对方的 user prompt frame；HITL 由发起者或空间 owner/admin 恢复（override 写审计）；每用户限流（`THREAD_RATE_LIMITED`）。
- 参与人数来自 `thread_members`，按用户未读由 `last_read_seq` 与 `thread_messages` 计算，并兼容 `sessions.unread_count`；`POST …/read` 只清当前用户；未做：per-user 私有记忆。

### 3.6 记忆：Workspace memory + Agent memory + User memory

共享记忆不能靠合并 `memory.sqlite` 实现。一个 Agent 的记忆库里混着 checkpoint、raw event、entity page 和提取状态；合并会串会话、串人格、串提取任务。正确做法是**三层记忆**：

| 层 | 命名空间/存储 | 内容 | 谁能读 | 谁能写 |
|---|---|---|---|---|
| **Workspace memory** | **控制面 `workspace_memory_entries` 主表**（content/来源/作者/PII/状态 + FTS）；可选的 `Memory` 语义索引（`workspace_<workspace_id>`，每 workspace 一个 sqlite / PG namespace，**可重建，不是真相源**）；仅团队空间 | 客户/项目/决策/团队约定/共享资料摘要 | 空间全体成员（viewer/member 按 PII 脱敏） | member+；owner/admin 审查/清理 |
| **Agent memory** | `agent_id`（沿用 `manager.py:185`） | Agent 角色设定、工作习惯、自己的工作上下文 | 该 Agent 的可用者（shared Agent 即所有使用者） | Agent 运行时/创建者；其他 Agent 不可见 |
| **User memory** | `MEMORY.md` / `USER.md` | 个人画像、个人偏好 | owner-only | owner-only |

规则：

- **Workspace memory 只对团队空间启用**；个人空间 v1 不启用，继续用 Agent memory + `MEMORY.md`/`USER.md`，避免出现第四层个人记忆。
- **Workspace memory 是团队共享记忆**；所有团队空间 Agent 都能检索它，但写入带 `source_kind/source_ref/author_user_id/confidence/pii` 与审计。
- **调用者身份必须显式解析**：dashboard turn 从 LangGraph `configurable.user` 取；IM 从 `ToolScope.sender_user_id` / identity 取；HITL resume 从 `ToolScope` 取；cron / subagent / 无人类调用者**不静默回退创建者**，以 `source_kind='agent'`、`author_user_id=NULL`、`source_ref=agent_id` 记录，并按显式 Agent 策略决定是否允许写（默认拒绝写、允许检索）。非成员（包括使用 instance Agent 的外部用户）不能读写 Workspace memory。
- **Agent memory 不跨 Agent 共享**；同一个 shared Agent 的所有使用者共享它的 Agent memory（现有行为），但其他 Agent 看不到。
- **User memory 不并入 Workspace memory**；`MEMORY.md` / `USER.md` 仍 owner-only（`api/routers/agent_files.py`），空间 admin 也不自动获得正文。
- **不做同一 Agent 内的 per-user 私有记忆**；如果需要"每个人自己的记忆"，那是 User memory 或后续 `memory_partitions`，不是 Workspace memory。
- 共享 Agent 的 UI 必须分别提示："此专家的 Agent 记忆对使用者可见" / "本空间的 Workspace memory 对全体成员可见"。

实现分层：

- **P3 v1**：`WorkspaceMemoryService` + Agent 工具 `workspace_memory_search` / `workspace_memory_add`；`workspace_memory_entries` 是**唯一真相源**，`Memory` 是可选的语义索引；**v1 不做自动 prompt 注入**，只做可检索工具，避免 token 成本与 PII 扩散。
- **写入**：在同一控制面事务里插/更新 `workspace_memory_entries(status='active')` + FTS；事务提交后 best-effort 调 `Memory.create_atom(note=entry_id)`，回填 `atom_id`。索引失败不影响主表可检索（FTS 兜底），由重索引任务扫描 `atom_id IS NULL` 补建；没有 `pending` 状态、没有跨 store 的真相。
- **检索**：优先 `Memory.search_atoms()`（语义命中）与 FTS 关键词结果合并，按 `entry_id/atom_id` 去重；用主表过滤 `status='active'`、PII、workspace。只用 FTS 也能满足 v1 的 search/add/delete；若 P3 确认不需要语义检索，可直接删掉 `Memory` 索引，P3 范围更小。
- **去重**：`UNIQUE(workspace_id, content_hash) WHERE status='active'`；重复时返回已有 entry，不静默覆盖。
- **PII**：写入时检测 + 显式标记；viewer 不返回 PII 正文，member 默认脱敏/警告，owner/admin 可见；外部协作者/guest 不读 Workspace memory。
- **备份/恢复**：主表在控制面 DB，随 `system_archive` 的 control DB 备份；`memory.sqlite` 只是可重建索引，可选快照，不参与一致性承诺。恢复后跑一次重索引即可。
- **归档/删除**：`assert_writable` 阻止归档空间写入；搜索只读；工作区物理删除放 P5，主表随 workspace 删除；索引可清理重建。

> 结论：共享的应该是 **Workspace memory**（团队事实），不是把每个 Agent 的运行时记忆库倒在一起；Agent memory 保持 Agent 私有，User memory 保持 owner-only。

### 3.7 凭据、计费、审计

| 主题 | v1 决策 |
|---|---|
| Connector 凭据 | 共享 Agent 使用**创建者**的 connector 绑定（沿用 `_connector_uid_for`，`manager.py:3830`）；不静默使用当前发言成员的个人凭据。UI 标明"连接器归属：创建者"；空间级 connector 绑定放 P5。**成员移除/Agent 转移时必须显式处理 connector**：重新绑定、停用或由目标成员授权，不能因为 `agents.user_id` 转移而静默切到新 owner 的个人凭据 |
| 用量归因 | `usage_log` 增加 `workspace_id`、`billing_subject`（`user`/`workspace`）；共享 Agent 默认 workspace 计费，个人 Agent 默认 user 计费；历史行可空 |
| 配额 | P5 再做；先记录用量，不阻塞功能 |
| 审计 | `audit_log` 增加 `workspace_id` + 索引 `(workspace_id, ts)`；成员变更、owner 转让、Agent 共享/转移、共享文件写入、Workspace memory 写入/清理、会话共享、邀请创建/接受/撤销、本体发布、实体合并/删除全部写审计 |
| 事件 | 不新增事件平面；需要通知时复用现有 `notifications` / WS 帧，遵守 [event-model.md](./event-model.md) |

---

## 4. 权限模型

### 4.1 单一授权内核

新增 `infra/workspaces/access.py`，只做一件事：把"用户 + Workspace + 资源 + 动作"解析成允许/拒绝。

```text
平台管理员 ──► 直接允许（审计）
Workspace 角色 ──► 天花板角色
平台层受众（is_shared + resource_group_grant） ──► instance/groups/all 必须仍然通过；不能被 workspace 角色绕过
应用默认角色（workspace_default_role） ──► 成员在该应用上的默认角色
显式资源 ACL ──► 可在天花板内调整；外部协作者独立
默认 ──► 拒绝
```

约束：

- `api/common/agent.py`、`infra/apps/access.py` 的调用方、Workspace 路由都必须走这个内核；**禁止在路由里写 `if role == ...`**。
- `infra/apps/access.py` 的 `authorize()` 保持为 MiniApp 数据的唯一内核；它需要的"有效 app 角色"由 `AppService.access_role()` 解析，而后者改为叠加 Workspace 基线。
- 平台层受众继续由 `GroupAccess` / `expert_visible_to()` 判定；Workspace 角色只能放宽到 `workspace_shared`，不能把组限制专家变成全实例。
- 所有新路由必须在 `api/routers/app_route_actions.py`（应用路由）或新的 `api/routers/workspace_route_actions.py`（workspace/files/memory/invites/entities/ontology 共用一个 registry）中登记；测试失败即视为漏登记。
- Agent 权限用**能力枚举**（`AgentCapability`）而不是逐路由 if：`USE`、`READ_CONTENT`、`WRITE_CONTENT`、`WRITE_ROLE_FILES`、`READ_SYSTEM`、`WRITE_SYSTEM`、`READ_USER_MEMORY`、`WRITE_USER_MEMORY`、`TERMINAL`、`MANAGE` 等；`AgentAccess.resolve(row, user, workspace_role)` 返回能力集合，路由调用 `require_agent_capability(agent_id, cap, user, server)`。`terminal`、`.octop/auth`、sessions、`MEMORY.md`/`USER.md` 只给创建者和平台管理员。
- Agent 路由也要像 MiniApp 一样登记能力：新增 `api/routers/agent_route_capabilities.py`，每条路由声明一个 `AgentCapability` 或 `None`；测试枚举所有 Agent 路由，漏登记即红。P1-4 不再靠人肉列 33/43 个调用点，而是把 76 个调用点机械映射到能力，并由登记表兜底。

### 4.2 有效角色叠加

对**空间成员**：

```text
ceiling = map(workspace_role)          # owner/admin→owner, member→edit_data, viewer→view
base = explicit_collaborator_role or app.workspace_default_role
effective_app_role = min_rank(ceiling, base)
```

- `min_rank` 用 `_ACCESS_ROLE_RANK`（`infra/apps/service.py:173`）的语义并新增 `owner` 最高档；不要直接复用 `PERMISSION_RANK['owner']`（`repos/apps.py:22` 没有这个键）。
- `workspace owner/admin` → ceiling `owner`；`member` → ceiling `edit_data`；`viewer` → ceiling `view`。
- **应用级默认角色**：`light_apps.workspace_default_role`（`view | edit_data`，默认 `view`）；app owner / 空间 owner-admin 可改。团队应用创建向导显式选择“空间成员：只读 / 可编辑数据”；Agent 创建团队应用时可以指定，未指定用默认 `view`。
- 显式协作者可以在应用默认之上提升（例如默认 view 的应用给某个 member 开 `edit_data`），但不能超过工作区天花板；workspace owner/admin 不能被显式协作者降到 owner 以下，否则应用创建者可以把空间管理员锁在门外。
- **创建者例外**：workspace 角色是 owner/admin/member，且 `app.owner_user_id == user` 时，有效角色是 app owner（member 创建的 MiniApp 仍可改结构和发布）。workspace viewer 即使创建了应用，有效角色仍是 view。
- 成员被设为 app `owner` 但空间角色是 viewer：有效 `view`，不能管理；需要先提升空间角色或转移应用。
- `edit_structure` 只给 app owner / 空间 owner-admin；不作为 `workspace_default_role` 的取值，显式协作者也不能超过工作区天花板。
- **审批访问申请不能自动 `set_shared(True)`**：`infra/apps/service.py:1847` 现在的行为是把托管 Agent 变成平台层共享；新模型下应改为授予 workspace 可访问（或 app collaborator），团队空间 Agent 更不能被自动置为 `is_shared=1`。

**必须改的一处现有防呆**：`app_access.authorize()` 目前拒绝"非 app.owner 却带 `ROLE_OWNER`"（`infra/apps/access.py:186`）。Workspace admin 需要 owner 等价管理权，但又不能走平台管理员 `is_admin=True`（那会绕过全部应用 ACL）。实现时给 `authorize()` 增加显式的 `workspace_admin: bool`（或 `owner_equivalent`），只放行 owner-only 管理动作，不做平台级 bypass；不要用改 `owner_user_id` 或伪造 `is_admin` 的方式绕过。

对**非成员的外部协作者/guest**：

- 仍只看 `light_app_collaborators` / `app_member_invites` / guest 门户；Workspace 天花板不适用。
- 他们不能访问 Workspace 的 Agent、共享文件树、Workspace memory、会话、实体中心；只能访问被明确共享的 MiniApp。
- 公开链接仍是 bearer-token 语义，与 Workspace 无关。

### 4.3 PII

| 场景 | 规则 |
|---|---|
| MiniApp 行 PII | 沿用 `app_access.can_view_pii`，不改变现有行为 |
| Entity 属性 PII | 新增实体级 PII 策略：viewer 脱敏；member 默认脱敏，除非属性标记 `shared_pii=true`；owner/admin 可见 |
| Workspace 共享文件 PII | 文件是原文，无法像行一样自动脱敏；v1 按目录 + 角色控制（敏感目录 admin/owner），写入审计；公开面/guest 不暴露共享文件 |
| Workspace memory PII | 写入时标 `pii`/来源；读取按 Workspace 角色脱敏；外部协作者/guest 不可读 |
| 跨应用读实体 | 同时满足：能读当前应用行 + 能读实体类型；任一不满足则只显示本地列，不解析实体标签 |
| 公开链接/guest | **不展开** `entity_ref` 标签；页面需要标签时使用本地列，避免通过实体中心泄露另一应用的数据 |

### 4.4 越权测试清单（必须写成行为测试）

- viewer 调写接口 → 403，不是 200 + 静默忽略。
- viewer 发起对话 → 403；viewer 读 `MEMORY.md`/`USER.md`/`.octop` → 403。
- member 修改别人的 Agent → 403；member 可写普通内容文件，但不能写别人的 `SOUL.md`/`skills/`。
- member 把 app 协作者升级到超过空间角色 → 实际有效角色仍是空间上限；workspace admin 不能被显式协作者降到 owner 以下。
- 外部协作者访问 `/api/workspaces/{id}` → 403；邀请 token 过期/用尽/guest/禁用用户 → 拒绝。
- 私有 thread 对同空间成员不可见；共享 thread 对 viewer 可读不可写；共享成员对共享 thread 调 `PATCH`/`DELETE`/`share`/`fork` 的写操作 → 403；trajectory/export/context-usage 仍 creator-only。
- 空间 admin 不能降级/移除最后一个 owner；成员移除前有资源但未提供 `transfer_to` → 409；删除最后一个 owner 账号 → 拒绝。
- 归档空间后 chat/文件/记忆/实体写入 → `WORKSPACE_ARCHIVED`。
- 平台管理员可以管理，但审计里有 `admin_override`。
- **组限制专家回归**：`is_shared=1` + 仅 G 组可见的 Agent，对非 G 成员仍然 403；workspace 成员身份不能绕过 group grant。
- **host 路径隔离**：`/api/filesystem/dirs?path=~/.octop/shared_workspaces` 被拒绝；`workspace_dir` 指向共享根时 Agent 创建/删除被拒绝。
- 迁移后单用户所有原有接口行为不变（回归用例）。

---

## 5. MiniApp 在共享工作区中的变化

### 5.1 归属

```sql
ALTER TABLE light_apps ADD COLUMN workspace_id TEXT;
ALTER TABLE light_apps ADD COLUMN workspace_default_role TEXT NOT NULL DEFAULT 'view';
-- view | edit_data；只对 workspace 成员生效，不改变 app owner / 显式协作者
```

- `light_apps.workspace_id` 由托管 Agent 的工作区决定；Agent 交接时应用不离开空间（如果新 Agent 在同空间）。
- **创建应用时校验调用者当前 workspace == 宿主 Agent 的 workspace**：不一致返回 `WORKSPACE_RESOURCE_CONFLICT`，提示选择空间内的 Agent 或切到个人空间；不要静默把团队应用建到个人空间。P5 再评估独立于 Agent 的显式 `app.workspace_id` 与跨空间托管。
- `light_apps.workspace_id IS NULL`（system/legacy Agent）的应用保持现有 app ACL + agent owner 兜底，不因 P1 失去可见性；进入团队空间才叠加 workspace 天花板/默认角色。
- **应用可见性由 `light_apps.workspace_id` + workspace 天花板 + `workspace_default_role` + app ACL 决定，不由托管 Agent 的 `workspace_shared` / `is_shared` 决定**：团队成员可以打开托管在 private Agent 里的空间应用；需要 Agent 执行能力的动作仍要求 Agent 可访问并经过 host policy。
- `workspace_default_role` 由 app owner / 空间 owner-admin 设置；团队应用创建向导显式选择“空间成员：只读 / 可编辑数据”；Agent 创建团队应用时可以传 `edit_data`，未指定用默认 `view`。
- 应用可以移动到同空间另一个 Agent；P2 做同空间 handover guard（引用/发布/调度/协作者/看板一并校验）；跨空间移动放 P5。
- `owner_user_id` 仍是创建者；空间 owner/admin 可管理所有应用；创建者本人若被降为 viewer，则失去管理权（先转移）。
- 应用列表改为：空间内应用（天花板 + 应用默认 + 创建者例外）+ 外部显式共享；`list_for_user` 增加 workspace 维度。

### 5.2 创建与配额

- 空间 member 可以在空间内创建 MiniApp，`owner_user_id=创建者`；默认对空间成员可见，`workspace_default_role` 默认 `view`（创建时可显式选 `edit_data`），创建者在该应用上保留 app owner（创建者例外）。宿主 Agent 必须属于当前 workspace，否则拒绝。见 §3.2 补充规则。
- 保留每用户 50 个应用的上限；空间级上限 P5 再加。
- 外部协作者/guest 的创建规则不变：只能在他们被允许的应用内操作。

### 5.3 桌面与工作台

- 桌面空间增加 `workspace` 维度：个人空间显示个人 Agent/MiniApp；团队空间显示共享 Agent/MiniApp。
- 现有 `DesktopGrid` 的"专家空间"保留；新增"工作区"入口，不重写现有组织逻辑。
- 个人看板（`miniapp_boards`）仍按用户；空间级共享看板已在 P5 落地（`visibility='workspace'` + `workspace_id`，成员只读并按读者过滤 MiniApp tile）。
- 不把系统应用塞进 `light_apps`。

### 5.4 外部协作者与 guest

- 不变：应用可以被共享给非空间成员；他们只拿到该应用的 ACL。
- 外部协作者/guest **不能**访问 Workspace 共享文件树、Workspace memory 或实体中心。
- 应用内的 `entity_ref` 对非成员只返回不透明 id/本地标签，不暴露实体中心。
- `participate` 角色仍不能读 `member_visible=0` 的表；`row_scope='user'` 仍按行归属过滤。

---

## 6. 数据基座 / Entity Center

### 6.1 定位与权威模型

**一句话：Entity Center 是 Workspace 的主数据层，不是第二个业务数据库。**

| 层 | 权威内容 | 不负责 |
|---|---|---|
| 本体（Ontology） | 类型、属性、关系、约束、版本 | 具体业务行 |
| 实体（Entity） | 身份（key）、规范名称、共享属性、别名、状态 | 应用私有字段 |
| 应用行（`light_app_rows`） | 应用自己的全部字段、行级权限、审计 | 跨应用身份 |
| 绑定（Binding） | 行/字段 ↔ 实体 | 复制整行数据 |

权威规则：

1. **一个实体类型只有一个 `source` 应用**（`entity_type_sources`）。source 应用写入映射属性时，同步到实体。
2. 其他绑定该类型的应用是 `projection` 或 `reference`，对共享属性只读；它们可以写自己的本地列。
3. Entity Center 直接编辑只允许"没有 source 应用声明"的属性（例如手工补录的实体、别名、关系）。
4. 不做"两个应用同时写同一个属性"；如果业务确实需要，先 promote 其中一个为 source，另一个改为 projection。
5. 删除应用行不删除实体；删除实体需要先解绑或确认级联；被其他实体引用时拒绝。

### 6.2 本体契约

本体是一份版本化 JSON（不是 OWL/RDF），最小示例：

```json
{
  "version": 3,
  "types": {
    "customer": {
      "label": { "zh": "客户", "en": "Customer" },
      "key_property": "customer_no",
      "display_property": "name",
      "properties": {
        "customer_no": { "type": "string", "required": true },
        "name":        { "type": "string", "required": true, "pii": "name" },
        "phone":       { "type": "string", "pii": "phone", "shared_pii": true },
        "level":       { "type": "enum", "values": ["A", "B", "C"] }
      }
    },
    "order": {
      "label": { "zh": "订单", "en": "Order" },
      "key_property": "order_no",
      "display_property": "order_no",
      "properties": {
        "order_no":   { "type": "string", "required": true },
        "amount":     { "type": "decimal", "required": true },
        "status":     { "type": "enum", "values": ["pending", "paid", "cancelled"] }
      }
    }
  },
  "relations": {
    "placed_by": {
      "label": { "zh": "下单人", "en": "Placed by" },
      "from": ["order"],
      "to": ["customer"],
      "cardinality": "many_to_one"
    }
  }
}
```

约束能力（v1）：

| 约束 | 作用点 | 错误码 |
|---|---|---|
| `type`（string/integer/decimal/date/boolean/enum） | 属性写入 | `ENTITY_PROPERTY_INVALID` |
| `required` | 实体写入 | `ENTITY_PROPERTY_INVALID` |
| `enum.values` | 属性写入 | `ENTITY_ENUM_INVALID` |
| `key_property` 唯一 | 实体 upsert | `ENTITY_KEY_DUPLICATE` |
| `relations.from/to` 类型匹配 | 建边 | `ENTITY_RELATION_INVALID` |
| `cardinality`（one_to_one/many_to_one/one_to_many/many_to_many） | 建边 | `ENTITY_RELATION_CARDINALITY` |
| 关系引用存在 | 建边/`entity_ref` 写入 | `ENTITY_REF_INVALID` |
| `pii` / `shared_pii` | 读取脱敏 | 不报错，按角色脱敏 |

`rules_json`（`034_light_app_table_rules.sql:4`）继续管应用内状态机/触发器；**本体约束不写进 `rules_json`**，由 `OntologyValidator` 统一执行，避免两套规则。

本体版本：

- `draft` → `active` → `retired`；同一 Workspace 最多一个 `active`。
- `light_app_tables` 记录 `entity_ontology_version`；激活新版本前预检所有绑定。
- 破坏性变更（删类型/属性、改 key、改类型、改基数）必须显式 `allow_breaking=true` 且没有依赖绑定；否则 `ONTOLOGY_BREAKING_CHANGE`。
- Agent 只能 `ontology_propose` 创建 draft；发布必须 owner/admin 在 Dashboard 确认（HITL 语义）。

### 6.3 实体、别名、关系

```sql
CREATE TABLE entities (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_id       TEXT NOT NULL UNIQUE,          -- ent_<ulid>
  workspace_id    TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  type_key        TEXT NOT NULL,
  entity_key      TEXT NOT NULL,                 -- 规范化后的自然键
  canonical_name  TEXT NOT NULL DEFAULT '',
  properties_json TEXT NOT NULL DEFAULT '{}',
  status          TEXT NOT NULL DEFAULT 'active',-- active | merged | deleted
  merged_into     TEXT,                          -- 指向赢家 entity_id
  source_kind     TEXT NOT NULL DEFAULT 'manual',-- app_row | import | manual | document | agent
  source_ref      TEXT,
  version         INTEGER NOT NULL DEFAULT 1,
  created_by      INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
-- merged / deleted 行保留 key，用于审计与解析；不能再用普通 UNIQUE。
CREATE UNIQUE INDEX idx_entities_active_key
  ON entities(workspace_id, type_key, entity_key) WHERE status = 'active';
CREATE INDEX idx_entities_type_status
  ON entities(workspace_id, type_key, status);
```

- `entity_key` 按属性类型规范化：字符串 trim/小写/折叠空白；电话只留数字；邮箱小写；日期 ISO。
- `canonical_name` 来自 `display_property`；合并/改名写审计。
- 别名表允许"同一个实体有多个可检索键"；别名唯一约束防止两个实体抢同一个别名。
- 关系边带 `source_kind/source_ref/confidence/valid_from/valid_to`；派生边可按 source 重建，手工边单独标记。
- 查询索引：`entity_links` 除 active 唯一索引外，还要 `(workspace_id, dst_entity_id, status)` 用于反向邻居；`entity_bindings` 要 `(entity_id)` 用于实体详情绑定摘要。否则 P4 的 3 跳 neighbors 会退化为全表扫。

### 6.4 MiniApp 表绑定与跨应用引用

`light_app_tables` 增加：

```sql
ALTER TABLE light_app_tables ADD COLUMN entity_type TEXT;                 -- 空 = 不绑定
ALTER TABLE light_app_tables ADD COLUMN entity_mode TEXT NOT NULL DEFAULT 'none';
-- none | source | projection
ALTER TABLE light_app_tables ADD COLUMN entity_key_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE light_app_tables ADD COLUMN entity_map_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE light_app_tables ADD COLUMN entity_ontology_version INTEGER;
```

| `entity_mode` | 含义 | 写入行为 |
|---|---|---|
| `none` | 不绑定 | 与今天完全一样 |
| `source` | 该表是实体类型的唯一 source | 行写入时 upsert 实体并写绑定；映射属性同步 |
| `projection` | 实体中心的只读投影 | 映射属性只读；本地列可写；可引用实体 |

约束：

- `entity_type` 必须存在于 active 本体；`entity_key_json` 必须对应本体 `key_property`。
- 同一空间同一实体类型只能有一个 `source`；由 `entity_type_sources` 唯一约束 + 服务层事务保证。
- 绑定变更需要 `edit_structure` + 空间 owner/admin；写审计；不自动重写历史行，后台校验给出待修复列表。
- source 行的 key 列默认不可改：修改 key 返回 `ENTITY_KEY_IMMUTABLE`，要求显式 rebind/人工处理，避免普通编辑产生新实体或错绑。
- 导入/`replace` 必须走同一校验；失败行逐行报告，不整批静默丢弃。

跨应用引用列：

```json
{
  "name": "customer",
  "label": "客户",
  "type": "entity_ref",
  "entity_type": "customer",
  "required": true
}
```

- `entity_ref` 值存 `entity_id`；不是目标表的 `row_id`。
- 写入校验：实体存在、**同一 workspace**、类型匹配、`status='active'`；指向 `merged` 实体时解析到 `merged_into`，但新写入拒绝并返回赢家 id。跨空间 entity_id 必须返回 `ENTITY_REF_INVALID`，不能因为全局唯一而静默接受。
- 读取使用独立 `EntityLabelResolver`，不复用同应用 `reference_labels`：批量查实体 + 权限 + PII；workspace 成员且能读实体类型才返回 label；公开/guest/外部协作者不展开，返回不透明 id 或本地列标签；已 merged 沿 `merged_into` 解析；deleted 回退本地列/id。
- 导出 entity_id；导入校验存在/类型/active/同 workspace，merged 解析到赢家；看板/图表/聚合把 `entity_ref` 当不透明字符串，不自动展开 label。
- 现有 `reference` 保持"同一应用内"语义，不改变；不要在 `reference` 上偷偷加 `ref_scope`，避免旧应用语义漂移。

### 6.5 写入链路

```text
MiniApp 写入 / Agent 工具 / 导入
  → 现有 schema 校验（类型、必填、枚举、同应用 reference）
  → EntityBindingResolver（表是否绑定、mode、映射）
  → OntologyValidator（实体类型、key、属性、关系）
  → 同一 DB 事务：
       light_app_rows + row history + data_version
       entities upsert/绑定
  → 提交后：审计、data_version 轮询、可选通知
```

关键实现约束：

- **同一事务**：行写入与实体 upsert 必须在一个 DB 事务里；否则会出现"行在、实体不在"或反之。给 `LightAppRepo.append_data_row/append_data_rows/update_data_row/delete_data_row/replace_data_rows`（`infra/db/repos/apps.py`）统一加 `conn=` seam；`AppService` 在一次事务里写行 + 行历史 + `data_version` + 实体 upsert/binding；禁止用后台任务补偿作为默认方案。
- **批量导入**：按批事务；实体 key 缓存；单行失败记录行号/原因，成功行照常提交（与现有导入语义一致）；提供 dry-run。
- **Agent 工具**：`app_append_row` / `app_update_row` / `app_import_rows` 走同一服务层，不能绕过；新增 `entity_*` 工具时同样走服务层。
- **页面 SDK**：新增 `entity.read` / `entity.write` 能力位；默认关闭，owner/admin 显式开启；页面只能调用宿主桥，不直接访问 DB。
- **删除行**：删除绑定，**保留实体**；实体可能还有别的绑定或手工数据。实体中心显示"来源已删除"，由 admin 决定保留/删除。
- **删除表/应用**：解绑并删除绑定；实体保留；`entity_type_sources` 行删除后该类型进入"无 source"状态，admin 可以重新绑定。

### 6.6 合并、去重、删除

- 匹配顺序：规范化 key 精确匹配 → 别名精确匹配 → 人工/LLM 候选（只建议，不自动合并）。
- `merge_entities(winner, losers)`：
  - 校验同类型、同空间、不同实体；
  - 绑定、关系、别名迁到 winner；重复别名跳过，重复关系按 `status='active'` 的 partial unique 去重，属性合并（非空优先）；合并后自环（src=dst=winner）直接丢弃并写审计；
  - loser `status='merged'`、`merged_into=winner`；loser 的 key 变成 winner 的别名（若 winner 已有同别名则跳过）；
  - 不批量重写 `light_app_rows.values_json`；读取时沿 `merged_into` 解析，写入拒绝旧 id；
  - 写审计，可回放；不提供自动 split（需要人工重建）。
- 删除：软删除（`status='deleted'`）；仍有绑定/关系时 `ENTITY_DELETE_BLOCKED`；平台管理员可强制，但必须写审计。
- 不做自动实体消歧/自动合并；LLM 只能产出候选，必须人工确认。

### 6.7 查询与 Agent 工具

v1 查询能力（不生成裸 SQL）：

| 能力 | 说明 |
|---|---|
| `search` | 按类型、名称、别名、属性过滤；分页；最多 100 条/页 |
| `get` | 单个实体 + 属性 + 别名 + 绑定摘要 |
| `neighbors` | 1–3 跳邻域，按关系/方向过滤；节点/边上限 |
| `path` | 两实体间路径，最多 4 跳 |
| `links` | 实体的直接关系列表 |
| `issues` | 数据质量问题列表 |

Agent 工具（走服务层 + 权限）：

- `entity_search` / `entity_get` / `entity_links`：只读，受 Workspace 角色限制。
- `entity_create` / `entity_update`：member+；写审计。
- `entity_link` / `entity_unlink`：member+；关系约束。
- `entity_merge` / `entity_delete`：owner/admin + HITL；不可由 Agent 静默执行。
- `ontology_get` / `ontology_propose`：读 + 草稿；发布不由 Agent 直接做。

### 6.8 版本、迁移、Pack

- 本体 JSON 自带 `version`；`ontologies` 表保存历史版本与状态。
- 应用绑定记录 `entity_ontology_version`；升级时预检；不兼容绑定给"待修复"列表。
- P4 只做单空间导出/导入（`*.ontology.json` + 实体 CSV/JSON）；Pack 规范、市场、跨专家分发放 P5。
- 与 [knowledge-graph-ontology-agent-plan.html](./knowledge-graph-ontology-agent-plan.html) 的关系：本文先落地其"实体/关系/证据"关系库子集；`graph_*` 不另建，未来 GraphRAG 在同一套实体/关系上增加抽取任务与查询，不引入第二套存储。

### 6.9 数据质量与指标

`GET /api/workspaces/{id}/data-quality` 返回：

- 重复候选（同类型同别名/同名称不同实体）；
- 孤儿实体（无绑定、无关系）；
- 断链（绑定指向不存在的行/实体；关系端点类型不匹配）；
- 无 source 的实体类型；
- 共享 PII 属性清单；
- 关系基数冲突。

指标：实体数/类型、关系数、重复候选数、查询 p95、导入失败率、绑定失败率。先记录，不做告警风暴；复现有 `METRICS`。

---

## 7. 数据模型

### 7.1 新增表（P1）

| 表 | 用途 |
|---|---|
| `workspaces` | 空间元数据；`created_by_user_id` 仅审计，无 `owner_user_id` |
| `workspace_members` | 成员与角色；个人空间也插一条 owner 行 |

### 7.2 新增表（P2 / P3）

| 表 | 用途 |
|---|---|
| `workspace_files` | 共享内容根的文件索引（路径/版本/sha256/审计）；文件本体在 backend |
| `workspace_invites` | 邀请链接；token 只存 hash，角色不得为 owner |

```sql
CREATE TABLE workspace_files (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  file_id       TEXT NOT NULL UNIQUE,
  workspace_id  TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  path          TEXT NOT NULL,                 -- 相对 shared/ 的规范化路径
  kind          TEXT NOT NULL DEFAULT 'file',  -- file | dir
  size          INTEGER NOT NULL DEFAULT 0,
  sha256        TEXT NOT NULL DEFAULT '',
  version       INTEGER NOT NULL DEFAULT 1,
  meta_json     TEXT NOT NULL DEFAULT '{}',
  created_by    INTEGER,
  updated_by    INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  deleted_at    INTEGER
);
CREATE UNIQUE INDEX idx_workspace_files_active_path
  ON workspace_files(workspace_id, path) WHERE deleted_at IS NULL;
CREATE INDEX idx_workspace_files_path
  ON workspace_files(workspace_id, path);
```

`workspace_files` 是**索引，不是文件本体**：文件内容仍在 Workspace backend（本地/远程）；索引丢失可重建，文件丢失由索引标红并提示修复。**`version` 是 `If-Match` 的唯一依据**（`If-Match: "<version>"`），不是版本历史；`sha256` 只做内容指纹与 stale 检测；历史进 `audit_log`，P5 再做文件版本表。目录也有 `version`，移动目录要更新整棵子树。

P2 同时新增邀请表：

```sql
CREATE TABLE workspace_invites (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  invite_id     TEXT NOT NULL UNIQUE,
  workspace_id  TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  token_hash    TEXT NOT NULL UNIQUE,        -- 不存明文 token
  role          TEXT NOT NULL DEFAULT 'member', -- member | viewer | admin（禁止 owner）
  created_by    INTEGER NOT NULL,
  expires_at    INTEGER,
  max_uses      INTEGER NOT NULL DEFAULT 1,
  used_count    INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'active', -- active | revoked | exhausted
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX idx_workspace_invites_ws
  ON workspace_invites(workspace_id, status);
```

接受邀请时校验：token hash、未过期、未用尽、空间未归档、用户未禁用、非 guest；重复加入按 UPSERT 处理。

P3 新增 Workspace memory 主表（**content 的真相源**；`Memory` 只是可选索引）：

```sql
CREATE TABLE workspace_memory_entries (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id        TEXT NOT NULL UNIQUE,
  workspace_id    TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  atom_id         TEXT,                 -- 可选 Memory 索引；NULL = 待重索引
  content         TEXT NOT NULL,
  content_hash    TEXT NOT NULL,
  source_kind     TEXT NOT NULL,        -- agent | user | file | import
  source_ref      TEXT,
  author_user_id  INTEGER,              -- 非人类调用者可为 NULL
  confidence      TEXT NOT NULL DEFAULT 'medium',
  pii             INTEGER NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'active', -- active | deleted
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  deleted_at      INTEGER
);
CREATE UNIQUE INDEX idx_workspace_memory_hash
  ON workspace_memory_entries(workspace_id, content_hash) WHERE status = 'active';
CREATE INDEX idx_workspace_memory_status
  ON workspace_memory_entries(workspace_id, status, created_at);
-- SQLite: FTS5；PostgreSQL: to_tsvector + GIN（迁移文件分别实现）
-- FTS/tsvector 的维护在 WorkspaceMemoryService，写完主表后同步；重建任务可从主表恢复。
```

### 7.3 新增表（P4）

| 表 | 用途 |
|---|---|
| `ontologies` | 版本化本体；`status` 唯一 active |
| `entity_type_sources` | 每个类型唯一 source 应用/表 |
| `entities` | 实体主数据 |
| `entity_aliases` | 别名 |
| `entity_links` | 关系边 |
| `entity_bindings` | 行/字段 → 实体 |

关键表 DDL（`entities` 见 §6.3）：

```sql
CREATE TABLE ontologies (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  ontology_id     TEXT NOT NULL UNIQUE,
  workspace_id    TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  version         INTEGER NOT NULL,
  status          TEXT NOT NULL DEFAULT 'draft', -- draft | active | retired
  schema_json     TEXT NOT NULL,
  created_by      INTEGER NOT NULL,
  created_at      INTEGER NOT NULL,
  activated_at    INTEGER,
  UNIQUE(workspace_id, version)
);
CREATE UNIQUE INDEX idx_ontologies_active
  ON ontologies(workspace_id) WHERE status = 'active';

CREATE TABLE entity_type_sources (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id     TEXT NOT NULL UNIQUE,
  workspace_id  TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  type_key      TEXT NOT NULL,
  app_id        TEXT NOT NULL REFERENCES light_apps(app_id) ON DELETE CASCADE,
  table_key     TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  UNIQUE(workspace_id, type_key)
);

CREATE TABLE entity_aliases (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  alias_id          TEXT NOT NULL UNIQUE,
  workspace_id      TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  type_key          TEXT NOT NULL,
  entity_id         TEXT NOT NULL REFERENCES entities(entity_id) ON DELETE CASCADE,
  alias             TEXT NOT NULL,
  normalized_alias  TEXT NOT NULL,
  source_kind       TEXT NOT NULL DEFAULT 'manual',
  source_ref        TEXT,
  created_at        INTEGER NOT NULL,
  UNIQUE(workspace_id, type_key, normalized_alias)
);

CREATE TABLE entity_links (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  link_id         TEXT NOT NULL UNIQUE,
  workspace_id    TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  relation_key    TEXT NOT NULL,
  src_entity_id   TEXT NOT NULL REFERENCES entities(entity_id) ON DELETE CASCADE,
  dst_entity_id   TEXT NOT NULL REFERENCES entities(entity_id) ON DELETE CASCADE,
  properties_json TEXT NOT NULL DEFAULT '{}',
  source_kind     TEXT NOT NULL DEFAULT 'manual',
  source_ref      TEXT,
  confidence      REAL NOT NULL DEFAULT 1.0,
  status          TEXT NOT NULL DEFAULT 'active', -- active | deleted
  valid_from      INTEGER,
  valid_to        INTEGER,
  created_at      INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_entity_links_active
  ON entity_links(workspace_id, relation_key, src_entity_id, dst_entity_id)
  WHERE status = 'active';
CREATE INDEX idx_entity_links_src
  ON entity_links(workspace_id, src_entity_id, status);
CREATE INDEX idx_entity_links_dst
  ON entity_links(workspace_id, dst_entity_id, status);

CREATE TABLE entity_bindings (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  binding_id    TEXT NOT NULL UNIQUE,
  workspace_id  TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  entity_id     TEXT NOT NULL REFERENCES entities(entity_id) ON DELETE CASCADE,
  app_id        TEXT NOT NULL REFERENCES light_apps(app_id) ON DELETE CASCADE,
  table_key     TEXT NOT NULL,
  row_id        TEXT NOT NULL,
  column_name   TEXT NOT NULL DEFAULT '',
  binding_kind  TEXT NOT NULL DEFAULT 'record', -- record | reference
  source_hash   TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  UNIQUE(app_id, table_key, row_id, column_name, binding_kind)
);
CREATE INDEX idx_entity_bindings_entity
  ON entity_bindings(entity_id);
CREATE INDEX idx_entity_bindings_row
  ON entity_bindings(app_id, table_key, row_id);
```

SQLite 版本用 `INTEGER PRIMARY KEY AUTOINCREMENT`；PostgreSQL 版本用 `GENERATED BY DEFAULT AS IDENTITY`，其余列类型按现有迁移约定映射。

### 7.4 现有表变更

| 表 | 变更 |
|---|---|
| `agents` | `workspace_id`（可空，legacy/system 兼容）、`workspace_shared INTEGER NOT NULL DEFAULT 0`；平台层继续 `is_shared` + `resource_group_grant`，两者正交 |
| `threads` | `workspace_id`（仅共享 thread 的受众，私有 thread 为 NULL）、`visibility TEXT NOT NULL DEFAULT 'private'`、`shared_by`、`shared_at` |
| `thread_messages`（P3b） | `author_user_id`（P3b 才加；P3a 只读不需要） |
| `light_apps` | `workspace_id`、`workspace_default_role TEXT NOT NULL DEFAULT 'view'`（view/edit_data）；应用访问由 workspace 天花板 + 应用默认 + app ACL 决定，不依赖托管 Agent 共享范围 |
| `light_app_tables` | `entity_type`、`entity_mode`（默认 `none`）、`entity_key_json`、`entity_map_json`、`entity_ontology_version` |
| `usage_log` | `workspace_id`、`billing_subject`（user/workspace）；历史可空 |
| `audit_log` | `workspace_id` + 索引 `(workspace_id, ts)` |

### 7.5 迁移与回填

**PR-00（开工门槛）base 收敛：**

1. 把 `upstream/develop` 合入 `feature/miniapp-ai-native`，解决落后提交冲突。
2. 把 MiniApp 迁移重编号到上游最大号之后；若上游新增 `025_user_mfa` 等，原 `025_light_apps` 必须让位，否则 `_discover()` 抛 `Duplicate migration version`。
3. 为旧水位库加幂等桥接，覆盖旧 v31 和当前 v52，不只是 v31。
4. 验收四条路径：全新 SQLite、全新 PG、旧 v31/v52、上游 v24/v25。
5. 合入 `develop`，记录新的最大号 `M`；workspace 迁移改为 `M+1` 起。workspace 迁移从未发布，可直接重编号，无需桥接。

**PR-00.5（P1 开工门槛）权限模型对齐：**

1. 以合并后的 `upstream/develop` 为准，复核 `user_group` / `resource_group_grant` / `GroupAccess` / `expert_visible_to`，更新本文 §1.1、§2.3、§3.3、§4.1/§4.2。
2. 确认 Agent 共享使用“平台层 `is_shared` + group grant / 工作区层 `workspace_shared`”的正交模型；禁止再加单一 `visibility` 枚举。
3. 逐一复核所有 `agent_is_shared` / `is_shared == 1` 读点（`api/common/agent.py`、`infra/apps/service.py`、`infra/apps/host_policy.py`、`infra/agents/teams/service.py`、`infra/agent_mcp/service.py`、`infra/bridge/manager.py`、`infra/db/repos/agents.py`），明确哪些走 `GroupAccess`、哪些只服务平台层。
4. 给 CI 增加 dashboard job（`npx tsc -b`、`npm run lint`、`npm run test`、`npm run build`），并新增 `make precommit-backend`（后端 `format-all` + lint + typecheck + `test-affected`，不含 dashboard build）；否则 P1 不开始。
5. 验收：组限制专家对非组成员仍 403；`make all` + dashboard job 全绿。

**M+1（P1）Workspace 内核：**

1. 新建 `workspaces`（`created_by_user_id`，无 `owner_user_id`）与 `workspace_members`。
2. 为每个 `users.kind='member'`（含 disabled，排除 guest）建个人空间 `ws_u<user_id>` + owner 成员行（幂等 UPSERT）。`_ensure_workspace_schema` 必须在每次启动时补缺，覆盖 `octop init` 在迁移之后才创建 admin、以及 LDAP/邀请兑换等在建表之后创建用户的情况；补缺用 set-based `INSERT ... SELECT` + `NOT EXISTS`，不要 per-user Python 循环。
3. `agents.workspace_id` 回填：`user_id IS NOT NULL` → `ws_u<user_id>`；`user_id IS NULL` 保留 NULL（legacy/system）。
4. `agents.workspace_shared`：`INTEGER NOT NULL DEFAULT 0`；**不回填、不改 `is_shared`**，平台层 `is_shared` + group grant 原样保留。`kind='team'` 的历史 Agent 若 `is_shared=1`，按 `TEAM_NOT_SHAREABLE` 置 0 并写审计（正常数据不应存在）。
5. `threads.workspace_id`：**不回填，全部保持 NULL**；`visibility='private'`。共享时由 `POST /share` 写入目标空间；这样历史 thread 也能由创建者显式共享，且不会错误归因。
6. `light_apps.workspace_id` 从 `agents.workspace_id` 回填；新增 `workspace_default_role TEXT NOT NULL DEFAULT 'view'`（view/edit_data），不根据旧 ACL 推断，旧应用保持最小权限。
7. `usage_log.workspace_id`、`billing_subject` 历史行可空；`audit_log.workspace_id` 历史行可空。
8. 索引：`workspace_members(user_id,status)`、`workspace_members(workspace_id,role,status)`、`agents(workspace_id)`、`agents(workspace_id,workspace_shared)`、`threads(workspace_id)`、`light_apps(workspace_id)`、`usage_log(workspace_id)`、`audit_log(workspace_id,ts)`。
9. `_schema_version=M+1`；`test_db_pool.py` 全部 9 处断言更新（建议收敛为常量）。
10. `migrate.py` 加 `_ensure_workspace_schema`（幂等补列/补表/补个人空间/补 owner 成员行），与 SQL 文件等价。
11. SQLite 不能 `ALTER ... ADD CONSTRAINT`；外键只在新建表里声明，旧表新增列用应用层校验 + 索引。PostgreSQL 文件可以加 `REFERENCES`。

**M+2（P2）共享文件 + 邀请：**

1. 新建 `workspace_files` + `workspace_invites` + 索引；invite token 只存 hash。
2. 首次访问 `shared_workspaces/<workspace_id>/shared/` 时懒创建目录；**不迁移、不移动** `agents/<agent_id>/`。
3. `workspaces.settings_json` 预留 `shared_backend`（可选）；v1 默认本地 `~/.octop/shared_workspaces/<id>/shared/`，远程后置。
4. `_schema_version=M+2`；`test_db_pool.py` 断言更新；`migrate.py` 加 `_ensure_workspace_files_invites_schema`。
5. 备份/恢复：`system_archive` 增加 `shared-workspaces/<workspace_id>` 前缀；恢复时把 `workspace_members.user_id`、个人空间 `ws_u<uid>`、以及 `agents/light_apps/threads.workspace_id` 一起 remap（`_OWNERSHIP_TABLES` 是硬编码列表，当前不含 `workspace_members`）；同一 workspace 的重复成员要 UPSERT 合并。

**M+3（P3）Workspace memory 主表 + 可选索引：**

1. 新建 `workspace_memory_entries` 主表 + partial unique `(workspace_id, content_hash) WHERE status='active'` + FTS5（SQLite）/ `tsvector` GIN（PG）索引；`atom_id` 可空，NULL 表示待重索引。
2. `Memory` 语义索引可选：SQLite `~/.octop/shared_workspaces/<id>/memory/memory.sqlite`，PG 同 DSN + namespace `workspace_<id>`；它是可重建索引，不参与备份一致性承诺；只对团队空间启用。
3. `_schema_version=M+3`；`test_db_pool.py` 断言更新；`migrate.py` 加 `_ensure_workspace_memory_schema`。
4. 备份：主表随控制面 DB；`memory.sqlite` 可选快照。恢复后从主表重建/补齐 `atom_id`，不需要 pending 修复任务。
5. `M+3` 与 `M+2` 是并行开发、顺序合并：迁移 PR 必须按编号升序合并；`run_migrations` 只应用 `version > current`，乱序合并会让较小编号的迁移永久跳过。

**M+4（P4）Entity Center：**

1. 新建 `ontologies` / `entity_type_sources` / `entities` / `entity_aliases` / `entity_links`（partial unique active）/ `entity_bindings`。
2. `light_app_tables` 增加 `entity_type`、`entity_mode`、`entity_key_json`、`entity_map_json`、`entity_ontology_version`（默认 `none`/空）。
3. 回填不需要；旧应用 `entity_mode='none'`，行为不变。
4. `_schema_version=M+4`；`test_db_pool.py` 断言更新；`migrate.py` 加 `_ensure_entity_center_schema`。

版本号规则：

- base 合并前所有 workspace 迁移号都是暂定；用 `M+1...` 记录，不写死 053/054/055。
- 若 base 合并后 `M=52`，则依次为 053/054/055/056；若上游新增迁移，整体顺延。
- 每次准备迁移 PR 前重新检查 `upstream/develop` 最大号；不要只在评审时看一次。

### 7.6 限额（v1 目标，P5 落强制）

| 项 | 限额 |
|---|---|
| 每用户 active 团队空间数 | 20（个人空间不计） |
| 每空间成员数 | 200 |
| 每空间 Agent 数 | 100 |
| 每空间 MiniApp 数 | 500 |
| 共享文件单文件 | 50 MB |
| 共享文件 / 空间 | 10,000 个 / 10 GB（软限） |
| Workspace memory 条目 | 50,000 / 空间 |
| 实体类型 / 空间 | 30 |
| 属性 / 类型 | 50 |
| 关系类型 / 空间 | 30 |
| 实体 / 空间 | 200,000 |
| 关系 / 实体 | 1,000 |
| 查询深度 | 3 跳（path 最多 4 跳） |
| 本体 JSON | 256 KB |

---

## 8. API 草案

> 所有新路由都要有 `summary` + `response_model`；新 tag 在 `api/openapi_meta.py` 加描述。

### 8.1 Workspace

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/workspaces` | 当前用户可见空间列表（含个人空间与 archived 标记） |
| POST | `/api/workspaces` | 创建团队空间 |
| GET | `/api/workspaces/{workspace_id}` | 空间详情（成员数、Agent/应用数） |
| PATCH | `/api/workspaces/{workspace_id}` | 改名/设置（owner/admin；个人空间不可改） |
| POST | `/api/workspaces/{workspace_id}/archive` | 归档（owner/admin；只读门禁） |
| POST | `/api/workspaces/{workspace_id}/restore` | 恢复（owner/admin） |
| GET | `/api/workspaces/{workspace_id}/members` | 成员列表 |
| POST | `/api/workspaces/{workspace_id}/members` | 按用户名添加成员（admin 只能加 member/viewer） |
| PATCH | `/api/workspaces/{workspace_id}/members/{user_id}` | 改角色（owner 才能授 admin/owner） |
| GET | `/api/workspaces/{workspace_id}/members/{user_id}/removal-preview` | 移除前预检（Agent/App/行/cron/channel） |
| DELETE | `/api/workspaces/{workspace_id}/members/{user_id}` | 移除成员（admin；`transfer_to` 解决资源） |
| POST | `/api/workspaces/{workspace_id}/invites` | 创建邀请链接（P2） |
| POST | `/api/workspace-invites/{token}/accept` | 接受邀请（P2） |
| DELETE | `/api/workspaces/{workspace_id}/invites/{invite_id}` | 撤销邀请（P2） |

v1 不提供 `DELETE /api/workspaces/{id}` 物理删除；归档 + 恢复已经覆盖产品需求。

### 8.2 Workspace 文件与共享记忆

文件路由统一前缀 `/api/workspaces/{workspace_id}/files`，`path` 是相对 `shared/` 的规范化路径：

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/files?path=&cursor=` | 列目录/分页 |
| GET | `/files/{path:path}` | 读文件（文本/二进制；大文件 Range 放 P5） |
| PUT | `/files/{path:path}` | 上传/覆盖；覆盖必须带 `If-Match: "<version>"` |
| DELETE | `/files/{path:path}` | 删除（member+，二次确认；软删索引 + backend 删除） |
| POST | `/files/move` | 移动/重命名（member+，带 `If-Match: "<version>"`） |
| POST | `/files/rebuild-index` | 重建索引（owner/admin） |
| GET | `/files/{path:path}/history` | P5：文件历史/审计摘要 |
| GET | `/memory/search?q=&limit=` | Workspace memory 检索 |
| POST | `/memory` | 写入 Workspace memory（append + 去重） |
| DELETE | `/memory/{memory_id}` | 审查/清理（admin） |

约束：

- 读/写按 Workspace 角色；`viewer` 只读；敏感目录 P5 加文件夹 ACL；个人空间不暴露共享文件 API/UI。
- 路径路由用 `{path:path}`；创建可不带前置条件，覆盖/删除/移动必须带 `If-Match: "<version>"`；缺失返回 428 `WORKSPACE_FILE_PRECONDITION_REQUIRED`；不匹配返回 409 `WORKSPACE_FILE_CONFLICT`，不做静默 last-write-wins。`sha256` 只用于内容指纹与 stale 检测，不作为目录的 ETag。
- 单文件在 P2 就设 50 MB 安全上限，超过返回 `WORKSPACE_FILE_TOO_LARGE`；大文件 Range 放 P5。
- 文件本体在 Workspace backend；`workspace_files` 只是索引；索引与 backend 不一致时返回 `WORKSPACE_FILE_INDEX_STALE`，由 `POST /files/rebuild-index`（owner/admin）或 CLI 重建。
- 共享根不暴露 `.octop/`、`auth`、`sessions`、`memory.sqlite`；`MEMORY.md`/`USER.md` 只给创建者和平台管理员；路径规范化拒绝 `..`、绝对路径与 symlink 逃逸。
- 共享根必须纳入 `system_archive` 备份/恢复；归档前缀用 `shared-workspaces/<workspace_id>`，不复用 agent 的 `workspaces/<agent_id>`。

### 8.3 Agent / Thread

现有路由增加 `workspace_id` 字段与过滤，不改变路径：

| 方法 | 路径 | 变化 |
|---|---|---|
| GET | `/api/agents?workspace_id=` | 返回个人 + 空间可见 Agent；`is_owner` 改为"可管理"；平台层 `visibility` 保持上游语义 |
| PATCH | `/api/agents/{id}` | 增加 `workspace_shared`（团队空间 owner/admin）；平台层 `visibility/group_ids` 沿用上游；两者互不覆盖 |
| GET | `/api/agents/{id}/threads` | 增加 `visibility` 过滤；共享会话可读（只读，不返回 thinking/tool payload） |
| POST | `/api/agents/{id}/threads/{thread_id}/share` | 设为 workspace 可见；body 带 `workspace_id`（默认当前空间），写入 audience/shared_by/shared_at |
| DELETE | `/api/agents/{id}/threads/{thread_id}/share` | 取消共享；`visibility='private'`，保留 audience 做审计 |
| POST | `/api/agents/{id}/threads/{thread_id}/fork` | 已存在 fork；共享会话复制到自己的 thread |

MiniApp 应用设置：现有 `PATCH /api/apps/{app_id}`（`UpdateAppBody`）增加 `workspace_default_role: "view" | "edit_data"`；只允许 app owner 或空间 owner/admin 修改，写审计 `miniapp.workspace_default_role`。团队应用创建接口同样接受该字段，未传时用 `view`；Agent 创建应用的工具可传 `edit_data`，默认 `view`。

### 8.4 本体 / 实体

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/workspaces/{workspace_id}/ontology` | 当前 active 本体 |
| PUT | `/api/workspaces/{workspace_id}/ontology` | 保存 draft（owner/admin） |
| POST | `/api/workspaces/{workspace_id}/ontology/publish` | 发布版本（owner/admin；预检） |
| POST | `/api/workspaces/{workspace_id}/ontology/validate` | 校验 JSON/绑定 |
| GET | `/api/workspaces/{workspace_id}/entities` | 搜索/分页 |
| POST | `/api/workspaces/{workspace_id}/entities` | 手工创建 |
| GET | `/api/workspaces/{workspace_id}/entities/{entity_id}` | 详情 + 绑定摘要 |
| PATCH | `/api/workspaces/{workspace_id}/entities/{entity_id}` | 更新 |
| DELETE | `/api/workspaces/{workspace_id}/entities/{entity_id}` | 软删除（owner/admin） |
| POST | `/api/workspaces/{workspace_id}/entities/merge` | 合并（owner/admin；HITL） |
| GET/POST | `/api/workspaces/{workspace_id}/entities/{entity_id}/aliases` | 别名 |
| GET/POST | `/api/workspaces/{workspace_id}/entity-links` | 关系 |
| GET | `/api/workspaces/{workspace_id}/entities/{entity_id}/neighbors` | 邻域 |
| GET | `/api/workspaces/{workspace_id}/data-quality` | 质量问题 |
| PATCH | `/api/apps/{app_id}/tables/{table_key}/entity-binding` | 绑定/解绑 + 模式/映射（edit_structure + admin） |

### 8.5 Agent 工具 / MiniApp SDK

Agent 工具：

```text
workspace_files_list(path?, limit?)
workspace_files_read(path, max_bytes?)        # 默认 256 KB 文本；二进制/超限拒绝
workspace_files_write(path, content, expected_version?)  # 覆盖必须带 version
workspace_files_delete(path, expected_version?)
workspace_memory_search(q, limit?)
workspace_memory_add(text, source?, pii?)
entity_search(type?, q?, limit?)
entity_get(entity_id)
entity_links(entity_id, relation?, direction?)
entity_create(type, key, properties)
entity_update(entity_id, properties, version)
entity_link(relation, src, dst)
entity_merge(winner, losers)        # owner/admin + HITL
ontology_get()
ontology_propose(schema)            # 只产 draft
```

MiniApp SDK：

```text
octopApp.workspace.read(path)        # 只读共享文件；需要 workspace.read 能力位
octopApp.entity.search({ type, q })
octopApp.entity.get(entityId)
octopApp.entity.link({ relation, src, dst })
```

能力位：`workspace.read`（默认关闭，owner/admin 开启）、`entity.read` / `entity.write`（默认关闭；owner/admin 开启；页面不能直接访问实体中心管理 API，也不能写共享文件）。实现位置：`infra/apps/capabilities.py` 的 `ALL_CAPABILITIES` / `LEGACY_CAPABILITIES`、manifest/`me()` 与宿主桥；新能力不能自动授予旧应用。

### 8.6 错误码

新增 `ErrorCode`（同时加 `errors.*` en/zh 与 dashboard `apiErrors.*`）：

| 错误码 | HTTP | 场景 |
|---|---|---|
| `WORKSPACE_NOT_FOUND` | 404 | 空间不存在/不可见 |
| `WORKSPACE_FORBIDDEN` | 403 | 非成员或角色不足 |
| `WORKSPACE_MEMBER_EXISTS` | 409 | 重复添加 |
| `WORKSPACE_LIMIT_EXCEEDED` | 400 | 空间/成员/Agent/文件/记忆超限 |
| `WORKSPACE_LAST_OWNER` | 409 | 降级/移除最后一个 owner |
| `WORKSPACE_ARCHIVED` | 409 | 归档空间的内容写操作 |
| `WORKSPACE_PERSONAL_IMMUTABLE` | 409 | 个人空间邀请/转让/归档/删除 |
| `WORKSPACE_MEMBER_HAS_RESOURCES` | 409 | 移除成员前有未处理 Agent/App/行 |
| `WORKSPACE_AGENT_RUNNING` | 409 | 运行中 Agent 阻止移除/转移 |
| `WORKSPACE_RESOURCE_CONFLICT` | 409 | 目标用户名下有同名 Agent 等 |
| `WORKSPACE_FILE_NOT_FOUND` | 404 | 共享文件不存在 |
| `WORKSPACE_FILE_FORBIDDEN` | 403 | 角色/目录 ACL 不足 |
| `WORKSPACE_FILE_CONFLICT` | 409 | `If-Match` version 不匹配 |
| `WORKSPACE_FILE_PRECONDITION_REQUIRED` | 428 | 覆盖/删除/移动缺少 `If-Match` |
| `WORKSPACE_FILE_TOO_LARGE` | 400 | 超过单文件/空间限额 |
| `WORKSPACE_FILE_INDEX_STALE` | 409 | 索引与 backend 不一致 |
| `WORKSPACE_MEMORY_INVALID` | 400 | 记忆内容/来源/PII 非法 |
| `WORKSPACE_MEMORY_FORBIDDEN` | 403 | 非成员/角色不足 |
| `WORKSPACE_INVITE_INVALID` | 400 | token 无效 |
| `WORKSPACE_INVITE_EXPIRED` | 410 | 邀请过期/用尽 |
| `WORKSPACE_INVITE_FORBIDDEN` | 403 | 角色越权/guest/禁用用户 |
| `THREAD_NOT_SHARED` | 403 | 读写未共享会话 |
| `ONTOLOGY_NOT_FOUND` | 404 | 无 active 本体 |
| `ONTOLOGY_INVALID` | 400 | JSON/类型/关系非法 |
| `ONTOLOGY_VERSION_CONFLICT` | 409 | 并发发布 |
| `ONTOLOGY_BREAKING_CHANGE` | 409 | 破坏性变更未放行 |
| `ENTITY_NOT_FOUND` | 404 | 实体不存在/已删除 |
| `ENTITY_TYPE_UNKNOWN` | 400 | 类型不在本体 |
| `ENTITY_KEY_DUPLICATE` | 409 | key 冲突 |
| `ENTITY_VERSION_CONFLICT` | 409 | `entity_update` 的 `version` 不匹配 |
| `ENTITY_PROPERTY_INVALID` | 400 | 属性类型/必填/枚举 |
| `ENTITY_ENUM_INVALID` | 400 | 枚举值非法 |
| `ENTITY_REF_INVALID` | 400 | `entity_ref` 目标不存在/类型不符 |
| `ENTITY_RELATION_INVALID` | 400 | 关系端点/类型不符 |
| `ENTITY_RELATION_CARDINALITY` | 409 | 基数冲突 |
| `ENTITY_MERGED` | 409 | 写入已合并实体（返回赢家） |
| `ENTITY_SOURCE_CONFLICT` | 409 | 同类型第二个 source |
| `ENTITY_READONLY` | 403 | 非 source 写共享属性 |
| `ENTITY_KEY_IMMUTABLE` | 409 | source 行修改 key 列 |
| `ENTITY_DELETE_BLOCKED` | 409 | 仍有绑定/关系 |

---

## 9. 前端信息架构

### 9.1 Workspace 切换

- 侧栏顶部加 Workspace 切换器：个人空间 + 已加入团队空间；当前空间存 `localStorage`，服务端列表为准。
- 切换空间只改上下文过滤，不重写现有路由；URL 可加 `?workspace=` 便于回链。
- 个人空间不显示"成员/邀请/共享文件/团队记忆"入口，避免误导；只保留个人 Agent、应用和会话。
- Agent 共享 UI 分两组：团队空间内提供"共享到工作区"开关（`workspace_shared`）；平台可见性（`owner/all/groups`）继续走现有用户组分享弹窗。两者不合并成一个"可见性"下拉，避免把组限制专家误改成全实例。

### 9.2 成员页

- 列表：头像、用户名、角色、加入时间、状态；owner/admin 可改角色、移除。
- 添加成员：按用户名搜索已有用户；显示"对方将能看到本空间的 Agent/MiniApp/共享会话"。
- 邀请链接（P2）：选择角色（admin 只能 member/viewer，owner 才能 admin）、有效期、次数；生成后只显示一次明文 token；支持撤销。
- 移除成员：先展示 `removal-preview`（Agent/App/行/cron/channel），要求选择 `transfer_to` 或先处理资源；运行中 Agent 明确提示先停止。
- 权限说明卡：四档角色矩阵摘要；不把应用 ACL 混进空间成员页。

### 9.3 共享文件与共享记忆

**共享文件页**：

- 入口：Workspace 侧栏"文件"；树形浏览 `shared/files`、`shared/knowledge`；支持上传、重命名、移动、下载。
- 顶部说明："这里的文件对空间成员和所有 Agent 可见；Agent 的 SOUL/skills/auth 不在这里。"
- 并发编辑显示 `version` 冲突提示（可附 sha256 指纹）；冲突时提供"重新加载/另存副本"，不静默覆盖。
- 敏感目录（P5）显示锁图标；无权限时目录可见但内容不可读（或按策略隐藏）。
- 每次写/删/移动显示审计入口。

**共享记忆页**（仅团队空间；个人空间不显示）：

- 入口：Workspace 设置 → 记忆；或共享文件页的"团队记忆"Tab。
- 列表：内容摘要、来源（agent/user/file）、作者、置信度、PII 标记、更新时间。
- member+ 可添加；owner/admin 可审查、合并、删除；所有操作二次确认 + 审计。
- 明确区分"团队记忆（Workspace memory）"与"Agent 私有记忆"；不把两者混在一个列表里。
- 记忆写入冲突不静默覆盖：相同/相似条目提示合并或追加。

### 9.4 数据基座页

- 入口：空间设置 → 数据基座；或 MiniApp 详情的"数据绑定"。
- Tab：
  - **本体**：类型/属性/关系列表；JSON 编辑 + 校验；发布按钮（admin）。
  - **实体**：类型筛选、搜索、分页表格；详情抽屉（属性/别名/关系/绑定/审计）。
  - **关系**：按实体查看直接关系；v1 用列表 + 简单图，不引入重型图库。
  - **数据质量**：重复候选、断链、无 source、PII 清单。
- 实体详情显示"来源应用"和"只读属性"，避免用户在错误的地方改数据。

### 9.5 共享会话

- 会话列表加"共享"筛选/徽标；只读会话顶部显示"只读 · 由 X 共享"，提供"复制到我的会话"。
- 共享只读视图只展示消息文本与工具显示名；不展示 thinking、tool args/results、附件下载、trajectory/export 入口。
- 私有会话不显示共享入口，除非创建者操作；个人空间不显示共享入口；IM/MCP 线程不显示共享入口。
- P3b 多用户发言再做输入框与发言人标识；v1 不展示假输入框。

### 9.6 MiniApp 数据绑定

- 应用详情 → 数据 → 表详情增加"实体绑定"：
  - 选择实体类型（来自 active 本体）；
  - 模式 `source/projection`；
  - key 列、属性映射；
  - 预检结果（缺必填、类型不符、重复 key）；
  - 保存需 `edit_structure` + 空间 admin。
- 列表显示"未绑定/已绑定/待修复"；不把绑定失败藏进日志。

### 9.7 i18n / 时区

- 新增 UI 文案进 `dashboard/src/locales/{en,zh}.json`；服务端错误进 `src/octop/i18n/{en,zh}.json` 的 `errors.*`；两边 key 必须对齐（`tests/unit/i18n`）。
- 时间显示继续用 `useServerTimezone()` / `formatServerDateTime`；不要用浏览器本地时区。
- 本体标签用 `{zh,en}`；服务端返回已本地化 label 或双语结构，由前端按当前 locale 选择。

---

## 10. 实施计划与验收

> 任务级拆解、PR 顺序、文件改动地图与勾选清单见 [shared-workspace-implementation-plan.md](./shared-workspace-implementation-plan.md)。本节只保留阶段目标与验收口径。

### 10.1 P1 — Workspace 内核（先做）

范围：

- **PR-00.5 权限模型对齐**：合并上游 user_group 后复核 `is_shared` / `GroupAccess` / `workspace_shared`，更新 §3.3、§4.1/§4.2；给 CI 补 dashboard job。
- 迁移 M+1：`workspaces`（`created_by_user_id`）/ `workspace_members` / 回填字段与个人空间 + owner 成员行；`agents.workspace_shared`；`light_apps.workspace_default_role`（默认 view）；**不迁移 `is_shared` + group grant**。
- `infra/workspaces/`：service、members、access、wiring；`infra/db/repos/workspaces.py`；接入 `RepoBundle`/`SharedServices`。
- 新写入路径：用户/Agent/App/usage/audit 打 `workspace_id`；`ensure_personal_workspace` 覆盖 API、邀请兑换、SSO/OIDC、LDAP、CLI `user add`、`octop init`，并做启动幂等 repair；**Thread 的 `workspace_id` 在 P1 不写，留到共享时（P3）写**。
- `api/routers/workspaces.py` + action registry；`api/common/agent.py` / `infra/apps/service.py` 接入空间角色、viewer 禁聊、`light_apps.workspace_default_role`（默认 view）；**`WorkspacePathPolicy` 覆盖 `api/routers/workspace.py`、`api/routers/agent_files.py`**。
- `AgentCapability` + `AgentAccess.resolve()` + `require_agent_capability()`；新增 `api/routers/agent_route_capabilities.py`，把 `assert_agent_access_row` / `require_agent_owner_row` 的 76 个调用点机械映射到能力（含 terminal、memory、mbti、plugins、agent_tools、acp、teams、goals、autonomy、tasks、skills、subagents、proactive_care、experts），测试枚举所有 Agent 路由防漏登记。
- 前端：Workspace 切换器、成员页、Agent/应用列表按空间过滤；Agent 共享 UI 分成“共享到工作区”和平台可见性（owner/all/groups）两组，不混用一个开关；应用设置提供“空间成员：只读 / 可编辑数据”。
- CLI：`octop workspace list/create/members`（offline）可后置。

验收：

- 旧 v52 水位库迁移后：每个 member（含 disabled，排除 guest）有个人空间 + owner 成员行；Agent/应用/会话全部回填；单用户访问不变；**组限制专家迁移后仍只对原组可见**。
- 两用户同空间：member 能看到 workspace Agent；viewer 不能发起对话；member 不能改别人的 Agent；admin 不能动 owner/其他 admin。
- 空间 owner/admin 能管理成员与 Agent；最后一个 owner 不能被降级；成员移除前资源转移 guard 生效；删除最后一个 owner 账号被拒绝；`octop init` / LDAP / 邀请创建的用户都有个人空间。
- 文件路径：viewer/member 读 `MEMORY.md`/`USER.md`/`.octop/auth` 返回 403；member 可写普通内容文件、不能写别人的 `SOUL.md`/`skills/`；`shared_workspaces/` 不能被 host picker 浏览或在删 Agent 时被 rmtree。
- MiniApp：默认 `workspace_default_role='view'` 时 member 写数据 403；app owner 改为 `edit_data` 后 member 可写；显式协作者可在天花板内提升（默认 view 的应用给某 member `edit_data`），viewer 永远只读；团队应用创建向导默认选中 view，Agent 创建时未指定也用 view；宿主 Agent 不在当前空间时创建返回 `WORKSPACE_RESOURCE_CONFLICT`。
- CI `make all` + dashboard job 全绿；本机只跑定向测试；真机两用户验收；迁移幂等测试；单用户回归测试。
- 行为测试覆盖 403/404，不只断言服务层返回值。

### 10.2 P2 — 共享文件树与 MiniApp

范围：

- 迁移 M+2：`workspace_files` + `workspace_invites`；`shared_workspaces/<id>/shared/` 懒创建；备份/恢复覆盖共享根与 `memory/`（memory 快照、成员/个人空间 remap）。
- `infra/workspaces/files.py`：`WorkspaceFileService`（list/read/write/move/delete、version If-Match、sha256 指纹、428/409、索引重建）。
- Agent 工具：`workspace_files_list/read/write/delete`；共享根与 Agent 私有根分离；`WorkspacePathPolicy` 路径分类；读工具默认 256 KB 文本上限，二进制/超限拒绝。
- Agent 私有文件读写规则；系统文件/User memory 保护；审计。
- `light_apps.workspace_id`、应用列表/详情/ACL 叠加空间角色；应用访问与 Agent 共享范围解耦。
- MiniApp SDK `workspace.read` 能力位（`infra/apps/capabilities.py`，默认关闭，旧应用不自动获得）；外部协作者/guest 永远不返回共享文件。
- 桌面空间加入 Workspace；共享应用可见；同空间应用换托管 Agent 有 guard。
- 邀请链接（owner/admin 创建、token hash、过期/次数/角色限制）；成员移除 guard 已在 P1。
- 共享根 host 隔离：`shared_workspaces/` 加入 `host_dirs` denylist 与 `_safe_agent_dir`；`workspace_dir` 不得落在共享根；`ws_` agent id ban 落到 `validate_custom_agent_id`。
- 备份：`system_archive` 覆盖 `shared_workspaces/<id>/shared`；`memory.sqlite` 是可重建索引，可选快照；恢复时 remap `workspace_members`/个人空间/三张表的 `workspace_id`。

验收：

- member 能在 `shared/files` 上传/编辑/移动文件；viewer 只读；用旧 version 写入返回 409，不静默覆盖；目录移动不丢子树索引。
- Agent 工具能读/写共享根；Agent 的 `.octop/`、auth、sessions 不可通过共享根访问；50 MB 文件读工具不会直接塞进 prompt。
- Agent 私有文件仍按 `agent_id` 隔离；共享文件操作有审计。
- member 能打开共享 MiniApp，按 `workspace_default_role`/显式 ACL 写数据（默认 view 时只读），包括托管 Agent 为 private 的应用；viewer 只读；外部协作者访问共享文件/记忆/实体 → 403。
- 外部协作者仍能访问被共享应用，但访问 `/api/workspaces/*` 返回 403。
- 应用列表不重复、不遗漏；同空间 Agent 交接后应用仍可用。
- 邀请链接可创建/撤销/接受；过期、用尽、角色越权、归档空间、禁用用户、guest 均被拒绝。
- 备份 → 恢复后共享文件、`workspace_files` 索引、Workspace memory 一致；旧用户被 remap 后成员/个人空间不丢。
- CI `make all` + dashboard job（`tsc -b` / `npm run lint` / `npm run test` / `npm run build`）全绿；`test_db_pool.py` 断言 M+2；本机只跑定向测试，真机做两用户验收。

### 10.3 P3 — 共享会话与共享记忆

范围：

- `threads.workspace_id` 只在共享时写入（私有为 NULL）；`visibility` / `shared_by` / `shared_at`；共享/取消共享 API 接收目标 `workspace_id`；列表过滤。
- 拆 `_require_thread_read` / `_require_thread_write`；共享读只开 history/projection；trajectory/export/context-usage/artifacts 保持 creator-only；fork 仅 member+。
- `WorkspaceMemoryService` + Agent 工具 `workspace_memory_search/add`；`workspace_memory_entries` 主表（来源/作者/置信度/PII/审查）+ FTS；可选 `Memory` 语义索引（`workspace_<workspace_id>`）；只对团队空间启用；调用者身份解析（dashboard/IM/HITL/cron）明确，cron/subagent 不静默回退创建者。
- `Memory` 索引 SQLite 用 `shared_workspaces/<id>/memory/memory.sqlite`，PG 复用控制面 DSN + 独立 namespace；它是可重建索引，不参与备份真相；v1 不做自动 prompt 注入。
- Workspace memory 审查/清理入口；共享记忆与 Agent 私有记忆分开展示；`atom_id IS NULL` 的重索引任务。
- `MEMORY.md` / `USER.md` 保持 owner-only；per-user 记忆不做。
- P3b（已补）：`thread_members` + `last_read_seq`、共享线程发言者身份、成员参与与按用户未读、HITL（发起者/空间 admin）、限流。

验收：

- 创建者共享 thread 后，同空间 member 能读历史（仅消息文本 + 工具显示名）；POST 返回 403；member 可 fork 生成自己的 thread；共享成员对 rename/delete/rebind/mark-read/trajectory/export 仍 403。
- 私有 thread 对同空间成员不可见；viewer 能读共享 thread；IM/MCP 线程不能被设为 workspace 共享。
- Workspace memory 可被同空间不同 Agent 检索；Agent memory 不被其他 Agent 检索；`MEMORY.md`/`USER.md` 仍 owner-only；非成员（含 instance Agent 的外部使用者）读写 Workspace memory → 403。
- Workspace memory 以 `workspace_memory_entries` 为主表，**不写** `agents/<id>/memory.sqlite`；`Memory` 索引可删可重建；Workspace 归档/删除有 guard；备份恢复后从主表重索引。
- Workspace memory 写入带来源/作者/置信度/PII；owner/admin 可审查/清理；操作有审计；`atom_id IS NULL` 有重索引任务；cron/subagent 写入按显式策略，author_user_id 为 NULL + source_kind='agent'。
- 不出现"共享工作区后老板自动能读所有私聊"的行为。
- CI `make all` + dashboard job 全绿；本机只跑定向测试。

### 10.4 P4 — 数据基座 / Entity Center

范围：

- 迁移 M+4：本体/实体/别名/关系/source/binding 表；`entities` key partial unique active；`entity_links` partial unique + src/dst 索引；`entity_bindings(entity_id)` 索引；`light_app_tables` 绑定列。
- `infra/ontology/`：schema、validator、entity service、binding service、`EntityLabelResolver`。
- `entity_ref` 列类型；MiniApp 写入/导入接入；跨应用引用；source 行 key 列默认不可改；同 workspace 校验。
- 行写入与实体 upsert 通过 `LightAppRepo` 的 `conn=` seam 共用同一事务。
- API + Agent 工具 + MiniApp SDK 能力位（`entity.read`/`entity.write`，`infra/apps/capabilities.py`）；公开/guest 不展开实体标签。
- 前端数据基座页 + 应用数据绑定 UI。
- 本体导入/导出（单空间）。

验收：

- 建 `customer` / `order` 本体；客户台账表为 `source`；订单台账 `entity_ref` 指向客户。
- 新建客户行自动建实体并绑定；重复 key 拒绝；订单引用不存在的客户拒绝；跨 workspace entity_id 拒绝。
- 第二个 source 绑定同类型被拒绝；projection 写共享属性返回 `ENTITY_READONLY`。
- 合并两个客户后，旧 id 读取解析到赢家，写入返回 `ENTITY_MERGED`；关系/绑定迁移正确；合并后可用旧 key 新建实体（partial unique 生效）。
- `entity_update` 旧 version 返回 `ENTITY_VERSION_CONFLICT`。
- 外部协作者/公开链接看不到实体标签；PII 按角色脱敏。
- 1 万行导入 + 1 万实体 upsert 在目标时间内完成（p95 目标在实现时定，先记录基线）；neighbors 走 `entity_links` dst 索引，不做全表扫。
- 行+实体同事务失败回滚；key 列修改返回 `ENTITY_KEY_IMMUTABLE`。
- CI `make all` + dashboard job 全绿；`tests/unit/db/test_db_pool.py` 断言 M+4；本机只跑定向测试。

### 10.5 P5 — 治理与硬化

- 配额、预算、限流、数据质量告警、Pack 导出/导入、跨空间复制。
- 指标面板、审计查询、批量修复工具。
- 不在前四期承诺。

### 10.6 测试策略

- 单元：角色矩阵（表驱动）、迁移幂等、本体校验、key 规范化、合并、绑定事务；共享文件 version/If-Match；Workspace memory 主表/FTS/索引重建/来源/去重/权限；`share_guard`（workspace_shared vs group grant）。
- 集成：两用户同空间 → 共享文件树 → 共享 Agent → 共享 MiniApp → Workspace memory → 跨应用实体；权限 403/404；共享 thread 只读/写操作 403；组限制专家回归。
- 迁移：先完成 PR-00 base 收敛（旧 v31/v52 桥接）；再从 base 真实形态迁移；重复执行 M+1/M+2/M+3/M+4；PostgreSQL 变体至少跑迁移 SQL 语法测试；迁移 PR 按编号升序合并。
- 前端：Workspace 切换、成员页、共享文件页、共享记忆页、数据绑定表单；不新增绕过 `api/` 的 fetch；CI 跑 `tsc -b`、`npm run lint`、`npm run test`、`npm run build`。
- 跨平台：按 AGENTS.md §7 使用 `tmp_path`、`fake_bin_path`，不硬编码 POSIX 路径；Windows 大小写不敏感文件系统上验证 `workspace_files` 路径唯一性。
- i18n：新错误码与 UI key 双端对齐；`uv run pytest tests/unit/i18n -q`。

### 10.7 出门条件

按 2026-11-26 评审决定：

- 本机不跑 `make all`、跳过 pre-commit 钩子；提交用 `SKIP_PRECOMMIT=1 git commit ...`。
- 推送前跑 **`make precommit-backend`**（PR-00.5 新增：后端 `format-all` + lint + typecheck + `test-affected`；不含 dashboard build）；前端跑 `npx tsc -b && npm run lint && npm run test`。dashboard build 交给 CI dashboard job。
- **CI 当前只跑后端**（`.github/workflows/ci.yml` 的 lint/typecheck/test，没有 npm）：P1 前必须给 CI 增加 dashboard job（`tsc -b`、`npm run lint`、`npm run test`、`npm run build`），否则含 `dashboard/` 的 PR 不得跳过 pre-commit；不能把“CI 兜底”当成已经存在的事实。
- CI 跑全量 `make all` + dashboard job + 双平台测试，必须绿；PostgreSQL 目前不在 CI 服务里，需在真机/专用环境跑迁移，作为独立出门项。
- 真机做两用户/两角色手工验收 + 迁移实测，反馈必须回来并修复。

分阶段命令见实施计划 §7.1；不能拿本机定向测试当合并依据。

---

## 11. 风险与需要拍板的决策

### 11.1 主要风险

| 风险 | 影响 | 缓解 |
|---|---|---|
| Base 分支未合入 | PR 无法对 develop 开；迁移撞号 | PR-00 硬门槛；每期迁移 PR 前重查 upstream |
| **上游用户组模型撞车** | 组限制专家被放大成全实例；`visibility` 字段语义冲突 | PR-00.5 权限模型对齐；`workspace_shared` 与 `is_shared`+group grant 正交；组限制专家回归测试 |
| **前端门禁缺失** | dashboard 构建/类型/格式/单测坏了也能合并 | CI 增加 dashboard job；含 `dashboard/` 的 PR 不得 skip pre-commit |
| 共享根误删/备份遗漏 | 文件丢失；备份缺目录；删 Agent 误删共享根 | 独立 `shared_workspaces/` 根；`host_dirs`/`_safe_agent_dir` denylist；`ws_` agent id ban；system_archive 备份/恢复测试 |
| 权限回归 | 86 条应用路由 + Agent/文件/会话路由，漏一处就是越权 | 单内核 + action registry + 行为测试；P1/P2 分阶段；Agent 能力枚举 + 路由登记表 |
| 迁移失败 | 既有库无法启动/数据错位 | additive migration + 幂等 helper + v52/v31 fixture + PG 语法测试；迁移 PR 升序合并 |
| 共享记忆污染 | Workspace memory 把错误/隐私事实扩散到所有 Agent | 来源/作者/置信度、审计、owner/admin 审查/清理、去重；Agent memory 隔离 |
| Memory 索引与主表不一致 | atom 有、entry 无或反之 | 主表是唯一真相；`atom_id IS NULL` 重索引；索引可删可重建 |
| 共享文件并发/泄露 | 多人/多 Agent 同写冲突；敏感文件进共享根 | version/If-Match、409 冲突、目录 ACL、审计、禁止运行时文件；工具读上限 |
| 双写冲突 | 应用行与实体属性不一致 | 一个类型一个 source；同事务；非 source 只读；数据质量页 |
| 会话共享越界 | 私有对话/轨迹被同事看到 | 默认 private；共享需显式；读/写 helper 拆分；trajectory/export creator-only；admin 不默认读私聊 |
| Connector 凭据混用 | 共享 Agent 用了成员个人凭据 | v1 固定创建者凭据 + UI 标注 + 审计；成员移除/转移时显式重绑 |
| 本体过度设计 | 做了没人用 | 3–5 个类型、一个垂直切片、无图数据库/OWL/市场 |
| 计费不清 | 工作区用量记到个人 | `usage_log.workspace_id` + `billing_subject`；先记录后收费 |

### 11.2 决策记录（#3/#11/#12 已确认）

| # | 决策 | 推荐 | 备选 |
|---|---|---|---|
| 1 | Workspace 角色档位 | **owner/admin/member/viewer 四档** | 加 `editor` 五档；或只做 owner/member |
| 2 | 共享会话第一版 | **只读共享 + fork（P3a）** | 直接多用户同帖发言（P3b 工作量大） |
| 3 | 共享记忆 | **已确认（2026-11-26）：Workspace memory（团队共享）+ Agent memory（Agent 私有）+ User memory（owner-only）；不做 per-user** | 把所有 Agent memory 合并成一个共享库 |
| 4 | 空间角色天花板 | **成员的应用权限不得超过空间角色；应用默认角色（`workspace_default_role`）默认 view、可设 edit_data；显式协作者可在天花板内调整；外部协作者不受限** | 显式 app ACL 可突破天花板 |
| 5 | 实体权威 | **一个实体类型一个 source 应用；其他 projection/reference** | 多应用同时写共享属性（冲突风险高） |
| 6 | 实体中心存储 | **关系表 + 递归 CTE，`entity_*`** | 引入 Neo4j / `graph_*` 双存储 |
| 7 | 跨空间共享 | **v1 不做；平台层受众继续用 `is_shared` + group grant，workspace 共享用 `workspace_shared`** | 现在就做 `resource_grants` |
| 8 | 计费主体 | **共享 Agent 记 workspace；个人 Agent 记 user** | 一律记创建者 |
| 9 | guest 是否可入空间 | **不可；guest 仍 app-scoped** | 工作区级 guest 成员 |
| 10 | 工作区删除 | **已确认（2026-11-26）：归档 + 资源转移 guard；v1 不物理删** | 直接级联删除 |
| 11 | 共享文件树 | **已确认（2026-11-26）：`shared_workspaces/<id>/shared/` 共享内容根 + Agent 私有根；不扁平合并；禁止 `ws_` agent id** | 把所有 `agents/<id>/` 合并成一个根 |
| 12 | 运行时状态 | **已确认（2026-11-26）：auth/sessions/checkpoints/cache 不共享，留在 Agent 私有根** | 把 `.octop/` 放进 shared |
| 13 | Owner 模型 | **已确认（2026-11-26）：`created_by_user_id` 仅审计；owner 由 `workspace_members` 决定；最后 owner 不可降级** | 保留单一 `owner_user_id` |
| 14 | 个人空间 | **已确认（2026-11-26）：系统维护的真实 workspace；协作能力仅团队空间；随用户删除** | 用 `workspace_id=NULL` 表示个人 |
| 15 | 邀请 | **已确认（2026-11-26）：P2 做邀请链接；P1 先支持按用户名添加** | 延后到 P5 |
| 16 | Workspace memory | **二次评审：控制面 `workspace_memory_entries` 主表 + FTS 为真相源；`Memory` 是可选、可重建的语义索引；仅团队空间；v1 无自动注入** | 继续用 `Memory` 为真相 + sidecar 控制表（跨 store 一致性成本高） |
| 17 | 本机验证 | **二次评审：本机不跑全量、提交仍用 `SKIP_PRECOMMIT=1`；推送前跑 `make precommit-backend` + 前端 tsc/lint/test；CI + 真机实测为合并门槛** | 本机 `make all` 全绿；或完全跳过本机门禁 |
| 18 | Agent 共享模型（二次评审） | **平台层 `is_shared` + `resource_group_grant` 保持上游语义；工作区层新增 `workspace_shared`，两者正交；不再新增单一 `visibility` 枚举** | 单一枚举 `private/workspace/instance`（会与上游 API 撞名并可能绕过 group grant） |
| 19 | 组限制专家迁移 | **`is_shared=1` 的专家迁移后实际受众不变；`workspace_shared` 默认 0；访问必须继续走 `GroupAccess`** | 把 `is_shared=1` 直接当全实例 |
| 20 | CI 前端门禁 | **P1 前给 CI 增加 dashboard job；否则含 `dashboard/` 的 PR 不得 skip pre-commit** | 继续只靠本机 pre-commit |
| 21 | 会话受众 | **`threads.workspace_id` 只在共享时写入；私有 thread 为 NULL；迁移不回填；共享读只开 history/projection** | 创建时按 Agent/调用者 workspace 写，再做迁移回填 |
| 22 | 文件并发 | **`If-Match` 用 `workspace_files.version`；sha256 只做指纹；目录也有 version** | 用 sha256 做 ETag（目录无法表达） |
| 23 | 实体 key 唯一 | **`entities` key 只对 `status='active'` 唯一** | 普通 UNIQUE（合并/软删后无法复用 key） |
| 24 | MiniApp 成员默认权限（二次评审） | **应用级 `light_apps.workspace_default_role`（view/edit_data，默认 view）+ 工作区天花板 + 显式协作者**；显式协作者可在天花板内提升，不能超过 | 纯 member=edit_data（无法整应用只读）或纯 view（成员永远无法编辑） |

除已确认项外，若还要改 #1/#2/#4/#5/#6/#7/#8/#9/#18–#24，先改本文对应小节与测试，再开工。

### 11.3 明确不做

- 不做多租户、公开工作区、工作区市场。
- 不把平台层用户组可见性（`is_shared` + group grant）与工作区共享（`workspace_shared`）合并成单一 `visibility` 枚举。
- 不做同一 Agent 内的 per-user 私有记忆。
- 不把 `sessions`、checkpoints、`.octop/auth`、缓存放进共享树。
- 不把 Agent memory 合并成 Workspace memory；两层独立命名空间。
- 不做同一 thread 多用户实时协同（P3b 前）。
- 不做 OWL/RDF/SPARQL/图数据库。
- 不把 MiniApp 行数据迁到实体中心；不双写。
- 不新增平台级 EventBus；不重写现有事件平面。
- 不为了共享工作区重写 Dashboard 路由或 MiniApp 沙箱。

---

## 12. 关键设计约束（实现前必读）

> 前 11 节描述"要做什么"；本节描述"**什么不能做、为什么、在哪强制**"。
> 约束分两类：**硬约束**违背了就必须停下来重设计；**分期约束**是当前版本的选择，后续可以改，但必须先改本文与测试，不能直接改代码。

### 12.1 硬约束：架构与部署

| # | 约束 | 为什么 | 强制点 / 验收 |
|---|---|---|---|
| A1 | **单进程、无外部队列** | [ADR 001](./adr/001-single-process-model.md)：重启后状态可从 DB 重建；不引入 Redis/Celery/独立 worker | 新代码不得起后台服务/线程池外的进程；阻塞调用走 `asyncio.to_thread` / `run_in_executor`；复用 APScheduler 与现有 event worker |
| A2 | **单实例、非多租户** | README 与产品架构的边界；Workspace 是协作范围，不是租户安全边界 | 不新增 `tenant_id`、不按 Workspace 分库；平台管理员可见全部；文档/文案不得承诺租户隔离 |
| A3 | **依赖向内** | `AGENTS.md §5`：`infra/` 不得 import `api/`、`cli/`、`launch.py`；路由只做 HTTP 适配 | `infra/workspaces/`、`infra/ontology/` 只依赖 `infra/` 与 `octop.config`；路由不得写域规则；用 import-linter/测试兜底 |
| A4 | **不新增第二套事件、调度、存储** | [event-model.md](./event-model.md)：五类事件平面已够用；新总线/新调度器/新 DB 会带来双真相 | Workspace/Entity 变更写 `audit_log` + 现有 `notifications`/WS 帧；不建 `workspace_events`；不建第二个 scheduler；不建第二个 control DB |
| A5 | **共享内容根，不合并运行时根** | 共享文件树与共享记忆是产品需求；但 `auth`/`sessions`/checkpoints/Agent 私有记忆必须隔离。扁平合并 `agents/<id>/` 会串凭据、串会话、破坏远程后端路径规则 | 共享根显式放在 `~/.octop/shared_workspaces/<workspace_id>/shared/`；Agent 私有根仍在 `agents/<id>/`；`.octop/` 永不进共享树；不把多个 `agents/<id>/` 合成一个目录；不复用 `~/.octop/workspaces/`；`shared_workspaces/` 加入 `host_dirs` denylist 与 `_safe_agent_dir`，禁止 `workspace_dir` 落在其下 |
| A7 | **前端构建不能只靠 pre-commit** | 本机策略允许 skip pre-commit；CI 当前没有 dashboard job，前端会无门禁 | P1 前给 CI 增加 `tsc -b` / `npm run lint` / `npm run test` / `npm run build`；否则含 `dashboard/` 的 PR 不得 skip |
| A6 | **不重写 MiniApp 沙箱与协议** | 现有双层 iframe、CSP、`window.octopApp` 是安全边界；重写会把风险扩散到整个平台 | Workspace 只改变"谁能打开应用"；不改 `buildSrcDoc`/wrapper/CSP；新增实体能力走能力位与宿主桥 |

### 12.2 硬约束：数据与事务

| # | 约束 | 为什么 | 强制点 / 验收 |
|---|---|---|---|
| B1 | **控制面 DB 唯一，SQLite/PostgreSQL 同构** | [ADR 002](./adr/002-database-backends.md)；迁移成对、备份/恢复、双栈测试都依赖同构 | 每个迁移必须有 `.sql` + `.pg.sql`；`migrate.py` helper 与 SQL 等价且幂等；`tests/unit/db/test_db_pool.py` 断言版本；CI 目前没有 PG 服务，PG 迁移/行为在真机或专用环境跑 |
| B2 | **资源表 ID 约定** | `AGENTS.md §7`：API/路径/子表用公开字符串 id；整数 `id` 只做内部主键 | 新表 `workspaces.workspace_id`、`entities.entity_id`、`entity_links.link_id` 等；子表 `REFERENCES parent(public_id)`，**不 FK 整数 `id`** |
| B3 | **只做 additive migration** | SQLite 不能自由 drop/alter；v52 线上库不能重来；回滚靠代码回退而不是反向 DDL | 新列可空或带默认；不强制 `workspace_id NOT NULL`；不重建大表；迁移可重复执行；用 v52 fixture 跑迁移测试 |
| B4 | **行写入与实体写入同一事务** | 行在、实体不在（或反之）会产生双真相；后台补偿不是默认方案 | 给 `LightAppRepo` 的 `append/update/delete/replace` 写方法加 `conn=` seam；`AppService` 行写入 + 行历史 + `data_version` + `EntityBindingService` upsert 共用一个 `db.transaction()`；批量导入按批事务；禁止"先写行、后台补实体" |
| B5 | **一个实体类型只有一个 source 应用** | 多应用同时写共享属性必然冲突；主数据必须有唯一写入口 | `entity_type_sources UNIQUE(workspace_id, type_key)`；`entity_mode='source'` 只能一个表；第二个 source 返回 `ENTITY_SOURCE_CONFLICT`；非 source 写共享属性返回 `ENTITY_READONLY` |
| B6 | **应用行仍是应用字段的权威源** | MiniApp 是投影/装配层，不是业务 DB；Entity Center 不能替代它 | Entity 只存 ontology 声明的共享属性；应用私有列留在 `light_app_rows`；不做"把行迁到实体表"的反向迁移 |
| B7 | **实体合并不重写应用行** | 跨应用批量改 `values_json` 不可逆、代价高、易漏权限 | 合并只写 `merged_into`、迁移绑定/关系/别名；读取沿 `merged_into` 解析；写入旧 id 返回 `ENTITY_MERGED`；不批量改行 |
| B8 | **不改变 `reference` 的语义** | 旧应用依赖"同应用内引用 + 目标行删除守卫"；偷偷加跨应用能力会破坏校验与公开面 | `reference` 保持同应用；跨应用用新的 `entity_ref`；两者在 schema/UI/校验/导出中明确区分 |
| B9 | **Entity Center 不引入图数据库/OWL/GraphRAG** | 第一版目标是主数据与跨应用引用，不是知识图谱；引入 Neo4j/推理机会显著增加运维与一致性成本 | 只用 SQLite/PG 关系表 + 递归 CTE；`entity_*` 不建 `graph_*` 平行表；LLM 抽取/GraphRAG 后置，复用同一实体/关系 |
| B10 | **`workspace_files` 是索引，不是文件本体** | 文件内容在 backend；把 DB 当文件存储会撑爆 control DB，且与远程后端不一致 | `workspace_files` 只存 path/sha256/version/size 元数据；内容读写走 backend；索引可重建；不一致返回 `WORKSPACE_FILE_INDEX_STALE`；`If-Match` 用 version |
| B11 | **实体 key 只对 active 唯一** | 合并/软删除行保留 key；普通 UNIQUE 会让同 key 实体无法重建 | `entities` 用 `(workspace_id, type_key, entity_key) WHERE status='active'` partial unique；补关系/绑定查询索引 |
| B12 | **迁移按编号升序合并** | `run_migrations` 只应用 `version > current`；乱序合并会让较小编号永久跳过，`_reconcile_pre_squash_schema_version` 还会把开发库水位降回去 | P2/P3/P4 的迁移 PR 必须按编号升序合并；并行只用于开发，不用于合并顺序；每次合并前重查 `_discover()`。如果要让 P2/P3/P4 迁移并行合入，优先合并成一个 post-P1 migration（未发布、additive） |

### 12.3 硬约束：权限与安全

| # | 约束 | 为什么 | 强制点 / 验收 |
|---|---|---|---|
| C1 | **单一授权内核 + 能力枚举** | 身份 v3 的教训：规则必须落到强制点；86 条应用路由 + Agent/文件/会话路由，分散判断必漏 | `infra/workspaces/access.py` 统一解析 Workspace 动作；Agent 用 `AgentCapability` + `AgentAccess.resolve()`，路由调用 `require_agent_capability()`；MiniApp 数据仍只走 `app_access.authorize()`（`infra/apps/access.py:162`）；路由禁止 `if role == ...`；新路由必须在 action registry / `agent_route_capabilities` 登记 |
| C2 | **Workspace 角色是成员的天花板，应用默认角色在其内** | 空间 admin 必须能一键把成员降为只读；外部协作者又需要独立于空间的 app ACL；应用创建者需要能建自己的应用；敏感应用需要整应用只读 | `ceiling = map(workspace_role)`；`base = explicit_collaborator_role or light_apps.workspace_default_role`（默认 view）；`effective = min_rank(ceiling, base)`；显式协作者可在应用默认之上提升到天花板，但不能超过；外部协作者/guest 不受天花板约束；member/owner/admin 且是 `app.owner_user_id` 时保留 app owner（创建者例外），viewer 例外仍为 view；显式协作者不能把 owner/admin 降到 owner 以下；行为测试覆盖 403 |
| C3 | **平台管理员 ≠ Workspace admin** | 平台管理员绕过全部 ACL；Workspace admin 只应在该空间内获得 owner 等价管理权 | 给 `app_access.authorize()` 增加显式 `workspace_admin` 标志，只放行 owner-only 动作；**禁止**把 `is_admin=True` 传给空间 admin，**禁止**改 `light_apps.owner_user_id` 来伪造 owner；空间 admin 不默认获得 terminal、`.octop/auth`、sessions、`MEMORY.md`/`USER.md` |
| C4 | **私有会话默认私有** | "共享工作区"不等于"老板能看所有私聊"；默认共享会造成不可逆的信任损失 | `threads.visibility='private'` 默认；仅创建者与平台管理员可读；空间 admin 不自动获得私有会话；共享必须显式操作并写审计 |
| C5 | **共享会话不能超过 Agent 共享范围** | 把 private Agent 的会话共享出去会绕过 Agent 的可见性边界 | `threads.visibility='workspace'` 仅当 `threads.workspace_id IS NOT NULL` 且 Agent `workspace_shared=1` 或 `is_shared=1`（后者仍需 GroupAccess）；**每个读者也要能访问该 Agent**；服务层校验，不靠 UI 隐藏 |
| C13 | **不能绕过上游用户组** | PR-00 后 `is_shared=1` 可能被 group grant 收窄；workspace 角色不能放大它 | 所有 instance/groups/all 判定走 `GroupAccess` / `expert_visible_to()`；行为测试覆盖组限制专家 |
| C14 | **线程读/写权限拆分** | `_require_thread` 同时保护改名、删除、rebind、轨迹导出；直接放宽会变成越权 | 新增 `_require_thread_read` / `_require_thread_write`；共享读只开 history/projection；trajectory/export/context/artifacts/rename/delete/rebind/mark-read 仍 creator-only |
| C15 | **共享根必须防 host 路径旁路** | `/api/filesystem` 对所有登录用户开放；`agent_host_data_dirs` 会删用户配置的 workspace_dir | `shared_workspaces/` 加入 `_is_denied_host_path` 与 `_safe_agent_dir`；`workspace_dir` 落在共享根时拒绝创建/删除；`ws_` agent id ban 落到 `validate_custom_agent_id` |
| C6 | **Guest/外部协作者仍 app-scoped** | 身份 v3 已定：guest 只持 `participate`；外部邀请按应用发放；Workspace 成员是平台成员概念 | guest 不能成为 `workspace_members`；外部协作者不能访问 `/api/workspaces/*`；公开链接只读且不展开实体标签 |
| C7 | **连接器凭据归属必须显式** | 共享 Agent 静默使用当前发言成员的个人 connector = 凭据越权与审计黑洞 | v1 共享 Agent 固定使用创建者的 connector（`_connector_uid_for`，`manager.py:3830`）；UI 标注归属；连接器调用写审计；空间级 connector 绑定后置 |
| C8 | **PII / 公开面不泄露实体数据** | Entity Center 跨应用聚合，天然比单应用更容易泄露；公开链接是 bearer token | 实体属性 PII 按 Workspace 角色脱敏；`entity_ref` 在公开/guest 面只返回不透明 id 或本地标签；跨应用读实体需同时满足 app 行权限与实体类型权限 |
| C9 | **系统文件不可共享写** | `.octop/`、`memory.sqlite`、`.octop/auth`、sessions、`MEMORY.md`/`USER.md` 是凭据/记忆/运行时/个人画像，不是内容 | `WorkspacePathPolicy` 统一分类；系统文件与 User memory 只给创建者和平台管理员；空间 admin 不是创建者时不默认获得正文；所有写入写审计；不把路径规则散落在路由里 |
| C10 | **不得伪造 ownership** | `created_by_user_id`、`agents.user_id`、`light_apps.owner_user_id` 是审计与计费依据；改它来"实现共享"会污染历史与权限 | Workspace 共享用成员/角色/可见性表达；不把 `user_id`/`owner_user_id` 改成空间管理员来伪造权限；成员移除时的资源转移是显式动作，必须写 old/new 审计，并由目标 member+ 接手 |
| C11 | **共享文件写入必须带版本** | 多人/多 Agent 并发写共享文件；last-write-wins 会丢数据且无法追责 | `WorkspaceFileService` 要求 `If-Match: "<version>"`；冲突返回 409；写/删/移动写审计；不静默覆盖；目录也要 version |
| C12 | **Workspace memory 写入必须带来源** | 团队记忆会扩散到所有 Agent；没有 provenance 无法审查、回滚或判断可信度 | 每条记忆带 `source_kind/source_ref/author/confidence/pii`；owner/admin 可审查/清理；写操作审计；调用者身份显式解析 |

### 12.4 硬约束：运行时与异步

| # | 约束 | 为什么 | 强制点 / 验收 |
|---|---|---|---|
| D1 | **P3a 不改 dashboard session key** | session key 含 user id；改它要同时改 `sessions`、`threads`、HITL、IM、历史投影，风险远超"共享只读" | P3a 只扩 `_require_thread_read`；不新增 room session；不把 `threads.user_id` 改成空间；P3b 单独迁移 + 测试 |
| D2 | **线程执行锁仍是唯一串行点** | 同一 thread 并发跑两个 turn 会破坏 checkpoint/记忆/HITL | 沿用 `_thread_execution_lock(agent_id, thread_id)`（`manager.py:1214`）；P3b 多用户发言也必须走同一把锁；不引入第二套锁 |
| D3 | **Workspace memory 与 Agent memory 分离** | Workspace memory 是团队事实；Agent memory 是 Agent 人格/工作上下文；合并会串味、串 checkpoint、污染团队记忆 | Workspace memory 用控制面 `workspace_memory_entries` 主表；`Memory`（`workspace_<workspace_id>`）只是可选索引；Agent memory 保持 `agent_id`（`manager.py:185`）；不合并 `memory.sqlite`；per-user 记忆明确不做；仅团队空间启用 |
| D4 | **所有内容文件 I/O 走 BackendWorkspace 或 WorkspaceFileService** | 本地/Docker/COS/S3/OSS 的路径规则不同；直接 `Path.write_text` 会绕过虚拟路径与远程后端 | Agent 私有文件用 `HarnessAgent.workspace` / `require_running_workspace`；共享文件用 `WorkspaceFileService`，内部直接使用 `resolve_backend()` 的 `BackendProtocol` + 自己的 POSIX 路径策略，不包 `BackendWorkspace`；不在 `infra/workspaces` 里拼 `~/.octop/agents/...` 或 `shared/...` |
| D5 | **异步函数里不做阻塞 I/O** | 单进程 asyncio 被阻塞会拖垮所有用户 | 文件/DB/网络阻塞调用走 `asyncio.to_thread` / `run_in_executor`；长任务不占事件循环；按 `AGENTS.md §8` |
| D6 | **共享 Agent 的运行时身份不随发言者漂移** | 同一 Agent 的模型、工具、连接器、记忆若随成员变化，结果不可复现、审计不可解释 | Agent 配置与 connector 归属固定为创建者/空间；发言者身份只进入会话消息与权限判断；P3b 才引入发言人上下文 |
| D7 | **`threads.workspace_id` 只在共享时写入** | 创建时写会把私有会话/instance 外部会话错误归因到团队空间 | 私有 thread 为 NULL；迁移不回填；`POST /share` 选目标 workspace；共享列表同时校验 audience 与成员身份 |
| D8 | **Workspace memory 工具身份显式** | 工具在 cron/subagent/HITL 下没有“当前用户”；静默回退会串权限 | dashboard 从 LangGraph configurable 取、IM 从 ToolScope 取；cron/subagent 记录 `source_kind='agent'`、`author_user_id=NULL`，按显式 Agent 策略决定写（默认拒绝写、允许检索），不回退创建者 |

### 12.5 硬约束：API、前端与国际化

| # | 约束 | 为什么 | 强制点 / 验收 |
|---|---|---|---|
| E1 | **现有路由兼容** | 86 条应用路由、Agent/聊天/CLI/IM 都在用；一次破坏会影响全部用户 | `workspace_id` 只做新增字段/可选过滤；不改现有路径与默认行为；单用户回归测试必须全绿 |
| E2 | **新路由必须 typed / tagged / 登记 action** | `/api/docs` 要可读；路由动作登记测试会拦漏 | 每个路由有 `summary`、`response_model`、OpenAPI tag；应用路由进 `APP_ROUTE_ACTIONS`；Workspace/实体路由进新 registry |
| E3 | **Dashboard 只走 `/api`** | 前端不得 import Python 或直连 DB；否则 Workspace 权限可被绕过 | `dashboard/src/api/modules/*` 封装请求；组件不直接 `fetch`；不 import `infra/`；不编辑 `src/octop/dashboard/` 构建产物 |
| E4 | **i18n 双端对齐、服务端时区** | 服务端文案与 `apiErrors` key 必须一致；时间显示必须用服务器时区 | 新错误码同时进 `src/octop/i18n/{en,zh}.json` 与 `dashboard/src/locales/{en,zh}.json`；跑 `tests/unit/i18n`；时间用 `useServerTimezone` / `formatServerDateTime` |
| E5 | **不把中英文硬编码进领域层** | `infra/` 返回的文本要给 IM/CLI/HTTP 共用；硬编码会破坏多语言与测试 | 用 `tr()` / `error_message()`；本体 label 存 `{zh,en}`，由前端/服务端按 locale 选择 |

### 12.6 硬约束：验证与跨平台

| # | 约束 | 为什么 | 强制点 / 验收 |
|---|---|---|---|
| F1 | **CI 全量 + 真机实测是出门条；本机只做定向验证** | 本机 2GB 跑全量/钩子耗时且易 OOM；用户明确要求本机不跑全量、跳过 pre-commit | 本机跑 `make precommit-backend`（PR-00.5 新增：后端 format/lint/typecheck/test-affected）+ 前端 `tsc/lint/test`，提交用 `SKIP_PRECOMMIT=1`；**CI 当前只有后端 lint/typecheck/test，必须补 dashboard job 后才算“CI 全量”**；PG 不在 CI 服务里，需真机/专用环境跑迁移；真机做两用户/两角色验收；不能拿本机定向测试当合并依据 |
| F2 | **测行为，不测配置** | 历史教训：大量测试全绿仍漏掉静默自答/越权；权限必须断言 403/404 与真实响应 | 角色矩阵、共享会话、实体校验都写端到端行为断言；迁移后跑单用户回归；不要只断言"service 返回了对象" |
| F3 | **跨平台测试** | CI 同时跑 Linux/Windows；POSIX 路径/权限位在 Windows 不成立 | 用 `tmp_path`、`Path` 相等、`fake_bin_path`；POSIX-only 行为加 `posix_only` 标记；不硬编码 `/root`、`/etc` |
| F4 | **迁移幂等 + 双栈** | 线上库可能停在任意版本；SQLite/PG 都要能起来 | 先完成 PR-00 base 收敛；从旧 v52/v31 水位与 base head 各迁移两次结果一致；PG 跑同一套 SQL；`migrate.py` helper 与 SQL 等价 |
| F5 | **列表/查询必须有界** | 共享空间后数据量上升，无界查询会拖垮单进程 | 分页/limit；实体搜索最多 100 条/页；邻域最多 3 跳；导出异步/分批；不写 `SELECT *` 全表返回 |

### 12.7 反模式（出现即停）

以下写法即使"测试能过"也不允许；发现后先停下来改设计，而不是在路由里打补丁。

| 反模式 | 为什么错 | 正确做法 |
|---|---|---|
| 在新路由里写 `if user.id == app.owner_user_id` | 绕开单一授权内核，86 条路由的漏判会重演 | 调 `workspace access` / `app_access.authorize()` |
| 给空间 admin 传 `is_admin=True` | 平台级 bypass 会绕过所有应用 ACL 与 PII | 显式 `workspace_admin` 标志，只放行 owner-only 管理动作 |
| 把 `light_apps.owner_user_id` 改成空间管理员 | 污染审计与计费；原 owner 失去归属 | 角色给管理权，owner 字段保持不变 |
| 把所有团队应用默认设成 member=edit_data，且没有应用级只读 | 敏感应用无法整体收紧，只能逐个成员拉黑 | `workspace_default_role` 默认 view + 天花板；需要协作的应用显式开 edit_data |
| 宿主 Agent 不在当前 workspace 时仍创建团队应用 | 应用静默落到个人空间，团队看不到，P5 还要跨空间迁移 | 创建时校验 Agent workspace，不一致返回 `WORKSPACE_RESOURCE_CONFLICT` |
| 用“显式协作者只能收紧”拒绝成员在应用内的合法提升 | 默认 view 的应用永远无法授予某个 member 编辑权 | 显式协作者可在工作区天花板内调整；不能超过天花板 |
| 把 `threads.user_id` 改成 `workspace_id` | 会破坏 session key、历史、HITL、IM 归属 | 用 `threads.workspace_id` + `visibility`，保留创建者 |
| 用后台任务补实体绑定 | 行与实体短暂不一致，失败后无人修复；审计断链 | 行写入与实体 upsert 同事务；批量按批事务 |
| 两个应用都设 `entity_mode='source'` 写同一类型 | 双写冲突，主数据不可信 | 一个 source；另一个 projection/reference；或 promote |
| 合并实体时批量改 `light_app_rows.values_json` | 跨应用不可逆、代价高、易漏权限 | 写 `merged_into`，读取解析，写入拒绝旧 id |
| 把 `graph_*` 和 `entity_*` 两套表并行建 | 两套真相/两套查询/两套迁移 | 只建 `entity_*`；GraphRAG 后置复用 |
| 让 Workspace admin 默认读私有 thread | 破坏信任，且与"私有会话默认私有"冲突 | 只读共享需显式；平台管理员排障除外并审计 |
| 用成员的个人 connector 跑共享 Agent | 凭据越权、审计无法归因 | 固定创建者/空间级 connector，UI 标注 |
| 公开链接展开 `entity_ref` 标签 | 通过 A 应用的公开页泄露 B 应用实体数据 | 公开/guest 只返回不透明 id 或本地标签 |
| 把 `shared_workspaces/<id>/shared/` 指向 `agents/<id>/` 或反向 | 共享根与私有根混在一起，auth/sessions 泄露 | 两个根独立；共享根只放内容文件；不复用 `~/.octop/workspaces/` |
| 把 `.octop/`、`auth`、`sessions` 放进共享根 | 凭据/会话被成员或 Agent 读取 | 路径黑名单 + 私有根隔离 |
| 合并不同 Agent 的 `memory.sqlite` 当 Workspace memory | 串 checkpoint/人格/提取状态，无法审计 | 控制面 `workspace_memory_entries` 主表 + 可选 Memory 索引 |
| 共享文件用 last-write-wins | 并发编辑丢数据、无法追责 | `If-Match` version + 409 + 审计 |
| 把文件内容存进 `workspace_files` 表 | control DB 膨胀，远程 backend 双真相 | 表只存索引元数据，内容在 backend |
| 在 `infra/workspaces` 里直接 `Path.write_text` | 绕过 BackendWorkspace/WorkspaceFileService 与远程存储 | 走 `HarnessAgent.workspace` 或 `WorkspaceFileService` |
| 为了共享把 `workspace_id` 设 `NOT NULL` | 旧库/SQLite ALTER 限制，迁移失败 | 可空 + 应用层校验；新代码写入必填 |
| 把 `is_shared=1` 直接当“全实例可用” | PR-00 后 group grant 会收窄；会放大组限制专家 | 走 `GroupAccess` / `expert_visible_to()`；workspace 共享用 `workspace_shared` |
| 扩展 `_require_thread` 后不改写路由 | rename/delete/rebind/trajectory export 会一起放开 | 拆 read/write helper；共享读只开 history/projection |
| 把 `shared_workspaces/` 留给 host picker | 任意登录用户可 mkdir/rename/列目录；删 Agent 可 rmtree | `host_dirs` + `_safe_agent_dir` denylist |
| 用 sha256 当目录/文件 ETag | 目录没有 sha；并发检查不原子 | 用 `workspace_files.version` |
| 让 `entities` key 普通 UNIQUE | 合并/软删后无法重建同 key | partial unique `WHERE status='active'` |
| 只靠本机 `npx tsc -b` 验前端 | CI 不构建前端，坏包能合并 | CI dashboard job；含 `dashboard/` 的 PR 不得 skip |
| 在路由里硬编码中文/英文错误 | 破坏 i18n 与 IM/CLI 复用 | `ErrorCode` + `tr()` |
| 用浏览器本地时区显示审计/实体时间 | 与服务器时区不一致，跨时区团队对不上 | `useServerTimezone` / `formatServerDateTime` |
| 只写服务层单测，不写 403/404 | 越权会以"测试全绿"漏掉 | 行为测试覆盖拒绝路径 |

### 12.8 分期约束（当前版本的选择，可改但要先改文档）

| 阶段 | 约束 | 如果必须突破 |
|---|---|---|
| P1 | 只做 Workspace 内核与个人空间回填；不碰共享文件树/实体中心；不开放共享会话写入；`workspace_id` 可空；平台层 `is_shared`+group grant 不变，工作区共享用 `workspace_shared`；MiniApp 用 `workspace_default_role`（默认 view）+ 天花板 | 先改本文 §7.5 / §10.1，补迁移与回归测试，再开工；PR-00.5 权限模型对齐必须先完成 |
| P2 | 共享文件只开放 `shared/` 内容根；不放 `.octop/`/auth/sessions；不移动 `agents/<id>/`；不迁移 MiniApp 到 shared/apps；不引入空间级 connector；共享根必须 host-denylist | 改 §3.4 / §3.7；补凭据、PII、并发冲突、host 路径测试 |
| P3a | 共享会话只读；不改 session key；不改 `sessions.user_id`；`threads.workspace_id` 只在共享时写入；共享读只开 history/projection；Workspace memory 用控制面主表 + 可选 Memory 索引，不合并 Agent `memory.sqlite`；仅团队空间；v1 不做自动 prompt 注入；不做 per-user 记忆 | 直接进入 P3b 需要独立迁移、并发/HITL/限流设计与评审 |
| P4 | 一个类型一个 source；不做多写共享属性；不做自动实体消歧；不做公开实体标签；不做 LLM 抽取；entities key 用 partial unique | 改 §6.1 / §6.6；补冲突、幂等、回滚测试 |
| P5 | 配额/预算/导出/告警/市场后置；不阻塞 P1–P4 | 单独排期；不要把 P5 的治理提前塞进 P1 |

### 12.9 约束与验收的对应关系

| 约束组 | 最小验证 |
|---|---|
| A 架构 | import 边界测试；无新进程/新队列的 code review；单进程启动；`shared_workspaces/` host-denylist 测试 |
| B 数据 | base 收敛后从 v52/v31 水位迁移；M+1/M+2/M+3/M+4 各两次；**迁移 PR 升序合并**；SQLite + PG 语法/行为；行+实体事务失败回滚；`workspace_files` 索引与 backend 一致性；entities partial unique |
| C 权限 | 角色矩阵表驱动测试；403/404 行为测试；组限制专家回归；外部协作者/guest 隔离；Agent 路由能力登记覆盖；MiniApp 应用默认 view/edit_data + 显式提升；共享文件/记忆 ACL；线程读/写拆分 |
| D 运行时 | 共享 thread 只读测试；BackendProtocol/WorkspaceFileService mock 测试；Workspace memory 主表与索引重建；调用者身份解析；阻塞调用静态检查/review |
| E API/前端 | OpenAPI 渲染冒烟；`tsc -b` / `npm run lint` / `npm run test` / `npm run build`；i18n key parity；路由 action registry 测试 |
| F 验证 | CI `make all` + dashboard job；本机定向测试（不跑全量/跳过 pre-commit）；真机两用户验收；Linux/Windows 测试约定；迁移幂等；分页/限额测试 |

### 12.10 如果必须突破约束

1. **停止实现**，先写一页变更说明（可以是本文的修订，不一定要新 ADR）。
2. 明确受影响的数据模型、权限矩阵、迁移、回滚与测试。
3. 由维护者确认；涉及安全/多租户/凭据的变更必须单独评审。
4. 更新本文对应小节与 §12 的约束表，再改代码。
5. 不允许"先在路由里绕过，事后再补文档"；这类补丁通常不会有人回来补。

---

## 附录 A：客户/订单垂直切片

目标：验证 Workspace + MiniApp + Entity Center 三者真的能串起来。

1. Workspace `ws_team`：用户 A（owner）、B（member）。
2. A 创建 Agent `助理`，`workspace_shared=1`；B 可以使用、不能改配置；另一个仅 G 组可见的共享专家对 B 仍不可见。
3. A 创建 MiniApp「客户台账」：表 `customers`，绑定本体 `customer`，`entity_mode='source'`，key=`customer_no`。
4. B 创建 MiniApp「订单台账」：表 `orders`，绑定本体 `order`，`entity_mode='source'`，列 `customer` 为 `entity_ref(customer)`。
5. B 在订单台账新建订单，引用 A 在客户台账建的客户；写入校验实体存在、类型匹配。
6. A 在客户台账改客户名称；实体 `canonical_name` 更新；B 的订单页读取到新名称（若 B 有权限读客户实体）。
7. 外部协作者 C 被共享「订单台账」；C 能看订单行，但 `entity_ref` 只显示本地标签/不透明 id，不能打开实体中心。
8. A 把两个同 key 的客户合并；旧 id 读取解析到赢家，B 的订单引用自动显示赢家名称，无需重写行数据。
9. 数据质量页显示：无重复候选、无断链、客户类型有 source；导出本体 JSON + 实体 CSV 可复现。
10. A 在 `shared/files` 上传客户名单；B 和 A/B 的 Agent 都能通过文件工具读取；Agent 的 `SOUL.md`、`.octop/auth`、sessions 不可见。
11. A 写一条 Workspace memory（客户等级规则）；B 的订单 Agent 能检索到；A 的 Agent 私有 memory 不被 B 的 Agent 检索；`MEMORY.md` 仍只有 A 可见。
12. A 和 B 同时编辑同一共享文件：先提交者成功，后提交者拿到 409/版本冲突，不静默覆盖。

验收：以上 12 步全部通过，且有 B/C 两种角色的 403 行为测试。

---

## 附录 B：错误码与 i18n 清单

- `errors.*` 新增 §8.6 的错误码 key，中英文对齐。
- `dashboard/src/locales/{en,zh}.json` 的 `apiErrors.*` 同步。
- 空间/共享文件/邀请/数据基座 UI 文案新增 `workspaces.*`、`workspaceFiles.*`、`workspaceInvites.*`、`workspaceMemory.*`、`dataCenter.*`、`entityBinding.*` 命名空间。
- 本体标签使用 `{zh,en}`，不把中文硬编码进 `infra/ontology` 返回文本。

---

## 附录 C：代码索引（设计落点）

| 层 | 路径 |
|---|---|
| 工作区服务 | `src/octop/infra/workspaces/{service,access,members,files,memory,wiring,tools}.py` |
| 工作区 repo | `src/octop/infra/db/repos/workspaces.py`、`workspace_files.py`、`workspace_memory.py` |
| 本体/实体 | `src/octop/infra/ontology/{schema,validator,entities,bindings,service,labels,tools}.py` |
| 实体 repo | `src/octop/infra/db/repos/ontology.py`、`entities.py` |
| API | `src/octop/api/routers/workspaces.py`、`workspace_files.py`、`workspace_invites.py`、`entities.py`、`ontology.py`、`workspace_route_actions.py`、`agent_route_capabilities.py` |
| 权限接入 | `src/octop/api/common/agent.py`、`src/octop/infra/apps/service.py`、`src/octop/infra/apps/access.py`、`src/octop/infra/apps/tool_policy.py`、`src/octop/infra/users/groups.py`、`src/octop/api/routers/experts.py`、`src/octop/api/routers/workspace.py`、`src/octop/api/routers/agent_files.py` |
| 平台共享/用户组 | `src/octop/infra/users/groups.py`、`src/octop/infra/db/repos/resource_group_grants.py`、`src/octop/api/common/agent.py`（`apply_agent_audience`） |
| 文件工具/能力位 | `src/octop/infra/apps/capabilities.py`、`src/octop/infra/workspaces/{files,tools}.py`、`src/octop/infra/agents/settings/tool_catalog.py` |
| Host 路径安全 | `src/octop/infra/utils/host_dirs.py`、`src/octop/infra/agents/workspace/dir.py`、`src/octop/infra/utils/paths.py` |
| 用户生命周期 | `src/octop/infra/users/{manager,invites}.py`、`src/octop/infra/auth/ldap/service.py`、`src/octop/cli/commands/init.py`、`src/octop/cli/support/offline_ops.py` |
| 备份/恢复 | `src/octop/infra/backup/{system_archive,manifest,snapshot}.py` |
| 数据库 | `M+1_workspaces.{sql,pg.sql}`、`M+2_workspace_files_invites.{sql,pg.sql}`、`M+3_workspace_memory.{sql,pg.sql}`、`M+4_entity_center.{sql,pg.sql}`、`infra/db/migrate.py`（编号以 base 合并后的 M 为准） |
| 前端 | `dashboard/src/pages/Workspaces/`、`dashboard/src/pages/WorkspaceFiles/`、`dashboard/src/pages/DataCenter/`、`dashboard/src/context/WorkspaceContext.tsx`、`dashboard/src/api/modules/{workspaces,workspaceFiles,workspaceInvites,entities,ontology}.ts` |
| 测试 | `tests/unit/workspaces/`、`tests/unit/ontology/`、`tests/integration/test_workspaces_api.py`、`tests/integration/test_workspace_files_api.py`、`tests/integration/test_entities_api.py` |

---

## 结语

这不是"把 `is_shared` 改成多用户"的小改动，而是把 **归属边界、权限内核、共享内容面（文件树 + 记忆）、数据语言** 四件事一起补齐。最贵的错误是先做共享 UI、后补 Workspace 归属；最便宜的第一步是 PR-00 base 收敛 + PR-00.5 权限模型对齐（上游用户组 vs workspace 共享）+ P1 的个人空间兼容层 + 单一权限内核。本文评审通过后，建议先完成 PR-00/PR-00.5，拿到 CI 全量（含 dashboard job）真绿与真机两用户验收，再按 P2（共享内容根 + 邀请）→ P3（共享记忆）→ P4（Entity Center）推进。
