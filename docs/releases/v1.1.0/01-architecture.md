# OctopOS 系统架构（2026-12-03）

> 状态：reference / release baseline
> 范围：单节点、自托管、多用户、多 Agent 平台；覆盖运行时骨架、核心子系统、数据模型、安全边界与已知缺口。
> 本文是 2026-12-03 的现状快照；技术细节可对照 [docs/architecture.md](../../architecture.md)、模块边界见 [AGENTS.md](../../../AGENTS.md) §5、决策者视角见 [docs/architecture-overview.md](../../architecture-overview.md)。
> 数字均为本仓库实测或权威现状文档口径；代码变化后以代码为准。

---

## 0. 三句话

1. **OctopOS 是一个单进程、自包含、多用户的多 Agent 平台**：`pip install` + `octop init && octop run` 即可运行，除 LLM provider 外不依赖外部服务。
2. **它的强项是工程完备**：多用户、10 个 IM 通道、31 个连接器、25 个专家模板、自托管运维全套、MiniApp 运行时、桌面 Shell（Beta）。
3. **它的边界是单节点**：没有外部队列、没有 worker 进程、没有多租户；跨节点用 Bridge/每节点一实例，而不是把 `SharedServices` 改成分布式。

---

## 1. 产品定位与边界

| 维度 | 定位 |
|---|---|
| 形态 | 单节点业务 AgentOS；每团队/客户一个实例 |
| 交互 | Web 控制台 + 桌面 Shell + CLI + IM + HTTP/WS/SSE + ACP |
| 数据 | 控制面 DB（SQLite 默认 / PostgreSQL 可选）+ 每 Agent 工作区 |
| 运行时 | `octop-harness`（LangGraph agent loop）、`octop-gateway`（IM）、`octop-memory`、`octop-browser` |
| 扩展 | 连接器、MCP、技能、插件、MiniApp、专家/团队模板 |
| 非目标 | 多租户 SaaS、多节点集群、通用第三方代码运行时、通用 EventBus |

---

## 2. 规模与代码地图（2026-12-03 实测）

| 维度 | 规模 |
|---|---|
| `infra/` Python | 633 个 `.py`，约 16.99 万行 |
| `infra/` 子包 | 24 个 |
| API 路由 | 96 个 `APIRouter` 模块、102 个实例、83 个挂载 |
| CLI 命令 | 23 个顶层命令（`cli/commands/` 24 个文件，含 `__init__`） |
| 数据库表 | 约 77 张（schema v52；SQLite / PostgreSQL 共用；口径见 `docs/architecture-overview.md`，含 `migrate.py` 辅助表） |
| 连接器 | 31 个 |
| 专家模板 | 25 个（含 `default` 与 `interior-design`） |
| IM 通道 | 10 个：`dingtalk` `discord` `feishu` `mqtt` `qq` `telegram` `wecom` `weixin` `xiaoyi` `yuanbao` |
| Dashboard 页面 | 16 个页面目录 |

### 2.1 最大的 `infra/` 子包

| 子包 | 文件 | 行数 | 职责 |
|---|---:|---:|---|
| `agents/` | 191 | 52,531 | Agent 运行时、专家、团队、插件、记忆、provider |
| `apps/` | 39 | 23,794 | MiniApp |
| `db/` | 69 | 19,343 | 连接池、迁移、repos、SharedServices |
| `gateway/` | 59 | 15,793 | IM 消息处理、HITL、slash、steering |
| `connectors/` | 49 | 10,372 | 目录、OAuth、MCP gateway、凭据加密 |
| `utils/` | 34 | 4,994 | 纯工具（路径、ULID、locale…） |
| `design/` | 11 | 4,402 | 内装设计几何内核（IR/规则/算量/导出） |
| `auth/` | 28 | 4,044 | OIDC / LDAP / SSO |
| `bridge/` | 10 | 3,779 | Octop ↔ Octop 实例桥 |
| `skills/` | 12 | 3,337 | 技能包与 SkillHub |
| `setup/` | 15 | 3,331 | 首启向导、TLS、服务安装 |
| `history/` | 17 | 2,732 | 版本化历史、轨迹、投影 |
| `users/` | 12 | 2,542 | 用户、角色、密码 |
| `backup/` | 9 | 2,396 | 手动与自动备份 |

---

## 3. 运行时骨架

