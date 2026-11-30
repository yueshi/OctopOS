# 智总管 mobile

OctopOS 安卓客户端。设计见 `design/mobile-app-design.md`，spike 结论见
`design/mobile-app-spike-report.md`。

## 当前进度（S0 / S1）

> 2026-11-29 红米真机验证：邀请码注册 → 1 位专家 → 新建会话 → 带工具调用的
> 流式回合完成（`turn.started` → `tool_call_chunk`/`tool_result` → `done`）。

已打通：

- 登录 / 邀请码注册（`POST /api/auth/login`、`POST /api/auth/invite/redeem`）
- token 持久化（`expo-secure-store`）+ `X-Octop-Access-Token` 滑动续期
- 专家名册（`GET /api/agents?scope=mine`）
- 新建会话 + 流式聊天（`WS /api/agents/{id}/chat/ws`，Stop 可中断）
- 思考 / 工具调用 / 回复按到达顺序组成时间线；思考与工具块可折叠，进行中的回合默认展开
- **S1 MiniApp 栏**：宫格 + 搜索 + 归属分栏（我建的 / 共享给我的 /
  我 Agent 上的）+ 最近使用 + SVG 预览图 / 色块兜底 + 详情页
- **S2 WebView 宿主**：wrapper 双层沙箱 + `me`/`schema`/`rows`/`append`/`asset`；
  页面自带头部模式（悬浮返回 + `•••` 菜单 / `×` 关闭，页面 body 预留 44px）
- **S3 其余桥接**：`update`/`remove`/`upload` + `service`/`serviceImage`
  （reading-tracker 豆瓣搜索/封面；需要应用开启 `external.fetch`）
- **S4 AI 任务**：`runTask`/`getTask`/`cancelTask`；内容审核台模板的
  `pre_review` 已在红米真机跑通（runTask → getTask → 页面回填）
- **S6 AI 生成**：`generate` 一次性 LLM 文本（需应用开启 `ai.generate`，
  owner 在 Web 端应用详情页勾选）
- **S7 会话内打开**：消息里的 `app_card` 渲染为可点击卡片；内联卡片 /
  头部「小程序 N」/ 下拉面板统一走**会话内全屏上滑浮层**，聊天页不卸载；
  HTML 快照 5 分钟内存缓存（详情每次打开重新校验），二次打开秒开，
  首次加载显示图标 + 名称；权限/能力撤销或应用删除时立即清缓存
- **S5 品牌**：复用项目原 LOGO（智总管横向标识 / PWA 图标）+ 原宠物动画
  `octop-mascot-peek/type.webp`；首屏 1s 动画 + 淡出；登录页原 LOGO
- **视觉系统**：全 App 统一浅中性底 + 纯白卡片 + 青绿强调（`src/theme.ts`），
  登录 / 四个 Tab / 列表 / 聊天 / MiniApp / WebView 全部 token 化；卡片无投影、线性图标
- **用户头像**：「我的」页显示上传照片 → 预设头像（10 张人物图 + 9 个图标预设）→ 姓名首字
- **管理员终端（仅 admin，且仅自己创建的专家）**：「我的」→「终端」→ 选择专家 →
  内置 xterm 的 WebView 直连 `WS /api/agents/{id}/terminal/ws`；断线指数退避重连，
  切后台 5 分钟内可恢复会话（服务端 `session_id` 重连 + 历史回放）。后端
  context/WS 同时校验 `is_admin` 与 `user_owns_agent`，共享/他人专家不可开。
- **会话小程序**：聊天页在列表顶部下拉时滑出「会话中的小程序」面板（微信式），
  点图标直接进 WebView；上滑或点收起隐藏（`/api/apps/in-thread`）
- **Markdown**：聊天回复使用 `react-native-markdown-display`，流式未闭合标记自动补齐
- **专家资料页**：专家 Tab 点专家 → 微信联系人资料页式布局（96 方形头像、简介 /
  Agent ID / 归属、专家资料展开、对话历史入口、发消息）；「发消息」续接最近会话
- **会话历史**：对话页按专家分组列出历史会话（仅 App 渠道）；专家资料页的
  「对话历史」进入该专家列表（继续旧会话 / 新对话）；打开后回放最近 50 条并继续
- **会话管理**：对话列表 / 专家历史长按会话 → 修改标题 / 删除
  （进行中的会话删除会被服务端拒绝，错误直接显示在弹层里）
