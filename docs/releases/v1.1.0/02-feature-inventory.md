# OctopOS 功能清单（2026-12-03）

> 状态：reference / release baseline
> 口径：**以当前代码、`CHANGELOG.md` 与权威现状文档为准**。仓库里多份 `light-apps-*` / `miniapp-*` 文档是不同阶段的设计稿，本文只保留已落地事实，并把明确未落地的部分单列。
> 相关文档：[系统架构](./01-architecture.md)、[FRD](./03-frd.md)、[MiniApp 功能与架构现状](../../miniapp-overview.md)、[AgentOS 状态复盘](../../agent-os-status-review.md)

---

## 0. 成熟度图例

| 标记 | 含义 | 判定依据 |
|---|---|---|
| **GA** | 可对外交付；有文档、测试与明确边界 | 代码 + 测试 + 文档 + 真机/生产验证 |
| **Beta** | 主路径可用；存在已知限制或验证面不足 | 代码 + 定向测试；缺口已文档化 |
| **Partial** | 核心已实现；关键子能力未完成 | 代码 + 文档明确列出未实现项 |
| **Planned** | 只有设计/路线图，未进入主路径 | 文档/分支，无可用入口 |

> 成熟度是**功能维度**的判断，不等于代码质量；平台级不变量见 [FRD](./03-frd.md)。

---

## 1. 总览矩阵

| 域 | 代表能力 | 成熟度 | 主要入口 |
|---|---|---|---|
| 交互入口 | Web 控制台、桌面 Shell、CLI、IM、HTTP/WS/SSE、ACP | GA（桌面 Shell 为 Beta） | `dashboard/`、`src/octop/cli/`、`src/octop/api/` |
| Agent 运行时 | 多用户、多 Agent、生命周期、provider、工具、MCP、技能、记忆 | GA | `infra/agents/` |
| 专家与团队 | 专家库、团队目标/任务/派发/审批/预算 | GA（团队 L2）/ Beta（自主/预算） | `infra/agents/experts/`、`infra/agents/teams/` |
| MiniApp | 数据表、沙箱 HTML、SDK、能力清单、协作、发布、AI 任务、外部服务 | GA（发布生命周期待加固） | `infra/apps/`、`dashboard/src/pages/apps/` |
| 身份与访问 | 平台/app/guest token、成员/邀请/加入码、host policy、IM `/link` | Beta（未发布增量） | `infra/apps/access.py`、`infra/users/` |
| 连接器 / MCP | 31 个连接器、OAuth、MCP gateway、custom MCP | GA | `infra/connectors/` |
| 知识 / 记忆 | 知识库 RAG、可迁移记忆、用户档案/强记忆 | GA | `infra/knowledge/`、`octop-memory` |
| 技能 / 插件 | 技能包、SkillHub、插件安装 | GA | `infra/skills/`、`infra/agents/plugins/` |
| 事件 | webhook、连接器轮询、订阅、投递、死信、MiniApp inbox | Beta（已知缺口） | `infra/events/` |
| 调度 | cron、应用级调度、一次性任务 | GA / Beta | `infra/cron/`、`infra/apps/scheduler.py` |
| 运维 | 首启、TLS、备份、更新、systemd/launchd、Docker、Desktop、FnOS | GA | `infra/setup/`、`docker/`、`desktop/`、`fnos/` |
| 安全 | JWT/SSO/LDAP、ACL、PII、HITL、沙箱、能力位 | Partial（基础 ACL GA；工具级审计/服务端能力校验缺失） | `api/deps.py`、`infra/apps/sandbox.py`、`infra/agents/security` |
| 内装设计 | 专家 + 模板 + 几何内核 + 导出 | Beta → GA（本版本目标） | `infra/design/`、`infra/apps/system_templates/interior-plan/` |

---

## 2. 交互入口

### 2.1 Web 控制台 / Dashboard

