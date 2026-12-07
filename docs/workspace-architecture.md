# Workspace 架构与功能

> 状态：与当前实现同步（schema v59）。演示版：[workspace-architecture-deck.html](./workspace-architecture-deck.html)。
>
> 本文是架构与功能地图；设计取舍见
> [shared-workspace-data-foundation-design.md](./shared-workspace-data-foundation-design.md)，
> 接口明细见 [api.md](./api.md)。
>
> 适用范围：`src/octop/infra/workspaces/`、`src/octop/infra/ontology/`、
> `api/routers/workspace*`、`api/routers/{ontology,entities,boards}.py`，
> 以及 Dashboard 的工作区页面。

## 1. 概念与边界

Workspace 是**多用户协作边界**，不是 Agent 的私有工作目录，也不是租户隔离。

| 概念 | 含义 |
|---|---|
| 个人空间 | 系统维护的真实 `workspaces` 行，`workspace_id = ws_u<user_id>`；不可邀请、转让、单独删除 |
| 团队空间 | `workspace_id = ws_<ulid>`；可邀请成员，承载共享文件、共享会话、记忆、看板、实体 |
| Agent 私有工作区 | `~/.octop/agents/<agent_id>/`，通过 `HarnessAgent.workspace` 读写；不是 Workspace |
| 共享内容根 | `~/.octop/shared_workspaces/<workspace_id>/shared/`；字节在这里，数据库只存 `workspace_files` 索引 |
| Agent 归属 | `agents.workspace_id` 表示 Agent 的归属空间；`workspace_shared` 表示是否对空间成员开放 |
| 共享会话受众 | `threads.workspace_id` 表示共享 thread 的受众；私有 thread 为 NULL |

重要边界：

- Workspace **不是租户**。平台管理员默认可以看到所有团队空间；个人空间需要显式 `include_personal=all` 才进入支持/审计视图。
- 共享内容根与 Agent 私有根分离，不会把 Agent 的 `SOUL.md`、`skills/`、`.octop/` 直接合并进共享树。
- 共享 Agent 的 connector 凭据仍归创建者；不会静默使用当前发言成员的个人凭据。

## 2. 总体架构

```text
Dashboard
  WorkspaceSwitcher / WorkspaceContext
  Workspaces / WorkspaceFiles / SharedThreads / Boards / Memory / DataCenter
        │ /api
        ▼
API 层
  api/routers/workspaces.py          空间、成员、归档、转让
  api/routers/workspace_files.py     共享文件
  api/routers/workspace_invites.py   邀请链接
  api/routers/workspace_memory.py    空间记忆
  api/routers/ontology.py            本体
  api/routers/entities.py            实体/关系/绑定/质量
  api/routers/boards.py              共享看板
  api/routers/workspace_pack.py      Pack
  api/routers/chat/*                 共享 thread / 历史 / WS
        │
        ▼
领域层
  infra/workspaces/
    service.py         空间生命周期、归档、个人空间 repair
    members.py         成员、角色、移除与资源转移
    access.py          AgentAccess / AgentCapability / 路径分类
    files.py           共享文件索引、版本、ACL
    invites.py         邀请 token hash 与兑换
    memory.py          记忆主表 + FTS
    memory_tools.py    workspace_memory_* 工具
    tools.py           workspace_files_* 工具
    tool_identity.py   每轮解析人类调用者
    quotas.py          内置配额
    pack.py            空间 Pack
  infra/ontology/
    schema.py / validator.py   版本化本体
    service.py                 实体、别名、关系、合并
    bindings.py                应用行绑定
    labels.py                  标签解析
    tools.py                   entity_* / ontology_* 工具
        │
        ▼
存储
  SQLite 或 PostgreSQL，schema v59
  workspaces / workspace_members / workspace_files / workspace_invites
  workspace_memory_entries (+FTS) / ontologies / entities / entity_links
  thread_members / miniapp_boards / agents.workspace_id ...
```

### 2.1 模块职责

