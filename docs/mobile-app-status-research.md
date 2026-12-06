# 移动 App 功能与技术栈现状调研

> 日期：2026-11-29
> 仓库：`yueshi/OctopOS`（fork），分支 `feature/miniapp-ai-native`（HEAD `52800c44`）
> 上游基线：`TencentCloud/Octop`（`main` = v1.0.3b8，`3935f843`，2026-11-27）
> 口径：结论以代码与测试为准，不采信文档自述。行号以当前分支为准。

---

## 0. 结论摘要

**一句话**：本 fork 的"移动 App"是 **MiniApp（AI 生成的小应用，零后端单文件 HTML）**，它与"手机端访问平台"是两件事，且当前**没有**原生移动客户端。上游 Octop 的移动端主线是 **iOS PWA + 官方 React Native 客户端（OctopBot）**，本 fork 两者都没有。

| 维度 | 本 fork | 上游 Octop |
|---|---|---|
| MiniApp（AI 小应用） | ✅ 独有，67 个后端文件，schema v52 | ❌ 完全没有 |
| 手机端访问平台 | ⚠️ 仅 Web 控制台可响应式访问 | ✅ iOS PWA + OctopBot(RN) + 社区鸿蒙客户端 |
| 远程手机（adb 投屏） | ⚠️ 早期实现，落后上游 | ✅ 已重构进 `infra/control/` |
| 桌面壳 | ✅ Wails v3 + portable Python | Electron |

**最重要的一条**：上游的 MiniApp 对应物在 `market/`（专家/插件市场），而本 fork 的 MiniApp 走的是完全自研的 `infra/apps/`（67 文件、schema v52、AI-native 任务运行时）。本 fork 在 MiniApp 上是**领先上游**的，但代价是**没有跟上上游的移动端基础设施**。

---

## 1. 术语澄清：三种"移动"混在一起了

调研中最容易误判的地方。本仓库里同时存在三个东西：

| # | 名称 | 是什么 | 与"移动 App"关系 |
|---|---|---|---|
| 1 | **MiniApp**（代码名 `light_app*`） | AI 生成的零后端单文件 HTML 小应用，数据存 SQLite，跑在 iframe 沙箱里 | ✅ **通常所说的"移动 App"**（面向终端用户的应用） |
| 2 | **Remote Phone**（`infra/mobile`） | 用 adb 控制 Android 真机/容器：投屏、点击、键盘、远程 shell | ❌ 是"Agent 操作手机"，方向相反 |
| 3 | **Web 控制台的移动端适配** | dashboard 在手机浏览器/PWA 里的可用性 | ⚠️ 这才是"手机 App 入口" |

**#2 与 #1 完全无关**：`src/octop/infra/apps/` 里搜 `mobile|phone|android` 只命中 PII 手机号（`src/octop/infra/apps/pii.py:25,54`）；`dashboard/src/components/MiniAppFrame/` 里 0 个 mobile 引用。分支名 `feature/miniapp-ai-native` 里的 miniapp 是 #1，mobile 是搭车带过来的老功能（提交 `98e2ed10`，2026-08）。

---

## 2. MiniApp 现状（#1）

### 2.1 技术栈

**后端**（Python 3.12 + FastAPI + SQLite/PG）：

| 层 | 实现 | 位置 |
|---|---|---|
| Agent 工具 | 42 个 `app_*` LangChain 工具，按 read/write/sensitive 风险过滤 | `src/octop/infra/apps/tools.py`（`tool_policy.py:35` 风险表） |
| 提示词 | 唯一模板 `light_apps.system_prompt`（i18n），注入到有 app 工具的 Agent 的 system prompt | `src/octop/infra/apps/prompt.py:28` + `src/octop/i18n/zh.json:897` |
| 生成模型 | **无专用模型** —— schema 和 HTML 都由干活的 Agent 自己写 | `src/octop/infra/apps/tools.py:1323`（建表）、`:1548`（写 HTML） |
| 快速创建 | 确定性推断（不调 LLM）+ 模板拼装 HTML | `src/octop/infra/apps/inspect.py`、`viewgen.py:28,134` |
| 沙箱 | 双层 iframe（外层 `frame-src 'none'` 防自导航逃逸）+ CSP + WebRTC 冻结 | `src/octop/infra/apps/sandbox.py:31,45,53,205,278` |
| 能力投影 | 14 个能力位，前端 allowlist + 服务端二次校验 | `capabilities.py:20-33`、`dashboard/src/components/MiniAppFrame/capabilities.ts:64` |
| 运行时 | `light_app_tasks` + Tier 0–2 + 单车道租约（`LEASE_SECONDS=300`） | `src/octop/infra/apps/tasks.py`、`task_runner.py:39` |
| 数据 | schema **v52**，SQLite/PG 双份迁移 | `src/octop/infra/db/migrations/052_*.sql` |
| 核心服务 | `service.py` 1.06 万行、`apps.py` 路由 5641 行 | `src/octop/infra/apps/` |