```text
                    ┌──────────────┐  ┌──────────────┐  ┌──────────────┐
                    │  dashboard/  │  │     cli/     │  │  IM channels │
                    │   (React)    │  │   (Click)    │  │ (octop-gw)   │
                    └──────┬───────┘  └──────┬───────┘  └──────┬───────┘
                           │ HTTP/WS         │                 │
                    ┌──────▼─────────────────▼─────────────────▼──────┐
                    │         api/  (96 APIRouter 模块 / 83 挂载)     │
                    │           FastAPI · JWT · SSE · WS              │
                    └──────────────────────┬──────────────────────────┘
                                           │
                    ┌──────────────────────▼──────────────────────────┐
                    │                 launch.py                        │
                    │          OctopServer + build_app                 │
                    └──────────────────────┬──────────────────────────┘
                                           │
        ┌──────────────────────────────────▼──────────────────────────────────┐
        │                          infra/  (domain)                            │
        │ agents · gateway · db · connectors · apps · bridge · events · design │
        └──────────────────────────────────┬──────────────────────────────────┘
                                           │
        ┌──────────────────────────────────▼──────────────────────────────────┐
        │  infra/db/repos（SQL）        infra/utils（纯函数）                    │
        │  SQLite ⇄ PostgreSQL 同一套 schema                                   │
        └─────────────────────────────────────────────────────────────────────┘

外部运行时（独立 PyPI 包）：
octop-harness（LangGraph agent loop）· octop-gateway（IM）· octop-memory · octop-browser
```

### 3.1 启动顺序

`OctopServer.start()` 按依赖顺序装配运行时树（`src/octop/infra/server.py:474-532`）：

```text
确保 ~/.octop；加载 env / 日志；nofile 与 shell 安全补丁
→ 探测移动能力
→ ExpertCatalog / SubagentCatalog；PluginManager.seed_bundled/load_installed；插件通道
→ open_database()                 # SQLite WAL / PostgreSQL
→ run_migrations()                # migrations/NNN_*.sql + .pg.sql
→ SharedServices / RepoBundle     # paths/config/repos
→ captcha / JWT secret（secrets 表）
→ _boot_runtime()：
   AgentManager（进程级全局注册表；按需构建 HarnessAgentRuntime）
   TrajectoryService（可选 HistoryArchive）
   Gateway（TeamCoordinator/Autopilot/Dispatcher/DecisionRunner、
            GlobalProcessor、ChannelManager、WS/CLI、HITL）
   CronManager + CronDeliveryService
   TLS 续期 / 自动备份 / ProactiveCareScheduler
   UserManager / BridgeManager
   AppSourceScheduler / AppTaskRunner
   ExternalEventService + Worker / connector poll / ExpertTarget
→ AppRuntime
```

- `HarnessAgentRuntime` 内部包含 `HarnessAgent`（LangGraph）、`GlobalProcessor`（slash + chunk 投影）、`BackendWorkspace`。
- 若控制面数据库尚未选定（首次安装），`start()` 会提前返回；Web 向导的 `/api/setup/database` 调 `bind_control_plane()` 后再装配运行时。
- `AppRuntime` 持有运行时单例，`api/routers/*` 通过 `server.app_runtime` 访问。

### 3.2 五项硬约束

| # | 约束 | 含义 |
|---|---|---|
| 1 | **依赖向内** | `api/` → `infra/` → `db/`、`utils/`；`infra/` 不得 import `api/`、`cli/`、`launch.py` |
| 2 | **repo 只做 SQL** | `infra/db/repos/` 不 import 其他 `infra` 包 |
| 3 | **单进程** | 无外部队列、无 worker 进程；`SharedServices` 进程全局 |
| 4 | **双 ID** | 资源表整数 `id` 作 PK、字符串 `{entity}_id` 作对外标识 |
| 5 | **异步全链路** | 阻塞调用必须 `run_in_executor` |

> 违反这些约束的改动会在 review/CI 中被拒；完整清单见 `AGENTS.md` §5。

---

## 4. 请求与回合主链路

### 4.1 Dashboard（WebSocket）

```text
Browser
  │ WS /api/agents/{aid}/chat/ws
  ▼
api/routers/chat/ ──► AgentManager.stream_chat()
                         │
                         ├─ 构建本次回合配置（模型/MCP/技能/知识库/工具）
                         ├─ harness Agent 执行 LangGraph
                         ├─ 工具调用 → 连接器 / MCP / 工作区 / MiniApp 工具
                         └─ 流式帧 → WS → Dashboard
```