| 能力 | 状态 | 说明 |
|---|---|---|
| 登录、首启向导、用户管理 | GA | JWT、邀请码、OIDC、LDAP |
| 对话（WS 流式、思考/工具过程、附件） | GA | `/api/agents/{id}/chat/ws`；HITL 审批卡片 |
| 专家库、团队、云端 Bridge | GA | 侧栏分专家/团队/云端 |
| MiniApp 工作台（看板、桌面、全部小程序） | GA（桌面 Shell 部分 Beta） | 多 Board、12 列网格、桌面 Shell |
| 桌面 Shell | Beta | 窗口注册表、Dock 2.0、Mission Control、命令面板、通知中心、会话恢复；布局仅存 localStorage |
| 设置（模型、连接器、通道、技能、插件、记忆、知识库） | GA | 中文/英文 |
| 通知中心 | GA | 服务端持久化 inbox + WS 帧；轮询降级 |

### 2.2 CLI

| 能力 | 状态 | 说明 |
|---|---|---|
| `octop init` / `run` / `stop` / `status` | GA | 本地数据目录、服务生命周期 |
| `octop chats`（send/repl/get） | GA | 嵌入式 `OctopServer` |
| `octop agent` / `provider` / `models` / `cron` / `channel` | GA | 离线与嵌入式混合 |
| `octop bridge` | GA | 跨实例连接 |
| `octop acp` | GA | 双向 ACP |
| 备份/恢复、技能导入导出 | GA | 见 `cli/` 模块 |

### 2.3 IM 通道

| 能力 | 状态 | 说明 |
|---|---|---|
| 飞书、钉钉、企业微信、微信、QQ、Telegram、Discord | GA | 文本、富媒体、文件、审批 |
| MQTT、小易、元宝 | GA / Beta | 按通道能力 |
| 插件通道 | GA | `plugin_channels.py` 注册 |
| IM 身份绑定 `/bind`、`/link` | GA | owner 私聊验证、guest 链接 |
| Web ↔ IM 双向同步 | GA | 排队、超时、未读数 |

### 2.4 API / 集成

| 能力 | 状态 | 说明 |
|---|---|---|
| HTTP / WebSocket / SSE | GA | OpenAPI + Scalar `/api/docs` |
| ACP（出站/入站） | GA | IDE/终端与外部编码 Agent |
| Agent MCP gateway | GA | 别的程序调用 Agent |
| 外部事件 webhook | GA | HMAC 签名、重试、死信 |
| Bridge（Octop ↔ Octop） | GA | 跨实例专家、文件、历史 |

---

## 3. Agent 运行时

| 能力 | 状态 | 说明 |
|---|---|---|
| Agent 生命周期（创建/启动/停止/重载） | GA | `AgentManager` 全局注册表 |
| 多用户与工作区隔离 | GA | `agents.user_id` 行级归属；管理员 bypass |
| 多 provider + 本地 Ollama | GA | 模型健康切换、fallback |
| 工具生态 | GA | 内置工具、插件工具、MCP、Agent MCP |
| MCP 挂载 | GA | 连接器、custom MCP、延迟加载 |
| 技能 / 技能包 | GA | 内置 + SkillHub + 导入导出 |
| 记忆 | GA | `octop-memory`；用户档案/强记忆/候选审核 |
| 知识库 RAG | GA | 文档解析、文件夹、检索 |
| 子智能体 / `ask_agent` | GA | 团队与委派 |
| 人格 / SOUL / MBTI | GA | 专家模板与 persona |
| 浏览器自动化 | GA | Playwright 会话 |
| 语音 STT/TTS | GA |  edge-tts、腾讯云流式 |
| 远程桌面 / Android adb | Beta | 可选能力，按环境 |
| 主动照护 | Beta | 三条路径并存，已知调度缺口 |

---

## 4. 专家与团队

| 能力 | 状态 | 说明 |
|---|---|---|
| 专家库 | GA | 25 个内置专家模板（含 `default` 与 `interior-design`） |
| 专家共享 / 分组可见性 | GA | 替代单一 `is_shared` |
| 团队目标 | GA | `team_goals` + `goal_deliverables` |
| 任务 | GA | `team_tasks` 9 态 + 依赖 + 优先级 + 截止 |
| 编排 | GA | `TeamCoordinator` + `TeamDispatcher` + `DecisionRunner` |
| 自主 | Beta | `TeamAutopilot` + `TeamSweeper`；goal-only 唤醒、self-execute HITL 仍有断点 |
| 预算 | Beta | token 维度、opt-in；无金额/预扣/全路径计费 |
| 审批 | GA | `hitl_pending` 持久化 + 频道内审批 |
| 验收/证据/绩效 | Partial | 缺独立验收人与绩效视图 |