**前端**（React 18 + Vite 6 + TS 5.8 + Ant Design 5 + react-grid-layout + recharts + xterm + monaco，纯 SPA 无 SSR）：

| 组件 | 位置 |
|---|---|
| 沙箱宿主 | `dashboard/src/components/MiniAppFrame/index.tsx:537`（23 个 bridge 方法，postMessage 通信） |
| 沙箱镜像实现 | `sdk.ts` / `wrapper.ts` / `appCsp.ts` / `bridge.ts` / `capabilities.ts`（前后端双份，注释要求同步） |
| 工作台桌面 | `DesktopGrid.tsx` **3547 行**（窗口管理/拖拽/缩放/层级），`desktopWindows.ts:49` 定义 8 种窗口类型 |
| 公开只读页 | `src/octop/api/routers/public_apps.py:605` |

### 2.2 三条创建路径

| 路径 | 触发 | schema | HTML | 调 LLM |
|---|---|---|---|---|
| A. Agent 自主生成（主路径） | 对话里调 `app_*` 工具 | Agent 自己写 columns | Agent 自己写 HTML | 是 |
| B. 快速创建 | 传 Excel/CSV | 服务端确定性推断 | `viewgen.render_multi_html` | 否 |
| C. 模板创建 | 模板画廊（7 个系统模板） | 模板自带 | 模板自带 | 否 |

### 2.3 分发现状

| 能力 | 状态 |
|---|---|
| 发布快照（冻结 HTML + 公开表结构） | ✅ `service.py:7303` |
| 只读公开链接 `/p/{token}` | ✅ token 只存 SHA-256 hash，`service.py:7201` |
| 限流 / 撤销 / 过期 | ✅ `public_apps.py:106` |
| OG / Twitter 分享元数据 + `share.png` 缩略图 | ✅ `public_apps.py:294,471` |
| 个人一次性登录链接 | ✅ `app_access_link.py` |
| **发布历史 / 多版本** | ❌ `light_app_publication_versions` 表不存在，只有单版 HTML 回滚 |

### 2.4 AI-native 落地情况（对照 `docs/miniapp-ai-native-plan.md` 的 P0–P4）

以代码为准，不看文档自述：

| 阶段 | 判定 | 证据 |
|---|---|---|
| **P0** 调度必修、备份 ACL、能力覆盖测试 | ✅ 属实 | `scheduler.py:135,158-186`、迁移 `049`、`tests/unit/apps/test_page_capability_coverage.py` |
| **P0** 全量 `make all` 全绿 | ❌ **仍未达成** | `docs/miniapp-overview.md:56` 自述"因资源受限未跑完，尚未得到一次完整全绿记录" |
| **P1a** 任务表 + Tier 1 + usage 归因 | ✅ 属实 | 迁移 `050`/`051`、`task_types.py:57`、`tasks.py:313` |
| **P1b** Tier 2 受限 Agent（每表重新鉴权） | ✅ 属实 | `task_types.py:73`、`tasks.py:345,435` |
| **P1b** 每应用每日 token 上限 | ⚠️ **check-then-run**，并发可超卖 | `tasks.py:41,181-188` |
| **P2** 任务 UI、上传、查询下推、通知、审核参考应用 | ✅ 属实 | `AppTasksPanel.tsx`、`repos/apps.py:614` JSON 查询下推、`task_runner.py:185` |
| **P3** 预算（`usage_budgets`/`usage_reservations` 原子预扣） | ❌ **完全未实现** | 全仓库 grep 零命中 |
| **P3** 成本归因（`cost_micros`/`funding_source`/`billing_subject`） | ❌ 未实现 | grep 零命中，无 per-app usage 路由 |
| **P3** Task profile 版本化 + app pin | ❌ 未实现 | profile 只在 `task_types.py:130` 的代码 dict 里，无表、无 pin |
| **P3** Tier 3 / HITL / `ai.expert_task` / checkpoint 恢复 | ❌ 未实现 | `capabilities.py` 无 `ai.expert_task`；`tasks.py` 无 `waiting_approval` 状态 |
| **P3** 发布历史 / `CAPABILITIES_VERSION` | ❌ 未实现 | grep 零命中 |
| **P4** 公开看板 / Bundle v2 / MCP Apps 门面 | ❌ 未实现 | — |

**额外发现（文档没写、代码已有的）**：schema v52 已有 V1-B 外部写服务 —— `provider=extension` 读写契约、幂等账本、两阶段确认、50MB 分片上传、媒体 Range/206 代理 + 30 分钟短时 token、动态 CSP（`media_paths`）、`allow_private_network`（admin only）。这部分**超出计划文档的描述**。