- SSE 仍用于 `POST /api/agents/{aid}/chat/hitl/resume`；普通对话已改为双向 WS。
- 回合内的工具过程、思考、附件、审批卡片由 `GlobalProcessor` 投影。

**一次回合的 8 个步骤**：

```text
1. WS/HTTP 认证 → current_user；加载 agent 行并校验归属
2. 组装回合配置：模型/provider、MCP servers、技能、知识库、reasoning、locale
3. 构建 harness 请求 → AgentManager → HarnessAgent（LangGraph）
4. 模型调用；流式 token/thinking → GlobalProcessor → WS 帧
5. 工具调用 → 连接器 / MCP / BackendWorkspace / app_* 工具
6. 需要审批 → hitl_pending + 暂停；审批后 resume_hitl 恢复
7. 回合结束 → 写 thread_messages / trajectory_events / usage_log
8. 通知/侧栏/桌面更新；失败时写 error 行并返回可读错误
```

> 当前第 2 步的配置只存在于运行时；第 6 步恢复时靠 `thread_registry`/`tool_scope`/`turn_model_scope` 补。v1.1.0 FR-2 将把第 2 步固化为 `TurnRuntimeContext` 并持久化。
>
> WS 断线不会取消回合；重连可从内存中的 turn snapshot 补偿（上限约 50 万字符 / 4,000 帧）。

### 4.2 IM 通道

```text
IM 平台 → octop-gateway ChannelManager
        → infra/gateway/processor.py
        → AgentManager（同一运行时）
        → 回复 → 通道发送
```

- 会话键：`<agent_id>:<channel_kind>:<platform_session>:<dm|group>`。
- HITL 审批可在频道内完成；`/link`、`/bind` 绑定身份。

### 4.3 CLI

- `octop chats send/repl/get` 启动嵌入式 `OctopServer`（进程内，不经过 HTTP）。
- `octop run` 委托 `launch.run_foreground_blocking`。

### 4.4 定时任务

```text
APScheduler → CronManager → Gateway.push_text_from_session
                         └→ 直接推送 或 先跑 Agent 再推送
```

- 应用级调度（`light_app_schedules`）用 DB 租约 + 心跳，支持多实例只执行一次。

### 4.5 HITL（人工审批/问答）

```text
工具触发审批
  → hitl_pending（DB）+ HitlPendingStore（内存，运行态）
  → Dashboard / IM 审批
  → AgentManager.resume_hitl(thread_id, decisions, user_id)
  → harness 恢复图执行
```

当前 `resume_hitl` 主要恢复 channel identity + 模型标签；完整上下文恢复是 v1.1.0 FR-2 的目标。

### 4.6 历史读取

```text
checkpoint：LangGraph 执行状态
  ├─ SQLite：per-agent workspace/.octop/memory.sqlite
  └─ PostgreSQL：agent_<id> namespace
thread_messages：控制面读模型/投影 + thread_history_projection.status
  └─ 旧线程懒回填；未 ready 时读路径回退 checkpoint
history_v2.sqlite：可选分段归档（默认关闭，仅 SQLite 控制面）
trajectory_events：append-only 执行轨迹（保留 50 个用户回合）
```

读取：Dashboard/IM/CLI → history reader → `thread_messages` / `history_v2` / checkpoint 兼容。三者不是互为副本：checkpoint 管执行，`thread_messages` 管 UI 读，`history_v2` 管版本化归档。

当前没有 canonical `turn_id`；重试/中断可能产生重复或拼接文本。v1.1.0 FR-3 将 `thread_messages` 升级为 append-only canonical。

---

## 5. 核心子系统

### 5.1 Agent 运行时

| 能力 | 实现 |
|---|---|
| 生命周期 | `AgentManager` 创建/启动/停止/重载；每 Agent 一个 `HarnessAgentRuntime` |
| 工作区 | `BackendWorkspace`：本地磁盘、Docker 沙箱、COS/S3、远程 |
| Provider | 多家 LLM + 本地 Ollama；模型健康切换、fallback |
| 工具 | 内置工具、插件工具、MCP、Agent MCP、`app_*` 工具 |
| 技能 | 技能包 + SkillHub + 导入导出 |
| 记忆 | `octop-memory`；用户档案/强记忆/候选审核 |
| 知识库 | RAG、文件夹、文档解析 |
| 人格 | SOUL/AGENTS、MBTI、专家模板 |
| 安全 | `SecurityPolicy`、工具守卫、PII 脱敏 |
| 子代理 | `ask_agent`、团队委派、ACP 外部 runner |