---

## 5. MiniApp

### 5.1 创建与数据

| 能力 | 状态 | 说明 |
|---|---|---|
| Agent 工具创建 | GA | `app_create` / `app_add_table` / `app_write_html` / `app_append_row` 等 |
| 系统模板 | GA | 8 个：客户跟进、月度开支、库存盘点、项目任务、费用报销、内容审核、视频审片、装修方案 |
| 快速模式（Excel/CSV） | GA | 确定性渲染，不走 LLM |
| 数据表 | GA | 12 表/应用、50 列/表、2 万行/表、5 MB；行级 CAS、幂等、懒迁移 |
| 查询下推 | GA | SQLite `json_extract` / PG `jsonb->>`；2 万行约 47ms |
| 导入/导出/备份 | GA | Excel/CSV、zip 备份恢复 v3 |
| 行级历史 | GA | v40 |
| PII | GA（MiniApp）/ Partial（平台） | 列级标记、值级脱敏、公开面脱敏、行级归属；平台级统一 PII 治理未声明 |
| 引用列 / 聚合 | Partial | 基础可用；复杂 join/钻取不支持 |

### 5.2 界面与运行时

| 能力 | 状态 | 说明 |
|---|---|---|
| 单文件 HTML | GA | ≤2MB、全内联、无远程脚本/样式/图片 |
| `window.octopApp` SDK | GA | 23 个顶层方法；`service()` 8 个子方法 |
| 能力清单 | GA | 14 个能力位；13 个接入链路，`schedules.manage` 预留 |
| 双层沙箱 / CSP | GA | iframe `srcdoc` + wrapper CSP；动态 `media_paths` |
| 页面写能力 | GA | `updateRow` / `updateRows` / `deleteRow` / `upload` |
| AI 生成 | GA | `octopApp.generate`；应用内只读数据助手 |
| 外部游戏 | GA | 白名单、一次性 token、结果回写 |
| 实时刷新 | GA | `data_version` 5 秒轮询 + `onDataChange` |
| 2.5D / 大页面 | GA | 内装模板；2MB 上限 |

### 5.3 协作、身份与发布

| 能力 | 状态 | 说明 |
|---|---|---|
| 角色 | GA | owner / admin / `edit_data` / `edit_structure` / `view` |
| 成员/邀请/加入码 | Beta（未发布增量） | schema v47；host 审批 |
| guest 会话与门户 | Beta（未发布增量） | `/join`、`/my`；app/guest token |
| IM 身份 | Beta（未发布增量） | `channel_identities`、`/bind`、`/link`、`app_share_link` |
| 公开链接 | GA（基础）/ Beta（分享卡） | token、发布快照、OG 分享卡、限流、撤销 |
| 发布快照 | Partial | 单份快照 + `previous_html` 单步回滚；无版本历史 |
| 公开页降级 | Partial | 缺表裸 404；本版本 FR-4 修复 |
| 应用交接 | GA | 删除守卫、owner 转移 |
| 看板 | GA | 个人多 Board、12 列网格、缩放/锁定/撤销/全屏 |
| 桌面 | GA | 窗口、Dock、Mission Control、通知 |
| 迁移包 v2 | Planned | 未实现 |
| 公开看板 | Planned | 未实现 |

### 5.4 AI 任务与外部服务

| 能力 | 状态 | 说明 |
|---|---|---|
| AI 任务 | GA | `summarize_row` / `table_digest` / `pre_review`；`light_app_tasks` |
| 任务 API/SDK | GA | 创建/查询/取消；应用详情「AI 任务」页签 |
| 任务通知 | GA | `notifications` kind=`app_task` |
| 每应用每日 token 上限 | Beta | check-then-run，非预扣 |
| 外部读服务 | GA | `provider=connector` / `external`、`builtin.dataset`、URL 前缀、缓存、限流 |
| 外部写服务（V1-B） | Beta（未发布增量） | `provider=extension`、幂等账本、两阶段确认、分片上传、媒体 Range；扩展 read 侧未开放 |
| 视频审片模板 | Beta（未发布增量） | `video-workbench` |
| 事件收件箱 | Beta | `app.inbox`、`octopApp.events()` / `ackEvents()`；`app_event` WS 无消费者 |
| 出站 Webhook | Beta | `events.emit`、`light_app_webhooks`；无 ordering |
| 应用级调度 | Beta | `light_app_schedules`、DB 租约、退避、快照刷新；`run_agent` 未实现 |
| 预算治理（S1/S2） | Planned | 预扣/结算、成本页签 |