| 模块 | 职责 | 主要调用方 |
|---|---|---|
| `infra/workspaces/service.py` | 个人空间、团队空间、归档/恢复、跨空间 Agent 迁移、归档空间永久删除、可见空间、Agent 创建目标空间校验 | `server.py`、API、CLI |
| `infra/workspaces/members.py` | 加人、改角色、移除预览、资源转移、最后 owner guard | API |
| `infra/workspaces/access.py` | `AgentAccess`、`AgentCapability`、私有路径分类 | 路由、Agent 管理、文件工具 |
| `infra/workspaces/files.py` | 共享文件索引、版本历史/恢复、目录 ACL、`If-Match`、路径策略、重建索引 | 文件 API、Agent 工具、MiniApp |
| `infra/workspaces/acl.py` | 路径前缀规则解析、最具体匹配、角色校验 | `files.py` |
| `infra/workspaces/invites.py` | 邀请创建/撤销/兑换，token 只存 hash | 邀请 API |
| `infra/workspaces/memory.py` | 空间记忆主表、FTS、PII、导出/清理 | 记忆 API、Agent 工具 |
| `infra/ontology/` | 本体版本、实体/别名/关系/合并、行绑定、质量检查 | Data Center、MiniApp、Agent 工具 |
| `infra/apps/boards.py` | 个人看板与团队空间共享 | 看板 API / UI |
| `infra/workspaces/pack.py` | 本体/实体/关系/记忆/文件清单导入导出 | Data Center |

## 3. 数据模型

迁移对：`053_workspaces`、`054_workspace_files_invites`、`055_workspace_memory`、`056_entity_center`、`057_miniapp_board_share`、`058_thread_members`、`059_workspace_file_versions`，SQLite 与 PostgreSQL 各一份。

| 表/字段 | 作用 |
|---|---|
| `workspaces` | 个人/团队空间；`kind`、`status`、`created_by_user_id` |
| `workspace_members` | 成员与角色；`UNIQUE(workspace_id, user_id)` |
| `agents.workspace_id` | Agent 归属空间 |
| `agents.workspace_shared` | 是否对空间成员共享；与平台 `is_shared` 正交 |
| `threads.workspace_id` / `visibility` / `shared_by` / `shared_at` | 共享会话受众与审计 |
| `thread_members` | 参与者角色、`last_read_seq`、`last_active` |
| `light_apps.workspace_id` / `workspace_default_role` | MiniApp 归属与成员默认权限 |
| `miniapp_boards.workspace_id` / `visibility` / `shared_by` / `shared_at` | 共享看板 |
| `workspace_files` | 共享文件索引：路径、大小、sha256、version |
| `workspace_file_versions` | 历史版本元数据；字节按 sha256 存于 `versions/` |
| `workspace_path_acl` | 目录/路径前缀的最小 read/write 角色 |
| `workspace_invites` | 邀请元数据与 token hash |
| `workspace_memory_entries` | 记忆控制面主表；FTS 为查询索引 |
| `ontologies` / `entity_type_sources` | 本体版本与类型 source |
| `entities` / `entity_aliases` / `entity_links` / `entity_bindings` | 实体身份、别名、关系、应用行绑定 |
| `light_app_tables.entity_*` | 表级实体模式、key 列、列映射 |
| `usage_log.workspace_id` / `billing_subject` | Token 用量归因 |
| `connectors.workspace_id` | 连接器归属：空=个人/全局共享，团队空间=成员可用 |
| `audit_log.workspace_id` | 空间审计 |

约定：

- 资源表使用整数 `id` 作内部主键，对外使用字符串 `workspace_id`；子表 FK 指向字符串 id。
- 共享文件**索引是元数据，字节在 backend 根**；索引丢失可重建，字节丢失由索引标红。
- 历史 `usage_log.workspace_id` 可为空；空值在管理员汇总中显示为“未归属”。

## 4. 权限模型

### 4.1 角色

`owner > admin > member > viewer`

- **owner**：空间最高权限；不能移除最后一个 owner。
- **admin**：管理成员、内容、共享；不能添加 admin，不能授予/撤销 owner/admin（由 owner 决定）。
- **member**：使用共享 Agent、发帖、写共享内容/记忆/实体。
- **viewer**：只读；不能发帖、创建 Agent、写共享内容；PII 不返回。

个人空间只有 owner 成员行，且不可改名、归档、邀请；guest 不创建个人空间。

### 4.2 AgentAccess

`infra/workspaces/access.py` 是单一授权内核，能力枚举：

```text
use / read_content / write_content / write_role_files
read_system / write_system / read_user_memory / write_user_memory
terminal / manage
```

规则摘要：

- 平台管理员、Agent 创建者拥有全部能力。
- 空间 owner/admin：`use + read_content + write_content + manage`；**不自动获得 system 文件、USER/MEMORY.md、terminal**。
- member：对 `workspace_shared` 或平台共享 Agent 拥有 `use + read_content + write_content`。
- viewer：仅 `read_content`。
- 无空间归属的 legacy/system Agent 保持平台可见性；`workspace_shared` 与平台 `is_shared` 正交。设计上工作区角色不能放宽平台组限制；当前分支尚未合入上游用户组 `GroupAccess`，对齐见 §8 的 PR-00.5。