### 5.2 专家、团队与自主

| 能力 | 实现 |
|---|---|
| 专家 | `infra/agents/experts/`；内置 25 个模板；共享/分组可见性 |
| 目标 | `team_goals` + `goal_deliverables` |
| 任务 | `team_tasks`（9 态）+ 依赖 + 优先级 + 截止 |
| 编排 | `TeamCoordinator` + `TeamDispatcher` + `DecisionRunner` |
| 自主 | `TeamAutopilot` + `TeamSweeper`（60 秒心跳/超时/预算） |
| 预算 | `budget_remaining` 按日 token 限额 |
| 审批 | `hitl_pending` 持久化 + 频道内审批 |
| 收件箱 | `GET /api/agents/{id}/inbox` |

### 5.3 MiniApp

**定位**：Agent 交付物的着陆场，是投影层而非权威源。

```text
Agent 工具（42 个 app_*）
  │ 建表 / 写行 / 写 HTML / 发布 / 服务 / 任务
  ▼
控制面 DB：light_apps / tables / rows / publications / services / tasks / events
  │
  ├─ 工作区：单文件 HTML（≤2MB，全内联）
  │
  ▼
沙箱 iframe（srcdoc + wrapper CSP）
  │ window.octopApp SDK（23 个顶层方法）
  ▼
宿主桥：代调 /api，JWT 不进入 iframe
  │
  ├─ 看板 / 桌面窗口 / 聊天侧栏 / 公开页
  └─ 公开链接：token + 发布快照 + OG 分享卡
```

| 层 | 关键实现 |
|---|---|
| 数据 | `light_app_tables` / `light_app_rows`；行级 CAS、幂等、JSON 列、2 万行/表 |
| 权限 | `infra/apps/access.py` 的 `authorize()` / `Decision`；owner/admin/edit_data/edit_structure/view |
| 身份 | 平台 JWT、app token（`app_token:<app_id>`）、guest token；`PrincipalDirectory` |
| 发布 | `light_app_publications`：每应用一行（`app_id` 唯一），token hash + HTML/tables 快照 + digest；`light_apps.previous_html` 只做单步撤销，不是发布版本历史 |
| 外部服务 | `light_app_services` + `light_app_service_operations`；`provider ∈ connector / external / extension`；另有 `builtin.dataset` 绑定 |
| AI 任务 | `light_app_tasks`；`summarize_row` / `table_digest` / `pre_review` |
| 事件 | `light_app_events`（inbox）、`light_app_webhooks`（outbox） |
| 调度 | `light_app_schedules`；DB 租约、退避、快照刷新 |
| 工作台 | `miniapp_boards`；12 列网格、CAS、全屏 |

### 5.4 身份与权限

| 层 | 实现 |
|---|---|
| 平台用户 | `users`（member/admin）、`user_roles`、`user_policies`、`user_sso_identities` |
| 登录 | JWT（HS256，secret 存 `secrets`，平台 token 默认 24h）、邀请码、OIDC、LDAP；setup 向导 |
| Agent 归属 | `agents.user_id` 行级校验；admin bypass |
| MiniApp 身份 | `PrincipalDirectory`；platform/app/guest 三种 token scope；app token 2h、guest 7d（refresh 30d） |
| 成员 | `light_app_collaborators`、`app_member_invites`、`app_join_codes`、`app_sessions` |
| 访问申请 | `app_access_requests`；owner 审批 + 通知 |
| 通道身份 | `channel_identities`（channel_type/account_key/sender_id）、`channel_link_codes` |
| 凭据 | connector token 加密存储；`secrets` 表（当前明文 bytes，P2-2） |

### 5.5 网关与通道

- `octop-gateway` 提供 10 个内置通道；Octop 侧 `plugin_channels.py` 支持第三方注册。
- `WebSocketHub` 管理 Dashboard/CLI 连接；进程内状态，单进程边界。
- Slash 命令：`infra/gateway/slash/dispatcher.py` 路由，`handlers/` 实现，`catalog.py` 目录。
- 媒体：`infra/gateway/media/` 负责附件、预览、下载、转发。

### 5.6 事件平面

五类事件，各有明确职责：