---

## 6. 连接器、MCP、技能与插件

| 能力 | 状态 | 说明 |
|---|---|---|
| 连接器目录 | GA | 31 个；`catalog.json` 内置元数据 + i18n |
| OAuth / 凭据加密 | GA | 服务端加密存储，不回传页面 |
| MCP gateway | GA | 内部 MCP、custom MCP、外部 MCP server |
| 连接器工具 | GA | 只读/写工具白名单；URL 前缀；SSRF |
| SkillHub | GA | 市场、安装、导入导出 |
| 技能包 | GA | 版本、打包下载开关 |
| 插件 | GA | 内置 + 上传安装；进程内 Python |
| 自定义 MCP | GA | `streamable_http`、延迟加载 |
| Agent MCP gateway | GA | 对外暴露 Agent |

---

## 7. 知识、记忆、语音、浏览器

| 能力 | 状态 | 说明 |
|---|---|---|
| 知识库 | GA | 文档、文件夹、RAG、检索 |
| 文档解析 | GA | PDF/Word/PPT/Excel/Markdown 等 |
| 记忆 | GA | `octop-memory`、可迁移、用户档案/强记忆 |
| 记忆冲突审核 | GA | 手动优先、候选审核 |
| STT/TTS | GA | edge-tts、腾讯云流式；模型健康切换 |
| 浏览器 | GA | Playwright 会话；`octop-browser` |
| 远程桌面 | Beta | 可选；按环境 |
| Android adb | Beta | 探测/远控；可选 |

---

## 8. 运维与部署

| 能力 | 状态 | 说明 |
|---|---|---|
| 安装脚本 / wheel | GA | `~/.octop/` 隔离环境 |
| Docker / Compose | GA | 多架构镜像、国内源 |
| Desktop 客户端 | GA | Windows/macOS/Linux |
| FnOS 安装包 | GA | ARM |
| 首启向导 | GA | 管理员、数据库、模型、通道 |
| TLS / Let's Encrypt | GA | 自动签发、双端口 |
| systemd / launchd | GA | 服务安装 |
| 备份 / 恢复 | GA | 手动/自动、系统归档、MiniApp zip |
| 在线更新 | GA | 检查更新、原地升级 |
| 多存储后端 | GA | local / Docker / COS / S3 / 远程 |
| 监控 | Partial | 进程内指标、usage、observability；Dashboard 已有 `TrajectoryInspector`；无统一 turn span、最大 chunk gap、Prometheus 导出 |
| 多用户/角色 | GA | 管理员/普通用户 |
| SSO / LDAP | GA | OIDC / LDAP |
| 审计 | Partial | 管理动作有 `audit_log`；工具调用/行写入无统一审计 |
| 合规/保留期 | Partial | 事件/控制表保留期不齐 |

---

## 9. 安全与权限

| 能力 | 状态 | 说明 |
|---|---|---|
| JWT / 会话 | GA | 平台 token |
| app token / guest token | GA | 单应用 scope；guest 门户 |
| 资源 ACL | GA | agent / app / 知识库 / 频道 |
| Agent 归属校验 | GA | `_assert_agent_owner` / admin bypass |
| MiniApp 授权内核 | GA | `authorize()`、`Decision`、PII policy |
| 行级归属 / PII | GA（MiniApp）/ Partial（平台） | `row_owner_user_id`、`member_visible` |
| HITL 审批 | Beta | 持久化 + 频道内审批 + 通知；self-execute HITL 未接线 |
| 沙箱 | Partial | MiniApp 双层 iframe/CSP 较完整；Agent 默认 host-rooted `local_shell`，Docker/bwrap 可选 |
| 能力位 | Partial | 14 位中 13 位执行；服务端仅对少数端点二次校验，其余依赖前端桥 + ACL |
| 工具级审计 | Partial | 仅管理动作；无统一工具调用审计 |
| 密钥存储 | Partial | `secrets` 明文 bytes；备份含密钥 |
| 备份加密 | Planned | P2-2 |