`AgentCapability` 由 `api/routers/agent_route_capabilities.py` 统一登记，当前覆盖 202 条 Agent 路由；新增 Agent 路由必须登记。

### 4.3 私有路径分类

Agent 私有工作区路径分为：

| 类型 | 示例 | 能力 |
|---|---|---|
| `content` | 普通文件、`AGENTS.md` | read/write content |
| `role` | `skills/`、`SOUL.md` | read content；写需要 `write_role_files` |
| `system` | `.octop/`、`memory.sqlite*` | 仅创建者/平台管理员 |
| `user_memory` | `MEMORY.md`、`USER.md` | 仅创建者/平台管理员 |

### 4.4 MiniApp 权限

MiniApp 成员权限 = **工作区角色天花板 ∩**（显式协作者权限或 `workspace_default_role`，默认 `view`）。

- `edit_structure` 只给 app owner / 空间 owner-admin。
- 宿主 Agent 不属于当前空间时，创建应用返回 `WORKSPACE_RESOURCE_CONFLICT`。
- 访问申请批准不再自动把宿主 Agent 变成平台共享。
- 页面桥能力：`workspace.read`、`entity.read`、`entity.write` 都需要页面显式开启且用户是空间成员；公开链接/外部协作者不展开实体标签。

## 5. 核心功能

### 5.1 空间生命周期

- 创建团队空间：创建者成为 owner；名称 1–80 字符；每个创建者最多 20 个团队空间。
- 归档：空间进入只读；成员变更仍可进行；恢复后重新可写。
- 个人空间：由 `UserManager`、邀请兑换、SSO/OIDC、LDAP、CLI `user add`、`octop init` 创建或启动 repair 补齐；guest 不创建。
- 删除用户：如果是团队空间最后 owner，拒绝删除。
- 移除成员：有自有 Agent/App 时需要 `transfer_to`；运行中的 Agent 阻止移除；绑定的 cron/channel 会被停用；connector 清空绑定要求显式重配。

### 5.2 Agent 归属与共享

- 新建 Agent 默认落到调用者个人空间（未指定 `workspace_id`）。
- 团队空间内创建 Agent：owner/admin/member 允许；viewer、非成员、归档空间、他人个人空间拒绝。
- 工作区共享：`workspace_shared=1` 只对团队空间有效；owner/admin 才能开启。
- 平台共享：设计上由 `is_shared` + `resource_group_grant` 决定；当前分支尚未合入上游用户组，PR-00.5 后生效。团队空间不允许平台共享。
- 团队 host 属于创建者个人空间，不开放工作区共享。

### 5.3 共享文件

- 路径是相对共享根的 POSIX 路径。
- `version` 是 `If-Match` 的唯一依据：缺 precondition → 428，版本过期 → 409。
- 写/删/移动由 member+ 执行；删除目录按子树重写索引。
- `workspace_files` 是索引；`POST .../files/rebuild-index` 由 owner/admin 重建。
- 单文件上限 50 MB；总字节 2 GiB、文件数 20,000（配额返回 `WORKSPACE_QUOTA_EXCEEDED`）。
- 每次覆盖/删除/移动会把旧内容归档为 `workspace_file_versions`（按 sha256 内容寻址，单文件保留最近 50 版，整个空间历史字节上限 2 GiB）；owner/admin 可查看历史、读取旧版本并恢复为新版本。
- 目录 ACL 用 `workspace_path_acl` 按路径前缀设置最小 read/write 角色；最具体的规则优先，owner/admin 始终绕过。前缀匹配大小写不敏感，避免 Windows/macOS 大小写变体绕过。受限路径不会出现在低角色成员的列表中，读写/删除/移动同样拒绝。共享路径本身也按不区分大小写处理：大小写变体解析到已存拼写并拒绝创建第二条 active 索引。
- `.octop`、sessions、`memory.sqlite`、host 绝对路径等运行时文件不会通过共享文件 API 暴露。
- Agent 工具：`workspace_files_list/read/write/delete`，只在团队空间 Agent 上挂载，并按每轮人类调用者解析权限（同样受目录 ACL 约束）。

### 5.4 邀请