| 平面 | 表 | 用途 | 保证 |
|---|---|---|---|
| 外部 inbox/outbox | `external_events` / `external_deliveries` | webhook/连接器轮询 → 专家/团队/应用 | at-least-once，DB outbox + 租约 + 退避 + 死信 |
| 应用 inbox | `light_app_events` | 外部事件 → MiniApp 页面 | 按 `(app_id, event_id)` 幂等；保留 500 条/30 天 |
| 团队账本 | `team_events` | 团队协作事件 | append-only，seq；无统一 retention |
| 轨迹 | `trajectory_events` | 回合执行轨迹 | 用于调试/回放 |
| WS/SSE 帧 | — | 实时加速 | 不是真相；可丢 |

**一条外部事件的生命周期**：

```text
ingest（webhook HMAC / connector_poll）
  → external_events（dedupe_key 去重）
  → 按 subscription fan-out → external_deliveries（status=pending）
  → worker 条件 UPDATE 领取租约（60s；expert.turn 900s）
  → target 执行（expert.turn / team.judge / app.inbox / app.import / webhook.post）
  → result_json 写回 → finish(delivered)
  → 失败：退避 5/30/120/600/3600s，最多 6 次；超限 → dead
  → WS 帧只做实时加速
```

已知缺口：`expert.turn` 重试无幂等；`team_events`/`hitl_pending` 无统一清理（外部事件有 30 天 retention，`light_app_events` 写入时 prune 500 条）；无 `ordering_key`；payload 原样存储（上限 256 KiB）；`app_event` WS 帧无消费者。详见 [event-model.md](../../event-model.md) §5。

### 5.7 连接器、MCP、技能、插件

| 能力 | 实现 |
|---|---|
| 连接器 | `infra/connectors/catalog.json`（31 个）+ OAuth registry + MCP gateway |
| 凭据 | 加密存储；不回传页面；`secret_ref` |
| custom MCP | `streamable_http`；延迟加载（首轮聊天前 `prepare_chat_mcp`） |
| Agent MCP | 对外暴露 Agent 工具 |
| 技能 | `skill_packages`；SkillHub 客户端；ZIP 导入导出 |
| 插件 | 内置 + 上传；`plugin.yaml`；进程内 Python |

### 5.8 知识、记忆、语音、浏览器

| 能力 | 实现 |
|---|---|
| 知识库 | `knowledge_bases` / `knowledge_documents` / members；RAG |
| 记忆 | `octop-memory`；portable memory；用户档案/强记忆 |
| 语音 | `infra/voice/`；edge-tts、腾讯云流式 STT/TTS |
| 浏览器 | `octop-browser` + Playwright 会话；`api/routers/browser/` |
| 远程桌面 | `infra/desktop/`；可选 |
| Android adb | `infra/mobile/`；可选 |

### 5.9 工作区后端

```text
Resolver（infra/backend/resolver.py）
  ├─ 默认：host-rooted local_shell（Windows 收敛到 agent workspace）
  ├─ filesystem：~/.octop/agents/<id>/
  ├─ Docker / OpenSandbox：sandbox_scope + sandbox_prefix
  ├─ 对象存储：COS / S3 / OSS / OBS / custom（probe.py 快速树）
  ├─ PostgreSQL backend
  └─ named / composite 路由
```

- 所有**内容文件**读写走 `HarnessAgent.workspace`，不直接 `Path.write_text`。
- 新 Agent 的系统文件在 `{workspace}/.octop/`（sessions、skills、auth 等）。
- 路径约定：workspace-relative（`SOUL.md`、`skills/foo/SKILL.md`）；`"."` 是当前目录，`"/"` 是 backend root，不能混用。

### 5.10 桌面 Shell

| 能力 | 实现 |
|---|---|
| 窗口注册表 | 小程序 / 专家会话 / 外链窗口统一 id/尺寸/标题/图标/持久化 |
| Dock 2.0 | 运行窗口、右键操作、全部应用；最多 10 个；自动展开/收起 |
| Mission Control | `F3` 总览专家桌面与窗口 |
| 命令面板 | `Cmd/Ctrl+K` 搜索小程序/桌面/窗口/操作 |
| 通知中心 | 服务端 inbox + WS 帧 + 轮询降级 |
| 会话恢复 | 窗口位置/大小/层级/最小化/最大化 |
| 资源治理 | 隐藏窗口暂停轮询；30 分钟卸载 iframe |

### 5.11 内装设计几何内核（新）

```text
专家（对话面） ──MCP（streamable_http:8849）──► 几何内核
     │                                          ▲
     │ app_* 工具                               │ extension service（REST:8848）
     ▼                                          │
MiniApp（复核面） ──────────────────────────────┘
```