---

## 3. 手机端访问平台的现状（#3）—— 本 fork 的真正短板

### 3.1 已有的

| 项 | 状态 | 位置 |
|---|---|---|
| PWA manifest | ✅ | `dashboard/public/manifest.json` |
| Service Worker | ✅ `vite-plugin-pwa`，`registerType: "prompt"` + 离线兜底 `offline.html` | `dashboard/vite.config.ts:214` |
| viewport | ✅ `width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content` | `dashboard/index.html:8` |
| safe-area 变量 | ⚠️ **仅 2 处**：`layout.css:24-27` 定义 4 个 CSS 变量，`AgentProfileDrawer.tsx:299` + `PwaInstallPrompt` 用到 | 上游有 **21 个文件** |
| `useIsMobile()` 适配 | ✅ 导航/字号/卡片表格等通用组件 | `dashboard/src/hooks/useIsMobile.ts` |

### 3.2 缺失的

| 缺口 | 事实 |
|---|---|
| **MiniApp 详情页/桌面工作台无移动端布局** | `DesktopGrid.tsx` 里 `useIsMobile` 出现 **0 次**；3547 行的多窗口桌面网格在手机上不可用 |
| **上游的 iOS PWA 修复未回迁** | 上游 CHANGELOG 有多条：iOS 状态栏不透明化、`safe-area-inset-top` 垫高 Header/抽屉、登录页与设置向导补 safe-area（`#664`/`#874`）、移动端输入框避让视口。本 fork 无这些 |
| **无原生移动客户端** | 仓库里无 RN/Flutter/原生工程 |
| **MiniApp 无独立移动端外壳** | 生成的是桌面 HTML；只有 `viewgen.py:241` 的模板带了 `@media (max-width:700px)` 基础响应式 |
| **公开页是唯一天然可用的移动入口** | `public_apps.py:504` 有 viewport meta + flex 布局，手机浏览器可直接打开分享链接 —— 但它只是只读快照，无交互能力 |

---

## 4. Remote Phone（#2）与上游的差距

### 4.1 代码来源

本 fork 的 `src/octop/infra/mobile/` 是从上游搬来的老版本。上游已重构为 `src/octop/infra/control/mobile/`（把 mobile/desktop/browser 三者统一到 `infra/control/` 一层）。逐文件比对：

| 文件 | 状态 |
|---|---|
| `adb.py` / `h264.py` / `probe.py` / `agent_control.py` | **完全一致** |
| `setup.py` / `config_probe.py` | 仅 import 路径差异 |
| `docker_install.py` | 有差异 |
| **`tools.py`** | **有实质差异**（见下） |

### 4.2 上游做对了什么（值得回迁）

**`tools.py`：`mobile_screenshot` 从"写本地磁盘"改为"落进 Agent 的真实 workspace"**。上游把 `build_mobile_tools(config, *, user_repo, paths: PathLayout)` 改成 `workspace_for: Callable[[str], Any]`，通过 harness 的 `BackendWorkspace` 解析，截图进 agent 的 scoped root / docker 沙箱 / 远程后端；拿不到 workspace 时才退回 base64 内联（`infra/control/mobile/tools.py`）。本 fork 用 `PathLayout.from_env()` 硬写本地路径，**与本 fork 自己的 Docker/COS 工作区后端不兼容** —— 这是一个实打实的 bug。

**目录层级**：上游 `infra/control/{mobile,desktop,browser}` 统一"控制端"语义。

### 4.3 上游也有的问题（本 fork 同样继承）

| 问题 | 位置 |
|---|---|
| WS 认证在 `accept()` 之后 | `stream.py:513` 先 accept，`:525` 才验 token |
| token 走 query string | `shell_ws.py` `?token=`，会进 nginx access log |
| JWT middleware 不覆盖 WebSocket | `api/middleware/jwt_auth.py:37` 只挂 `@app.middleware("http")` |
| `shell_ws.py` **零单测** | `tests/unit/mobile/` 无对应文件 |
| `_handle_input` 无单测 | `stream.py:364-498` tap/swipe 阈值与按键映射未覆盖 |
| H.264 是死路径 | 前端硬编码 `codec: "jpeg"`（`index.tsx:567,610`），注释说 emulator screenrecord 会 stall |
| `mobile_launch_app` shell 注入面 | `tools.py:166` 只校验 `"/" in pkg or " " in pkg`，`;` `$` 反引号可通过 |
| `mobile_ui_dump` 输出 48KB 截断 | `tools.py:30,194-195` |
| Redroid 需 `/dev/binder` | `install.sh:110-114`；`emulator` backend 无对应安装脚本（半成品） |

---

## 5. 上游 Octop 移动端全景

### 5.1 上游的移动端矩阵