---

## 10. 内装设计专题（当前分支）

### 10.1 组成

| 层 | 内容 | 位置 |
|---|---|---|
| 模板 | `interior-plan`：平面图 / 2.5D、诊断清单、房间面积、BOM、DXF/DWG 导出 | `src/octop/infra/apps/system_templates/interior-plan/` |
| 专家 | `interior-design`：SOUL/AGENTS/BOOTSTRAP + 6 个 skill（意图澄清、尺寸录入、检查、连接器、交付、IR 契约） | `src/octop/infra/agents/experts/library/interior-design/` |
| 内核 | `octop.infra.design`：IR、34 条规则、算量、`apply_ops`、REST/MCP、导出 | `src/octop/infra/design/` |
| 自动配置 | 模板 `services.json` + `auto_grant_capabilities`；extension 服务自动供给 | `service.py`、`templates.py` |
| 测试 | 两套真实户型 fixture、三链路集成、Chromium 页面回归 | `tests/unit/design/`、`tests/integration/` |

### 10.2 规则覆盖

已实现 34 条规则（`src/octop/infra/design/checks.py` 的 `RULES` 注册表），覆盖：

| 类别 | 示例 |
|---|---|
| 几何 | 墙缝、墙重叠、房间闭合、洞口归属/越界/重叠、家具重叠、固定设备贴墙 |
| 通行 | 入口连通、600mm 净宽、门扇扫掠、门把手净空 |
| 净空 | 座椅站立/通行、衣柜/电器/洁具前净空、厨房通道、配对间距 |
| 采光/隐私 | 窗地比、服务窗、入户视线、公私分区 |
| 安全 | 湿区电气、用水电器给排水、通风待确认 |
| 人体工学 | 座高差、高柜层高 |
| 目录 | 未知 `kind` / `mep.type` 报 `not_verifiable` |

规则只在几何内核实现；页面只渲染诊断；专家不得把未跑规则说成通过。

### 10.3 验证与限制

| 项 | 状态 |
|---|---|
| 两套 fixture（84.24㎡ 两室两厅、38.88㎡ 客餐厨） | ✅ 快照断言 |
| 测试规模 | ✅ `tests/unit/design` 6 个文件 + 2 个集成文件，约 104 个测试函数；3 个 Chromium 页面用例 |
| 专家 → 内核（MCP） | ✅ 真服务测试 |
| 页面 → 内核（extension） | ✅ 真服务测试 |
| custom MCP 延迟加载 | ✅ 真机验证 |
| Chromium 页面 IR 契约 | ✅ 回归测试 |
| DXF 导出 | ✅ `ezdxf` |
| DWG 导出 | ✅ 需 ODA File Converter；未配置返回 503 |
| 真实户型走查 | ✅ 81㎡；修复后仅剩通风 `not_verifiable` |
| 规则清单与专家话术一致 | ✅ 未实现规则标注“待专业确认” |
| 内核部署 | ◐ 需补 systemd/Docker 示例与健康检查文档 |
| `/jobs` 3D 长任务 | ❌ 计划中，未实现 |
| `brief.constraint` / `requirement.trace` | ❌ 语义规则未实现；由专家人工判断并标注“未经确定性校验” |
| extension 服务 read 侧 | ❌ 页面目前只有 `invoke` 写链路 |
| 自动供给真机复验 | ◐ `8878a44e` 后只有单测；需在 v1.1.0 GA 前补一次全新实例走查 |
| 模型长规划只回 thinking | 已知模型侧限制；拆小步可解 |

> **文档漂移提示**：`docs/interior-design-miniapp-plan.md` 的部分状态段仍写“extension 服务只能手动配置”“2 个 skill”“25 个用例”，与当前代码（自动供给、6 个 skill、约 104 个测试函数、34 条规则）不一致。引用时以代码与本文为准，计划文档只保留设计与契约。

### 10.4 与平台的关系

```text
专家（对话面） ──MCP──► 几何内核（确定性）
     │                      ▲
     │ app_* 工具           │ extension service
     ▼                      │
MiniApp（复核面） ──────────┘
```