| 组件 | 职责 |
|---|---|
| IR | 毫米整数坐标；墙/门窗/家具/房间/水电/层高/阈值 |
| 规则 | 34 条：几何、通行、净空、采光、隐私、安全、人体工学、目录 |
| 算量 | 房间面积、墙面、踢脚线、门窗、BOM |
| 操作 | `apply_ops`：add/update/move/delete，返回新 IR + 被拒操作 |
| 导出 | DXF（`ezdxf`）、DWG（ODA File Converter，可选） |
| 入口 | REST `/check_drawing` `/takeoff` `/ops` `/health`；MCP `check_drawing` `takeoff` `apply_ops` `export_drawing` |
| 专家 | `interior-design`：SOUL/AGENTS/BOOTSTRAP + 6 个 skill |
| 部署 | 独立进程；`python -m octop.infra.design` / `--mcp`；`/jobs` 3D 长任务未实现 |

内核无状态；IR 存在 MiniApp 表中，可审计、可导出、可被 Agent 读写。

### 5.12 运维

| 能力 | 实现 |
|---|---|
| 首启 | `infra/setup/`；WizardTokenStore |
| TLS | Let's Encrypt / 手动证书；双端口 |
| 服务 | systemd / launchd |
| 备份 | `infra/backup/`；系统归档 + MiniApp zip；当前含明文密钥 |
| 更新 | `api/routers/update.py`；原地升级 |
| 部署 | wheel、Docker、Desktop、FnOS |
| 监控 | `infra/metrics.py` 进程内计数 + usage + observability |

---

## 6. 数据模型（关键表）

### 6.1 资源表双 ID

资源表使用：

```text
id            INTEGER PRIMARY KEY AUTOINCREMENT / IDENTITY
{entity}_id   TEXT UNIQUE（ULID / short id）
```

子表存字符串 id，FK 指向 `{entity}_id`；不 FK 整数 `id`。适用：`agents`、`channels`、`threads`、`cron_jobs`、`knowledge_bases`、`knowledge_documents`、`skill_packages`、`published_experts` 等。

例外：`users`（整数 `user_id` FK）、name-keyed 配置（`providers`、`voice_providers`、`storage_backends`）、append-only 日志（`usage_log`、`audit_log`、`care_push_records`）、KV（`settings`、`secrets`）、1:1 扩展（`proactive_care_config`）、ephemeral（`sso_login_states`）。

### 6.2 主要表分组

| 域 | 表 |
|---|---|
| Agent | `agents`、`providers`、`voice_providers`、`skill_packages`、`published_experts`、`plugins`（按实现） |
| 会话/历史 | `threads`、`thread_messages`、`thread_history_projection`、`trajectory_events`、`sessions`、`hitl_pending` |
| 团队 | `team_goals`、`goal_deliverables`、`team_tasks`、`team_task_deps`、`team_task_reviews`、`team_decisions`、`team_events`、`team_runtime`、`team_waits` |
| MiniApp | `light_apps`、`light_app_tables`、`light_app_rows`、`light_app_row_history`、`light_app_publications`、`light_app_services`、`light_app_service_operations`、`light_app_service_cache`、`light_app_tasks`、`light_app_events`、`light_app_schedules`、`light_app_webhooks`、`light_app_sources`、`light_app_bindings`、`light_app_ingress`、`light_app_assistant_messages`、`light_app_collaborators`、`app_member_invites`、`app_join_codes`、`app_sessions`、`app_access_requests`、`app_access_codes`、`app_setup_plans`、`miniapp_boards` |
| 身份 | `users`、`user_roles`、`user_policies`、`user_sso_identities`、`user_invites`、`channel_identities`、`channel_link_codes`、`channel_bind_codes`、`sso_providers`、`sso_login_states` |
| 连接器 | `connectors`、`connector_oauth_states` |
| 事件 | `external_sources`、`external_subscriptions`、`external_events`、`external_deliveries` |
| 知识/记忆 | `knowledge_bases`、`knowledge_documents`、`knowledge_base_members`（记忆表由 `octop-memory` 管理） |
| 运维 | `settings`、`secrets`、`audit_log`、`usage_log`、`notifications`、`proactive_care_config`、`care_push_records`、`bridge_connections` |

### 6.3 schema 迁移

