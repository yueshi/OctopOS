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
- 思考 / 工具调用 / 回复按到达顺序组成时间线；过程折叠为一行状态胶囊（进行中默认展开），
  最终回复全宽展示；流式期间最后一段思考自动展开，回合结束自动折叠
- **S1 MiniApp 栏**：紧凑列表 + 搜索 + 归属筛选（全部 / 我的 / 共享 / 托管）
  + 最近使用 + SVG 预览图 / 色块兜底 + 应用信息页（横向 hero、能力中文展示）
- **S2 WebView 宿主**：wrapper 双层沙箱 + `me`/`schema`/`rows`/`append`/`asset`；
  页面自带头部模式（悬浮返回 + `•••` 菜单 / `×` 关闭，页面 body 预留 44px）
- **S3 其余桥接**：`update`/`remove`/`upload` + `service`/`serviceImage`
  （reading-tracker 豆瓣搜索/封面；需要应用开启 `external.fetch`）
- **S4 AI 任务**：`runTask`/`getTask`/`cancelTask`；内容审核台模板的
  `pre_review` 已在红米真机跑通（runTask → getTask → 页面回填）
- **S6 AI 生成**：`generate` 一次性 LLM 文本（需应用开启 `ai.generate`，
  owner 在 Web 端应用详情页勾选）
- **MiniApp 宿主桥接**：App 端补齐 `tables` / `aggregate` / `updateMany`，与 Web
  宿主方法集对齐；`schema` 通过 `/api/apps/{id}/tables` 读取最新列定义，多表页签、
  汇总与批量改行不再报 `unsupported method`
- **S7 会话内打开**：消息里的 `app_card` 渲染为可点击卡片；内联卡片 /
  头部「小程序 N」/ 下拉面板统一走**会话内全屏上滑浮层**，聊天页不卸载；
  HTML 快照 5 分钟内存缓存（详情每次打开重新校验），二次打开秒开，
  首次加载显示图标 + 名称；权限/能力撤销或应用删除时立即清缓存
- **S8 审批/选项**：HITL 停靠卡（输入框上方）——工具审批支持
  拒绝/允许一次/本会话允许此工具/全部允许；`ask_user_question`
  支持单选/多选/其他自由输入与跳过；resume 走 SSE 流式续跑；
  历史 `hitl_pending` 与已决议记录都会恢复显示
- **S9 附件**：输入框「+」支持相册/拍照/文件；上传 chip 显示进度、
  失败可重试、可移除；用户消息在文字气泡下方显示图片与文件卡（右对齐，
  单图大图 / 双图并排 / 多图网格，文件只显示扩展名）；Agent 实时推送的
  `attachment` 帧显示在回复下方（图片内置查看器；文件带鉴权下载后走系统
  预览/分享）。历史刷新时，用户入站附件与**工具输出里的媒体块/图片路径**
  会重建为附件。依赖 `expo-image-picker` / `expo-document-picker` / `expo-sharing`，
  装 APK 需重新构建；Expo Go 可直接用
- **S10 会话文件（artifacts）**：头部「文件夹 N」入口列出本会话生成/修改的文件
  （`GET /api/agents/{id}/artifacts?thread_id=…`），点行下载后系统预览/分享；
  每回合结束自动刷新
- **S11 文件卡与内嵌媒体**：助手消息内的 `edited_files` 渲染为「修改的文件 · N」
  一行摘要（+A −D、撤销、默认折叠），展开后逐文件查看 diff（点击带鉴权打开）；
  附件中的视频用 `expo-video` 内嵌播放，音频用 `expo-audio` 播放/暂停 + 进度条；
  媒体请求都带登录头
- **S12 语音输入**：输入框麦克风 → 录音（`expo-audio`）→ `/api/voice/stt` →
  识别文本插入草稿；录音条显示时长，可停止识别或取消；未配置 STT 时提示
- **S13 文件 diff / 撤销**：文件卡显示 `+A −D`，点文件查看 unified diff，
  支持「撤销本回合」（checkpoints `rewind/preview → apply`，安全校验后恢复）
- **S14 设备工具（手机执行）**：日历读取/新建/删除、联系人搜索、拨号、
  短信/邮件草稿；每轮 `user_turn` 声明本机支持的工具名，服务端只在声明的
  线程暴露这些工具；只读工具自动执行并回传结果，写操作在审批卡点「运行/取消」
- **S5 品牌**：复用项目原 LOGO（智总管横向标识 / PWA 图标）+ 原宠物动画
  `mascot-peek.webp`（开屏循环）；开屏最短 1s + 260ms 淡出，只保留宠物、
  LOGO、标语和三点加载；登录页原 LOGO。Android 启动图标 = 青绿渐变背景图 +
  白色 logo 前景（自适应图标），传统/iOS 图标全出血、无透明边；避免近白背景产生白边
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
- **会话历史**：对话页按专家分组，每个专家一张卡片列出历史会话（仅 App 渠道）；
  专家资料页的「对话历史」进入该专家列表（继续旧会话 / 新对话），同一专家的记录
  收进一张连续卡片；两个页面从会话返回时都静默刷新，不再清空列表；
  打开后回放最近 50 条并继续
- **会话管理**：对话列表 / 专家历史长按会话 → 修改标题 / 删除
  （进行中的会话删除会被服务端拒绝，错误直接显示在弹层里）
- 4 栏：对话 / 专家 / MiniApp / 我的

未做：直接拨号/短信发送/短信读取/日历更新（平台权限与 Play 政策限制；对应工具不下发）、
上传百分比/取消。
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

80 项（安全 17 + 终端 7 + 小程序 19 + HITL 13 + 附件 13 + 设备 2 + 时间线 3 + 桥接 6），覆盖：页面 → RN 消息校验、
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