- 邀请链接的明文 token 只在创建时返回一次；数据库存 SHA-256 hash。
- 角色不能是 owner；只有 owner 能邀请 admin。
- 支持有效期与最大使用次数；归档空间、disabled 用户、guest 拒绝兑换。

### 5.5 共享会话与 P3b 协作

- Thread 默认 private；创建者显式共享后才进入团队空间。
- 分享要求 Agent 是 `workspace_shared=1` 或平台共享，且调用者是空间 active 成员。
- member+ 可以把 dashboard session 绑定到共享 thread 并发起 turn；viewer 只读。
- `thread_members` 保存参与者、角色、`last_read_seq`；未读数按成员读标记计算，session unread 仅作回退。
- 消息作者通过 `additional_kwargs` 持久化；共享历史返回 author 信息。
- 共享历史会去掉 thinking、tool 原始参数/结果、附件、HITL 元数据，只保留文本、工具显示名与作者标签。
- HITL 恢复默认只允许发起者；空间 owner/admin 或平台管理员可以 override，写入审计并以发起者身份继续。
- 共享发帖按用户限流；rename/delete/share/export/trajectory 仍只给创建者。
- 成员之间可以在共享 thread 中实时看到对方发起的 prompt；viewer 可订阅但不能发。

### 5.6 Workspace memory

- 主表 `workspace_memory_entries` 是真相；FTS 是查询索引；`workspace_<id>` octop-memory 索引可选、可重建。
- 支持全文搜索、状态（active/needs_review/deprecated）、去重、软删除。
- PII：viewer 完全不返回 PII；member 看到脱敏文本；owner/admin 看到完整内容。
- 导出 `octop-workspace-memory-v1`；owner/admin 可清理旧条目（默认 dry-run）。
- Agent 工具：`workspace_memory_search/add/delete`。

### 5.7 Entity Center（数据基座）

- 空间级、版本化本体；member 可创建 draft，发布需要 owner/admin；breaking change 需要显式允许。
- 实体 key 规范化；active 实体的 key 唯一；merge 后旧 id 读取会解析到 winner，写返回 `ENTITY_MERGED`。
- 应用行是自身字段的权威，实体拥有身份与共享属性。
- MiniApp `entity_mode=source` 的行写入与实体/binding 在同一个 DB 事务；`projection` 映射列只读；`entity_ref` 校验同空间/类型/active。
- 支持别名、关系、邻接查询（深度 1–3）、合并/软删除、数据质量检查、PII 呈现。
- PII 按角色严格处理：owner/admin 明文；member 可见 `shared_pii`，其余 PII 脱敏；viewer 不返回非共享 PII 属性。key/display 属性本身为 PII 时同步掩码 `entity_key`/`canonical_name`；member 别名脱敏、viewer 不返回别名；低角色搜索只匹配非 PII 的 key/display 列，且响应带 `pii_masked`。
- Agent 工具：`entity_search/get/links/create/update/link/unlink/merge/delete`、`ontology_get/propose`。
- Pack 导出/导入本体、实体、别名、关系、记忆和文件清单；**不包含文件字节**。实体导出带 `entity_id`，导入按依赖顺序重映射 `entity_ref` 到目标 workspace 的实体。

### 5.8 共享看板

- 个人看板 `miniapp_boards` 可共享到一个团队空间。
- 共享后 owner 保持编辑权；其他 active 成员只读。
- 每个 tile 按当前读者能否打开对应 MiniApp 过滤。
- 归档空间拒绝新共享。

### 5.9 用量归因

- `usage_log.workspace_id` 记录消费所属空间；`billing_subject` 为 `user | workspace`。
- 新写入：共享 Agent（`workspace_shared` 或 `is_shared`）归到其空间；私有 Agent 归到 user。
- 平台管理员 `GET /api/admin/usage/summary` 支持 `workspace_id=` 与 `granularity=by_workspace`；普通用户请求空间汇总返回 403。
- Dashboard 的 Token 统计页对管理员提供“按工作区”只读汇总；历史行可能显示“未归属”。

### 5.10 内置配额

| 资源 | 上限 |
|---|---|
| 单个共享文件 | 50 MB |
| 共享文件总字节 | 2 GiB |
| 共享文件数量 | 20,000 |
| Workspace memory 条目 | 10,000 |
| active 实体数量 | 100,000 |
| 每个创建者的团队空间 | 20 |
| 空间名称长度 | 80 字符 |

超限统一返回 `WORKSPACE_QUOTA_EXCEEDED`，详情带 `{resource, limit, used}`。这些是安全护栏，不是计费套餐。