- 每对：`infra/db/migrations/00N_*.sql` + `00N_*.pg.sql`；
- 版本断言语义：`_schema_version` 是 applied watermark；
- 当前 v52（049–052 未发布）；v1.1.0 计划新增 053；
- SQLite 无法表达的 rebuild 在 `migrate.py` 中保持幂等；
- 未发布 schema 工作可折叠进当前未发布 `00N`，但新主题使用新编号。

---

## 7. 安全模型

```text
平台层：JWT → current_user → 资源 owner/role 校验
  │
  ├─ Agent：agents.user_id + _assert_agent_owner / admin bypass
  ├─ MiniApp：authorize(Action) → Decision（角色 × 表可见性 × 行归属 × PII）
  ├─ 公开面：token hash + 发布快照 + PII 脱敏 + 限流
  └─ 通道：channel_identities + owner_verified
```

| 层 | 机制 |
|---|---|
| 认证 | JWT、邀请码、OIDC、LDAP；app/guest token scope |
| 授权 | 资源 ACL + `authorize()`；管理员 bypass 写审计 |
| 数据 | PII 列/值脱敏、行级归属、表级 `public_visible` |
| 执行 | MiniApp 双层沙箱、CSP、能力清单；Docker 沙箱可选 |
| 审批 | HITL：工具级 `SecurityPolicy` + `hitl_pending` |
| 凭据 | connector token 加密；不进入页面/工作区 |
| 审计 | `audit_log`（管理动作）；工具调用审计缺失 |

### 7.1 已知安全边界

- 默认 Agent backend 是 host-rooted `local_shell`；Docker/bwrap 可选，非默认。
- 插件是进程内 Python，与 MiniApp 沙箱是两套信任模型。
- 能力清单主要在前端桥执行；绕过桥时服务端靠用户 ACL + `authorize()`。
- `secrets` 表以明文 bytes 存储；系统备份 tar.gz 未加密，且包含主库、`config.json` 与环境文件。
- 公开链接是 bearer token 语义，不是多租户隔离。
- MiniApp SDK 是前端字符串常量，发布快照没有 `sdk_version`，平台升级可能悄悄破坏旧页面。

---

## 8. 可观测性

| 能力 | 现状 |
|---|---|
| 指标 | `infra/metrics.py` 进程内计数；`/api/admin/metrics` 聚合快照 |
| 用量 | `usage_log`；token 维度 |
| 轨迹 | `trajectory_events`；Dashboard 已有 `TrajectoryInspector` / `TrajectoryMetricsBar`，可按回合查看 LLM/工具耗时与 ttft |
| 日志 | 文本日志；部分带 `thread_id`，缺统一 `turn_id`/`attempt` 关联 |
| 健康 | `/api/health`；readiness 未覆盖 DB/agent/harness 全链路 |
| 追踪 | Langfuse 可选，默认关闭；本地轨迹视图已存在，但无最大 chunk gap / 统一 turn span |
| 导出 | `/api/admin/metrics` JSON；无 Prometheus `/metrics` |
| 告警 | 无内建；依赖外部监控 |

v1.1.0 FR-7 将补统一 turn span 字段、max chunk gap 与核心指标导出；完整 Prometheus/OTel 在 v1.2.0。

---

## 9. 部署形态

| 形态 | 说明 |
|---|---|
| wheel + venv | 默认；安装脚本管理 `~/.octop/` 隔离环境 |
| Docker / Compose | 多架构镜像；国内源；`/data/.octop` |
| Desktop | Windows/macOS/Linux 原生客户端 |
| FnOS | ARM 安装包；首启向导 |
| 单进程 | uvicorn；TLS 双端口时 `workers=1` |

数据根：`~/.octop/`（或 `OCTOP_HOME` / Docker `/data/.octop`）：

```text
config.json          # 配置
*.db                 # SQLite 控制面（或 PG）
agents/<id>/         # 每 Agent 工作区
history_v2.sqlite    # 可选分段归档
plugins/             # 已安装插件
backups/             # 备份
secrets/             # 密钥目录
```

---

## 10. 架构约束与已知边界