- 4 栏：对话 / 专家 / MiniApp / 我的

未做：附件/语音、逐消息内联 app_card。
APK 分发的 EAS 配置已就绪（`eas.json`），需 Expo 账号登录后构建，步骤见
`docs/mobile-apk-distribution.html`。
`upload` 需要应用具备 `asset.write`（默认新应用没有）。

## 跑起来

```bash
cd mobile
npm install
npm run build:terminal   # 重新生成内置终端页（修改 terminal/ 后需要）
npx expo start
```

Android 手机装 Expo Go（SDK 58），同一 Wi-Fi，打开
`exp://<电脑局域网 IP>:8081`。登录页填服务器地址、用户名/密码；或切到
「我有邀请码」注册。

> 服务器地址在 S0 可编辑；正式版按设计固定为统一入口（B3）。

## 安全回归

```bash
cd mobile
npm test
```

34 项（安全 17 + 小程序 10 + 终端 7），覆盖：页面 → RN 消息校验、
只读用户写操作拒绝、能力白名单、wrapper 沙箱不变量、`app_card` 解析与打开缓存。
纯 Node，无真机。
桌面沙箱 harness（需本机 Chrome）的命令与最近结果见
`docs/mobile-apk-distribution.html`。

> 真机 spike 已确认 `window.ReactNativeWebView` 会泄漏进 sandbox iframe，所以
> RN 侧 `src/miniapp/protocol.ts` 的校验是安全边界——不能只依赖 wrapper。

## WebView 沙箱 spike

「我的 → WebView 沙箱 Spike」仍保留，用于回归：

- app 在 wrapper 的 `sandbox="allow-scripts"` iframe 内；
- `localStorage` / `document.cookie` 不可用；
- `document.createElement("iframe")` 被 `WEBRTC_FREEZE` 拒绝；
- 页面 ↔ wrapper ↔ RN 消息往返；
- 导航逃逸被 `frame-src 'none'` 拦住（`data:` 探针不会出现 `EVIL PAGE LOADED`）。

## 桌面 Chromium harness

不需要真机，用 dashboard 已装的 esbuild / ws：

```bash
# 1. 生成 harness.html
dashboard/node_modules/.bin/esbuild mobile/spike/make-harness.ts \
  --bundle --platform=node --format=esm \
  --outfile=tmp/spike/make-harness.mjs
node tmp/spike/make-harness.mjs

# 2. 用本机 Chrome 跑，输出 host 侧日志
node mobile/spike/cdp-driver.mjs
```

为什么用 CDP 而不是 `chrome --dump-dom --virtual-time-budget`：虚拟时间下
sandboxed srcdoc 的 postMessage 时序不稳定，会出现“请求到了、回复没到”的假象；
CDP 实时会话可稳定复现。

## 目录

- `src/app/`：expo-router 路由（`login`、`(tabs)`、`chat/[agentId]`、`spike`）
- `src/theme.ts`：品牌视觉 token（浅中性底 / 白卡片 / 墨色 / 青绿 / 圆角）
- `src/core/`：从 OctopBot `0a709f7` 搬的纯 TS 内核（不含 `__tests__`）
- `src/components/`：品牌 LOGO / 首屏动画 / LaunchGate
- `assets/`：原品牌 LOGO（横向 dark/white）、宠物 WebP 动画、icon / adaptive-icon；
  `assets/avatars/` 为用户预设头像（从 dashboard `src/assets/avatars` 同步）
- `metro.config.js`：把 markdown-it 的 `punycode` 指向 npm polyfill（Expo 拦截 Node core）
- `src/features/auth.tsx`：会话 / HttpClient / 登录 / 邀请码
- `src/miniapp/protocol.ts`：页面 → RN 消息校验（安全边界，不走 React）
- `src/miniapp/vendor/`：dashboard 沙箱运行时（含 `wrapperRn.ts`）
- `src/terminal/`：管理员终端（xterm WebView、WS 协议、生成的 `html.ts`）
- `terminal/`：终端页构建源（`entry.ts` + `build.mjs`，esbuild 打成单文件 HTML）
- `src/spike/`：WebView spike 测试页
- `spike/`：桌面 harness 生成器 + CDP driver
- `test/`：安全回归（`npm test`，用 dashboard 的 esbuild 打包后跑 Node）