## 6. API 与前端入口

完整路由表见 [api.md](./api.md) 的 “Collaboration workspaces” 一节，核心分组：

- `/api/workspaces`、`/members`、`/archive`、`/restore`
- `/api/workspaces/{id}/files`
- `/api/workspaces/{id}/invites`、`/api/workspace-invites/{token}/accept`
- `/api/workspaces/{id}/memory`
- `/api/workspaces/{id}/ontology`、`/entities`、`/links`、`/data-quality`、`/pack`
- `/api/workspaces/{id}/boards`、`/api/boards/{id}/share`
- `/api/agents/{id}/threads/{thread_id}/share`、`/api/workspaces/{id}/threads`
- `/api/apps/{id}/workspace/files`（MiniApp `workspace.read`）
- `/api/apps/{id}/entity-labels`、`/api/apps/{id}/entities`（`entity.read/write`）
- `/api/admin/usage/summary`（管理员；`by_workspace` + `workspace_id` 过滤）

前端入口：

- `dashboard/src/components/WorkspaceSwitcher.tsx`：个人/团队空间切换。
- `dashboard/src/context/WorkspaceContext.tsx`：当前 workspace 与持久化选择。
- `dashboard/src/pages/Workspaces/`：成员、邀请、Boards、Memory、SharedThreads。
- `dashboard/src/pages/WorkspaceFiles/`、`pages/WorkspaceInvite/`、`pages/DataCenter/`。
- Chat / Experts / Automation 的 agent 列表与 active agent 按当前 workspace 收敛；Token 统计是账号/全实例页面，空间汇总仅管理员可见。

## 7. 备份、迁移与运维

- 共享文件字节目录纳入 system archive，归档前缀映射为 `shared-workspaces/<workspace_id>`。
- 数据库迁移必须成对新增 `.sql` 与 `.pg.sql`；当前版本断言 v59。
- 共享文件索引可以从 backend 重建；不要把它当文件内容真相。
- 空间不是租户；部署方不能用 workspace 做硬隔离/多租户承诺。
- 变更工作区结构时要同时检查：角色矩阵、Agent 能力注册表、共享文件路径策略、共享 thread 读写 helper、MiniApp capability、配额。

## 8. 当前开发状态

已实现：

- P1 空间内核、角色、个人空间生命周期、Agent 两层共享、MiniApp ACL、切换器/成员页。
- P2 共享文件、邀请、同空间 handover、共享根备份。
- P3 共享会话、fork、Workspace memory。
- P3b 多用户同帖协作、作者、参与者/未读、HITL override、限流。
- P4 Entity Center、行写入绑定、Data Center。
- P5 选定范围：数据质量看板、memory 导出/清理、配额、Pack、共享看板。
- P5-A：共享文件版本历史（列表/读取/恢复）与目录 ACL。
- P1-9：`octop workspace` CLI（list/show/create/members）。
- 团队空间创建专家：workspace_id 透传与 owner/admin/member/viewer 权限。
- 用量归因：`workspace_id` / `billing_subject` 写入 + 管理员按工作区汇总。
- 连接器归属：`connectors.workspace_id`；团队空间成员可选用，owner/admin 可管理，个人/全局共享语义保持不变（自定义 MCP 仍按用户/全局共享）。
- 跨空间迁移与物理删除：owner/admin 双端授权迁移 Agent；归档且无 Agent/MiniApp 的空间可由 owner 永久删除，线程/共享看板退回私有，文件/记忆/实体/邀请/连接器级联清理。

尚未完成/未启用：

- PR-00 / PR-00.5：upstream `develop` 合并、用户组 `GroupAccess` 运行时对齐、迁移编号收敛、CI dashboard job。
- P5 其余候选：预算/限流。
- 文档实时协作/评论/输入状态、Office 集成、微信小程序发布等对标能力。
- 历史 `usage_log.workspace_id` 尚未回填，管理员按工作区汇总会显示“未归属”。

## 9. 相关文档

- [shared-workspace-data-foundation-design.md](./shared-workspace-data-foundation-design.md)：设计取舍、权限矩阵、风险与约束。
- [shared-workspace-implementation-plan.md](./shared-workspace-implementation-plan.md)：分期、PR 顺序、验证口径。
- [api.md](./api.md)：HTTP 路由表。
- [team-l3-roadmap.md](./team-l3-roadmap.md)：团队自治能力演进（与 Workspace 协作边界不同）。