| # | 边界 | 影响 | 处置 |
|---|---|---|---|
| B-1 | 单进程、无外部队列 | 无法横向扩展；慢查询阻塞事件循环 | 明确单进程边界；P2-1 评估线程化/worker 拆分 |
| B-2 | SQLite 单连接 + RLock；默认 `timeout=5s`，无显式 `busy_timeout` | 查询串行化，锁竞争可能报错 | 显式 PRAGMA；慢操作 `to_thread`（已有约 216 处）；P2-1 |
| B-3 | 无多租户 | 每客户一实例 | 产品定位即如此 |
| B-4 | MiniApp 2 万行/表、2MB 页面 | 大数据/富媒体受限 | 查询下推、外部服务、公开表投影 |
| B-5 | 页面无服务端执行、无网络 | 确定性计算必须外置 | 内装设计用独立内核 |
| B-6 | 五类事件平面 | 无统一 EventBus | 这是刻意取舍；按平面治理 |
| B-7 | 工具调用无统一审计 | 无法回答“谁用什么权限做了什么” | AgentOS M1；v1.2 |
| B-8 | 备份含明文密钥 | 备份泄漏 = 密钥泄漏 | P2-2；v1.2 |
| B-9 | HITL 恢复上下文不完整 | 审批后行为漂移 | v1.1.0 FR-2 |
| B-10 | 历史无 canonical | 重复/空白/读取不一致 | v1.1.0 FR-3 |
| B-11 | 发布无版本/校验 | 旧链接 404、无法回滚 | v1.1.0 FR-4 |
| B-12 | 媒体/文件引用无统一类型 | 预览/下载路径反复出问题 | `ThreadArtifact` 是弱等价结构；P1-4 `WorkspaceFileRef`（v1.2） |

---

## 11. 与 2026-11-24 基线相比的变化

| 变化 | 说明 |
|---|---|
| 提交规模 | 2026-11-24 以来 52 个提交、290 个文件、+15,920/−784 行 |
| 内装设计 | 新增 `infra/design/`（11 文件/4,402 行）、`interior-plan` 模板、`interior-design` 专家（6 个 skill）、34 条规则、DXF/DWG、两套 fixture |
| MiniApp 自动配置 | 模板 `services.json` + `auto_grant_capabilities`；extension 服务与私有网络自动供给（`8878a44e`） |
| 运行时修复 | HITL 模型/用户 scope、空回复 fallback、空白 assistant 行、PII 边界、虚拟路径媒体、公开链接 stale 提示 |
| 规模 | `infra/` 从约 16.5 万行增至约 16.99 万行；专家模板 25 个；子包新增 `design` |
| 仍未解决 | 四条平台不变量（安装/上下文/历史/发布）——v1.1.0 的主题 |

### 11.1 文档漂移提示

| 文档 | 漂移 | 以何为准 |
|---|---|---|
| `AGENTS.md` §5 | 子包表只列 14 个主要子包，未收录 `design/` 等；当前实际 24 个 | 代码/本文 §2 |
| `docs/architecture.md` | 启动顺序未展开 `_boot_runtime()` 的完整装配；API 路由数量未更新 | 本文 §3.1 |
| `docs/interior-design-miniapp-plan.md` | 部分状态段仍写“extension 需手动配置”“2 个 skill”“25 个用例” | 代码/功能清单 §10 |
| `api/routers/` | 约 21 个模块直接 import `infra.db` / `octop_harness`（多为 Row 类型/探测），属轻度漂移，未违反硬禁令 | review 时按 router thin 原则处理 |

---

## 12. 代码索引

| 主题 | 入口 |
|---|---|
| 启动 | `src/octop/launch.py`、`src/octop/infra/server.py` |
| API | `src/octop/api/app.py`、`src/octop/api/routers/` |
| Agent | `src/octop/infra/agents/manager.py`、`.../experts/`、`.../teams/` |
| 网关 | `src/octop/infra/gateway/processor.py`、`.../hitl/`、`.../slash/` |
| MiniApp | `src/octop/infra/apps/service.py`、`.../tools.py`、`.../access.py`、`.../sandbox.py` |
| 历史 | `src/octop/infra/history/`、`src/octop/infra/db/repos/thread_messages.py` |
| 事件 | `src/octop/infra/events/` |
| 调度 | `src/octop/infra/cron/` |
| 连接器 | `src/octop/infra/connectors/` |
| 身份 | `src/octop/infra/users/`、`src/octop/api/deps.py`、`src/octop/api/middleware/jwt_auth.py` |
| 工作区 | `src/octop/infra/backend/resolver.py`、`.../adapter.py` |
| 内装内核 | `src/octop/infra/design/` |
| 运维 | `src/octop/infra/setup/`、`.../backup/`、`docker/`、`desktop/`、`fnos/` |
| 前端 | `dashboard/src/` |
| 数据 | `src/octop/infra/db/migrations/`、`.../db/services.py` |