| 形态 | 状态 | 技术栈 |
|---|---|---|
| **iOS PWA** | ✅ 主力，`add-to-home-screen` 可用 | vite-plugin-pwa + 21 文件 safe-area 适配 + `PwaDebug` 调试页 |
| **OctopBot（官方）** | ✅ 内测中，v1.0.0-alpha.2 | **React Native 0.88 + Expo 58 + expo-router**，iOS 26+ 液态玻璃 / Android Material |
| **OctopLink（社区）** | ✅ | 鸿蒙原生 ArkTS，流式对话 + 工作区 + 记忆 |
| **OctopPet** | ✅ 桌面宠物 | — |
| **Electron 桌面端** | ✅ 已发布 | Electron + electron-builder（**本 fork 换成了 Wails v3**） |
| **插件市场** | ✅ octop.cloud | `infra/market/`（8 文件），专家/插件发现与安装 |

### 5.2 OctopBot 的设计（最值得借鉴的部分）

**契约先行**：只使用服务端公开文档化的 HTTP + WebSocket API，版本锁定在 `docs/api-contract.md`（pin 到 Octop 1.0.3b4），**不抓页面、不碰私有端点**。

**可移植内核**：全部业务逻辑（API 客户端、聊天 Socket、状态）是纯 TypeScript，零 `react-native` 导入 —— 意味着这套客户端逻辑可以直接被 Web/PWA/桌面端复用。

**纯自托管**：无云端后端、无遥测、不内置凭据；服务器地址与会话只存 `expo-secure-store`。

**已交付功能**：流式对话（Markdown 实时渲染、工具调用摘要、生成中途可停止）、专家名册、会话历史抽屉、cron 自动化、亮/暗主题、中英双语、`safe-area` 全面适配。

**关键 API 契约要点**（`docs/api-contract.md`）：
- 错误信封固定 `{error: {code, message, details}}`
- JWT **无 refresh endpoint**：剩余寿命 < 2/3 TTL 时，任意响应头带 `X-Octop-Access-Token`，客户端替换本地 token
- 改密或 MFA 绑定会使旧 token 失效
- `GET /api/openapi.json` 是可再生的事实来源（需 `enable_api_docs: true`）

### 5.3 上游相对本 fork 的独有模块

| 模块 | 文件数 | 说明 |
|---|---|---|
| `infra/market/` | 8 | 专家/插件市场 |
| `infra/control/` | 28 | mobile + desktop + browser 统一控制端 |
| `infra/cloud/` | 2 | 云边端一体（内测中） |
| `infra/crypto/` | 3 | 加密 |
| `infra/git/` | 5 | 工作区 Git |
| `infra/migration/` | 7 | 迁移 |

---

## 6. 本 fork 相对上游的独有资产

| 资产 | 规模 | 说明 |
|---|---|---|
| **`infra/apps/`（MiniApp）** | 67 文件 | 上游完全没有。含 AI 任务运行时、沙箱、能力投影、schema v52 |
| `dashboard/src/pages/Apps/` | 60+ 文件 | 工作台桌面、看板、详情页、系统应用 |
| `dashboard/src/pages/Teams/` | — | 团队协作 |
| `desktop/` | Wails v3 | 比上游 Electron 更轻（**注意：上游有 `desktop/portable/AGENT_ELECTRON_INTEGRATION.md` 契约，本 fork 的 portable 契约可能已偏离**） |
| `src/octop/infra/agents/experts/library/light-apps/` | — | 轻应用专家库 |

**风险**：fork 与上游已分叉 80+ commit、883 文件、+20 万行。**回迁上游改动需要按需 cherry-pick，不能整体 rebase**。

---

## 7. 事实速查表

| 断言 | 证据 |
|---|---|
| 上游 = `TencentCloud/Octop` | `yueshi/Octop` 与 `yueshi/OctopOS` 是同一仓库（分支 SHA 完全相同）；`TencentCloud/Octop` README 提到 `TencentCloud/Octop` org |
| 上游 main 无 MiniApp | `git ls-tree origin/main src/octop/infra/` 无 `apps/` |
| 本 fork mobile 后端是上游旧版 | 8/9 文件 shasum 一致；上游已搬至 `infra/control/mobile/` |
| 上游无原生客户端代码在本仓库 | OctopBot 是**独立仓库** `jubaoliang/OctopBot` |
| 本 fork 无移动端响应式布局 | `DesktopGrid.tsx` 中 `useIsMobile` 计数 = 0 |
| 上游 safe-area 覆盖 21 文件，本 fork 2 处 | `git grep -c "safe-area-inset" origin/main -- dashboard/src` |
| MiniApp AI-native 治理半边未落地 | `usage_budgets` / `usage_reservations` / `cost_micros` / `profile_version` / `ai.expert_task` / `light_app_publication_versions` 全仓库 grep 零命中 |