- IR 存在 MiniApp 表中，内核无状态；
- 页面无服务端执行、无网络，只做展示与人工复核；
- 修复由专家/用户决定，内核只给诊断与算量。

---

## 11. `[Unreleased]` 相对 1.0.2 的增量

按主题归纳（不是逐条 CHANGELOG）：

| 主题 | 主要增量 |
|---|---|
| 产品品牌 | OctopOS 更名；包名/CLI/数据目录/环境变量保持兼容 |
| MiniApp 基础 | 页面 2MB、看板/桌面改版、详情抽屉、协作权限、公开面表级 `public_visible` |
| MiniApp AI-native | AI 任务、任务 API/SDK、任务通知、图片上传、查询下推、内容审核模板 |
| MiniApp 外部服务 | V1-B extension、幂等账本、两阶段确认、分片上传、媒体 Range、动态 CSP、视频审片模板 |
| MiniApp 身份 v3 | app/guest token、成员/邀请/加入码、host policy、guest 门户、IM `/link` |
| MiniApp 发布 | 分享卡、OG、当前链接回显、公开范围预览 |
| 桌面 Shell | 窗口注册表、Dock 2.0、Mission Control、命令面板、通知中心、会话恢复、资源治理 |
| 内装设计 | 模板、专家、几何内核、34 条规则、DXF/DWG、阈值覆盖、两套 fixture |
| 事件/调度 | 应用级调度、事件收件箱、出站 webhook、失败退避 |
| 安全 | PII 行级/值级、OIDC 登录码防伪、工具守卫 |
| 其它 | 语音、连接器、知识库、技能导出导入、LDAP、Bridge |

---

## 12. 明确未实现 / 半实现

| 项 | 状态 | 说明 |
|---|---|---|
| 事件 `expert.turn` 幂等 | ❌ | 崩溃重试可能重复执行；FR-8 |
| 事件 retention / ordering / payload 治理 | ❌ | 外部事件 30 天硬编码；`team_events` 无清理；无 `ordering_key` |
| `app_event` WS 消费者 | ❌ | 只发不收；当前用 `app.inbox` 轮询 |
| `WorkspaceFileRef` | ❌ | 媒体路径仍靠字符串解析；已有 `ThreadArtifact(path+agent_id)` 弱等价结构，但未覆盖媒体/后端/URL；P1-4 |
| MiniApp 发布版本历史 | ❌ | 单份快照 + `previous_html`；FR-4 |
| 公开看板 | ❌ | R2.4 / S8 |
| Bundle v2 / 跨主机迁移 | ❌ | R3 |
| `schedules.manage` 能力位 | ◐ | 预留，未接执行链路 |
| MiniApp 预算预扣/结算 | ❌ | S1；当前 check-then-run |
| 成本/任务可观察性 | ◐ | 有 usage/任务页；缺每任务成本/p95 |
| 工具调用审计 | ❌ | 只有管理动作 |
| 备份加密 / secrets 排除 | ❌ | 备份含明文密钥 |
| 多 worker / 分布式 | ❌ | 单进程模型；ADR 001 |
| 多租户 | ❌ | 无 tenant；每客户一实例 |

---

## 13. 代码索引

| 域 | 入口 |
|---|---|
| API 路由 | `src/octop/api/routers/`（96 个模块） |
| Agent | `src/octop/infra/agents/` |
| MiniApp | `src/octop/infra/apps/` |
| 身份/访问 | `src/octop/infra/apps/access.py`、`src/octop/infra/users/` |
| 网关/IM | `src/octop/infra/gateway/` |
| 事件 | `src/octop/infra/events/` |
| 调度 | `src/octop/infra/cron/` |
| 历史 | `src/octop/infra/history/` |
| 连接器 | `src/octop/infra/connectors/` |
| 知识库 | `src/octop/infra/knowledge/` |
| 技能 | `src/octop/infra/skills/` |
| 内装内核 | `src/octop/infra/design/` |
| 运维 | `src/octop/infra/setup/`、`src/octop/infra/backup/` |
| 前端 | `dashboard/src/pages/`、`dashboard/src/components/` |
| CLI | `src/octop/cli/` |
