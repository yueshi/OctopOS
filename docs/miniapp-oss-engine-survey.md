# 开源「类微信小程序」跨端平台与容器引擎调研

> 快照：2026-12-05，分支 `feature/interior-design-miniapp`。
>
> 范围：开源/商业可选的「类微信小程序」开发框架、运行时容器、组件框架与相邻跨端引擎；重点回答「Octop MiniApp 是否需要/适合引入现成容器」。
>
> 关系：本文是**外部方案调研**，不改变 [MiniApp 引擎升级方案与落地计划](./miniapp-engine-upgrade-plan.md) 的 Three.js/WebGL2 选型；产品边界以 [MiniApp 产品定位与路线图](./miniapp-product-plan.md) 为准，当前实现以 [MiniApp 功能与架构现状](./miniapp-overview.md) 为准，平台蓝图见 [MiniApp 平台蓝图](./miniapp-blueprint.md)。
>
> 方法：GitHub API（Star/最近提交）+ 官方文档/README。Star 不是质量指标；商业项目以官方授权为准。第 6 节评分是主观横向比较，不作为采购依据。

---

## 0. 结论摘要

- **真正开源、能加载现成小程序包（WXML/WXSS/JS）的容器很少。** 首选 **Dimina（滴滴，Apache-2.0）**：支持 Android / iOS / Harmony / Web / 桌面，自带 DMCC 编译器、逻辑/视图分离、双线程消息通道；官方称 60+ API、25+ 常用组件。它明确尚未覆盖全部微信 API，社区约 1k stars，但仍是目前完整度最高的全开源候选。
- **另两个全开源候选都很早期。** **weapp-container**（Rust + QuickJS/V8 + Skia，33 stars，`0.1.0-preview`）工程思路新但无稳定版；**Nebula**（React Native 原生渲染 SuperApp，237 stars，v0.1.0）是 RN 宿主的微前端式小程序框架，不是 WXML 兼容容器。两者适合观察/PoC，不建议直接生产。
- **成熟生态集中在「开发框架/编译器」，不是容器。** Taro（MIT，37.8k）、uni-app（Apache-2.0，41.7k）、Mpx（Apache-2.0，4.0k）、vue-mini（MIT，2.1k）负责把 React/Vue 源码编译到各小程序平台，不提供加载第三方小程序包的沙箱、生命周期和 API 桥。
- **微信官方开源的是「零件」。** Glass-easel（MIT，组件框架，多后端）可以当「浏览器里跑 WXML 组件」的积木，但不含内置组件、不是完整容器；kbone（BSD-3，Web↔小程序同构）维护放缓、性能受限，只适合存量 Web 迁移。
- **大厂商业容器不开源或只部分开源。** FinClip、mPaaS、Donut 闭源；uniSDK 部分开源、运行时核心闭源。严格 OSS 场景应排除。
- **跨端/动态化引擎是相邻品类。** Lynx（Apache-2.0，15.3k，字节）、Hippy（Apache-2.0，腾讯）、Kuikly（腾讯自定义许可）、Hummer（Apache-2.0，滴滴）、Weex（Apache-2.0，活跃度低）解决原生渲染/动态化，不直接吃 WXML 包；Lynx 的抖音小程序渲染引擎变体是例外。
- **对 Octop 的判断：不要为了「类小程序」替换现有 HTML 运行时。** 当前 MiniApp 是「单 HTML + opaque-origin iframe + 宿主桥」（[`miniapp-overview.md:464`](./miniapp-overview.md)），这套契约带来写入时校验、单文件可审计、无网络沙箱等安全收益；WXML 容器需要新的包模型、宿主侧包管理和 CSP 放宽（Worker），应作为**独立产品线**评估。若做，优先 PoC Dimina；若只是升级 2D/3D，继续现有宿主注入方案（[`miniapp-engine-upgrade-plan.md:235`](./miniapp-engine-upgrade-plan.md)）。

---

## 1. 概念边界

| 类别 | 解决什么问题 | 代表项目 | 能否直接跑第三方小程序包 |
|---|---|---|---|
| **开发框架/编译器** | 用 React/Vue/小程序 DSL 写多端应用 | Taro、uni-app、Mpx、vue-mini | 否，只产出代码 |
| **运行时/容器** | 加载包、双线程、生命周期、API 桥、沙箱 | Dimina、weapp-container、Nebula、HAPJS、FinClip | 是 |
| **组件/渲染框架** | 组件树、模板/样式编译、渲染后端 | Glass-easel、kbone | 部分，是积木不是完整容器 |
| **跨端 UI/动态化引擎** | 原生渲染、动态下发、跨端 UI | Lynx、Hippy、Kuikly、Hummer、Weex、WebF | 否，DSL/运行时不同 |

选型时先问一句：你要的是**「让开发者用 React/Vue 写小程序」**，还是**「让宿主加载别人已经写好的小程序包」**？前者选 Taro/uni-app；后者才需要容器。两者经常被文章混为一谈。

---

## 2. 运行时 / 容器

### 2.1 全景

| 项目 | 归属 | 许可 | Star | 最近提交 | 平台/形态 | 备注 |
|---|---|---|---|---|---|---|
| **Dimina** | 滴滴 | Apache-2.0 | 981 | 2026-12-04 | Android、iOS、Harmony、Web、桌面 | WXML/WXSS/JS；DMCC；双线程；官方称 60+ API / 25+ 组件；全开源首选 PoC |
| **weapp-container** | 社区 | Apache-2.0 | 33 | 2026-12-04 | Web、Android、iOS、RN、Flutter、Desktop | Rust + QuickJS/V8 + Skia；`0.1.0-preview.7.1`，无稳定版 |
| **Nebula** | Hector-Zhuang | 宣称 Apache-2.0 | 237 | 2026-12-02 | iOS、Android（RN 宿主） | RN 原生渲染；v0.1.0；非 WXML 兼容 |
| **HAPJS** | 快应用联盟 / OpenAtom | Apache-2.0 | 220 | 2026-10-29 | Quick App 标准 | `.ux` / `.rpk`；非微信兼容 |
| **FinClip** | 凡泰极客 | 闭源 | — | — | iOS、Android、桌面、Harmony、IoT | 兼容微信语法；SDK 增量约 2–3MB；商业授权，社区版/SaaS 免费 |
| **mPaaS** | 阿里 | 闭源 | — | — | iOS、Android | 支付宝小程序标准；SDK 较重；私有化付费 |
| **Donut** | 微信 | 闭源 | — | — | Android、iOS | WXML/WXSS 多端；Beta；部分 wx API/插件不可用 |
| **uniSDK** | DCloud | 部分开源 | — | — | iOS、Android | uni-app 小程序进原生 App；运行时核心闭源，完整源码需商务联系 |
| **hera** | 微店 | 未识别 | 1,500 | 2022-12 | 小程序→H5/原生 | 老项目，已停更 |
| **tiny** | YufJi | MIT | 30 | 2026-12-04 | 小程序引擎 | 实验性，生态极小 |

> 「最近提交」取 GitHub API `pushed_at`，只代表仓库有活动，不代表有稳定 release。商业方案没有公开 Star，用 `—` 表示。

### 2.2 Dimina（滴滴星河小程序）

**定位**：把 WXML/WXSS/JS/TS 源码编译成统一资源包，再交给 Android、iOS、Harmony、Web 和桌面容器加载；已有小程序可以整体嵌入 App，也可以由 Electron/Tauri/Qt/.NET 桌面客户端打开独立窗口。

**架构**：

```
WXML/WXSS/JS/TS
      │ DMCC（Dimina Mini-program Compiler）
      ▼
logic / view / style / config 资源包
      │
      ├─ 逻辑层：QuickJS / JavaScriptCore / Web Worker
      ├─ 视图层：Android WebView / WKWebView / Harmony WebView / Browser
      └─ 容器层：路由、生命周期、消息转发、页面预热、权限
```

| 平台 | 逻辑引擎 | 视图容器 |
|---|---|---|
| Android | QuickJS | Android WebView |
| iOS | JavaScriptCore | WKWebView |
| Harmony | QuickJS | Harmony WebView |
| Web | Web Worker | Browser |
| 桌面（macOS/Windows/Linux） | Web Worker | 系统 WebView（WKWebView / WebView2 / WebKitGTK） |

**能力**：页面预热、路由、生命周期、组件、跨线程消息、离线资源包、原生能力 Bridge；官方称 60+ API、25+ 常用组件，架构参考 W3C 小程序标准化白皮书。

**适用**：把存量小程序嵌入 App/桌面/Web；研究双线程容器实现；做「小程序包」产品线的基座。

**风险**：

- 官方明确尚未覆盖全部微信 API/组件/特性，正式接入前要逐项核对 `docs/API-Reference.md`。
- 社区规模约 1k stars，长期维护和 bus factor 需要评估。
- Web 容器依赖 Web Worker，与 Octop 当前 CSP 冲突（详见 §7.4）。
- 包更新、签名、回滚、权限模型需要宿主侧自建。

**结论**：**全开源容器首选 PoC**，但不要把它当成「微信小程序 100% 兼容」的即插即用方案。

### 2.3 weapp-container

**定位**：社区独立开发的便携小程序运行时，用 Rust + QuickJS/V8 + Skia 加载小程序格式的页面、组件、脚本和样式，也支持独立 Canvas/定时器/事件桥接运行未加密小游戏包。

**组成**：manifest 打包器、Rust 运行时、QuickJS/V8 执行引擎、模拟器、Node 测试绑定；提供 Web Player 以及 Android、iOS、React Native、Flutter、Desktop 的 reference consumer。

**状态**：Apache-2.0，33 stars，最近提交 2026-12-04；公开 SDK 仍是 `0.1.0-preview.7.1`，DevTools 和核心运行库没有稳定版；没有官方账号/权限/网络体系，需要接入方自己实现。

**适用**：研究 Rust/Skia 路线的小程序运行时；做嵌入式播放器/测试工具的技术验证。

**结论**：**值得观察，不建议生产**。它的工程完成度看起来不低，但生态和发布节奏还没到可依赖的程度。

### 2.4 Nebula

**定位**：基于 React Native 的 SuperApp 框架。宿主是 RN 原生应用，小程序是纯 JS 包，通过 RN 渲染成原生视图；提供 Host SDK（`@nebula-rn/host`、`@nebula-rn/sdk`、`@nebula-rn/host-apis`、`@nebula-rn/components`）、CLI、Dev Runner 和自托管云平台。

**状态**：仓库 `Hector-Zhuang/nebula`，237 stars，最近提交 2026-12-02；v0.1.0，宣称 Apache-2.0（GitHub 许可证识别为 NOASSERTION）。

**适用**：已有 React Native 宿主、想按微前端方式拆业务模块的团队。

**结论**：**早期项目，非 WXML 兼容**；如果 Octop 要走原生 RN 壳，可作为参考，不建议作为首选的微信小程序容器。

### 2.5 HAPJS / 快应用

**快应用**是华为、小米、OPPO、vivo 等手机厂商联盟推动的「免安装、点开即用」标准，使用 `.ux` 页面、`manifest.json`、`hap` CLI 和 `.rpk` 包，与微信 WXML 不兼容。

**HAPJS**（`hapjs-platform/hapjs`）是该标准的开源框架实现，Apache-2.0，220 stars，最近提交 2026-10-29，OpenAtom 开放原子基金会孵化项目，主要贡献者来自小米、OPPO 等。

**适用**：关注 W3C MiniApp/快应用标准实现；面向国内手机厂商生态的分发。

**结论**：**标准参考，不是微信小程序兼容容器**；对 Octop 的直接价值有限。

### 2.6 商业容器

| 方案 | 许可/商业模式 | 兼容性 | 平台 | 说明 |
|---|---|---|---|---|
| **FinClip** | 闭源；社区版/SaaS 免费，私有化付费 | 兼容微信小程序语法，支持 Taro/kbone/uni-app 产物 | iOS、Android、桌面、Harmony、IoT | SDK 增量约 2–3MB；强调安全沙箱、逻辑/视图分离、私有化数据主权 |
| **mPaaS** | 闭源；社区版/SaaS 免费，私有化付费 | 支付宝小程序标准；微信小程序需改写 | iOS、Android 为主 | 阿里系，大而全；SDK 较重；默认绑定阿里云 |
| **Donut** | 闭源；微信官方多端框架，部分能力收费 | 微信 WXML/WXSS 原生语法 | Android、iOS（后续部分版本支持鸿蒙） | 基于 Flutter + 小程序容器；Beta 阶段；部分 wx API/插件在 App 端不可用 |
| **uniSDK** | 部分开源；免费下载，运行时核心闭源 | uni-app 编译出的小程序 | iOS、Android | 完整源码需商务联系；有打包渠道和使用限制 |

**结论**：需要商业支持、私有化、车机/IoT 或大规模生产保障时再考虑；严格 OSS 场景应排除。

### 2.7 已停更 / 实验项目

| 项目 | 状态 | 说明 |
|---|---|---|
| **hera** | 2022-12 后停更 | 微店开源，小程序→H5、小程序→iOS/Android 原生应用、渲染引擎；老项目参考 |
| **tiny** | 30 stars，MIT，2026-12 仍有提交 | 个人的小程序引擎实现；适合读代码，不适合生产 |
| **YufJi/tiny 之外的微型引擎** | 多为实验 | 常见于「小程序引擎/双线程/多 WebView」仓库，成熟度和 API 覆盖普遍不足 |

---

## 3. 组件 / 同构框架

### 3.1 Glass-easel（微信官方组件框架）

**是什么**：微信新一代小程序组件框架，TypeScript 重写 exparser，与旧接口约 99% 兼容，已内置于微信基础库 v3.x。核心设计是**多后端**：框架只管理组件和节点树，渲染交给可插拔 Backend。

| 后端 | 用途 |
|---|---|
| **DOM Backend** | 浏览器 DOM 渲染 |
| **MiniProgram Backend** | 通过 `glass-easel-miniprogram-adapter` 跑在真实小程序环境 |
| **Node / 自定义 Backend** | SSR、测试、空渲染环境 |

**子模块**：`glass-easel`、`glass-easel-miniprogram-adapter`、`glass-easel-miniprogram-webpack-plugin`、`glass-easel-template-compiler`（Rust + WASM）、`glass-easel-stylesheet-compiler`（Rust + WASM）。

**边界**：

- 它**不是完整容器**：不含 `view`/`text`/`image` 等内置组件，需要自己实现组件库和 API。
- 模板/样式编译器是 Rust + WASM；运行时编译需要 WASM 能力，或改为构建期预编译。
- 在真实小程序里不能使用自定义 Backend、自定义模板引擎、外部组件等高级能力。
- 生态较小（341 stars），公开案例不多。

**结论**：适合作为「浏览器里跑 WXML 组件树」的**积木/参考实现**，不是开箱即用的容器。若 Octop 要借鉴，建议只借鉴组件树/多后端设计，不直接把 WXML 作为 Agent 生成目标。

### 3.2 kbone（Web↔小程序同构）

**是什么**：腾讯开源的 Web 与小程序同构方案，在运行时模拟浏览器 DOM/BOM，让 Vue/React/Preact 等 Web 代码几乎无改动地跑在小程序里，保留 `v-html`、Vue Router、依赖 `document`/`window` 的第三方库等能力。

**状态**：BSD-3-Clause，4.9k stars，最近提交 2025-10-20，但维护节奏明显放缓；Vue 3 支持有粗糙边缘（Issue #485）。

**代价**：每个 DOM 节点映射为自定义组件实例，约 1000+ 节点页面会明显卡顿（Issue #462）；包体积容易触及 2MB 限制。

**结论**：**只适合存量 Web 项目快速迁移**，不建议新项目或高性能场景使用。

---

## 4. 开发框架 / 编译器

### 4.1 活跃方案

| 项目 | 语法 | 目标 | 许可 | Star | 状态 | 适合 |
|---|---|---|---|---|---|---|
| **Taro** | React / Vue | 微信/支付宝/百度/字节/QQ/京东小程序、H5、RN、鸿蒙 | MIT | 37.8k | 活跃 | 中大型项目、React 团队 |
| **uni-app** | Vue 2/3 | 10+ 小程序、H5、App、鸿蒙；uni-app x 编译 Kotlin/Swift/ArkTS | Apache-2.0 | 41.7k | 活跃 | 快速交付、Vue 团队 |
| **Mpx** | 类 Vue 增强语法 | 微信/支付宝/百度/字节/QQ、Web | Apache-2.0 | 4.0k | 活跃 | 小程序性能、分包、setData 优化 |
| **vue-mini** | Vue 3 | 微信小程序为主 | MIT | 2.1k | 活跃 | 轻量 Vue 3 |
| **kbone** | Web | Web↔小程序同构 | BSD-3 | 4.9k | 维护放缓 | 存量 Web 迁移 |

**要点**：

- **Taro**：React 生态和工程化能力强，4.x 适配 Webpack 5/Vite，支持多端和鸿蒙；安装包体积略大，跨端样式偶尔需要条件编译。
- **uni-app**：使用量最大、生态最全，插件市场成熟；HBuilderX 绑定较深，深度定制仍要处理平台差异。
- **Mpx**：滴滴内部大规模验证，运行时约 14KB，性能和 setData 优化突出；社区和第三方生态明显偏小。
- **vue-mini**：基于 Vue 3 的轻量小程序框架，适合小团队/小项目；生态较小。

### 4.2 历史 / 停更方案

| 项目 | 状态 | 说明 |
|---|---|---|
| **Remax** | 已归档（2024-03） | 用真正的 React 写小程序；停止维护，不建议新项目 |
| **mpvue** | 2022-03 后停更 | 基于 Vue.js 的小程序框架；历史项目 |
| **WePY** | 已归档 | 小程序组件化开发框架；历史项目 |
| **Chameleon** | 已归档（2023-01） | 一套代码运行多端；历史项目 |
| **Rax** | 2023-03 后低活跃 | 阿里渐进式跨端框架；历史/阿里系 |
| **Alita** | 2020-08 后停更 | React Native 代码转微信小程序；历史 |
| **MPFlutter** | 低活跃（2025-03） | Flutter 开发微信小程序/Web；小众 |

**工具链补充**：**weapp-vite**（MIT，534 stars，活跃）把 Vite 的现代开发体验带进传统小程序开发，值得关注；它同样不是容器。

---

## 5. 相邻的跨端 / 动态化引擎

| 项目 | 归属 | 许可 | Star | 状态 | 定位 | 备注 |
|---|---|---|---|---|---|---|
| **Lynx** | 字节 | Apache-2.0 | 15.3k | 活跃 | 跨端原生 UI | 2025-03 开源；双线程（PrimJS 主线程 + 后台 React runtime）；ReactLynx；Lynx for Web；抖音小程序 Lynx 渲染引擎（TTML/TTSS/JS，WebView 回退） |
| **Hippy** | 腾讯 | Apache-2.0 | 8.6k | 活跃 | 类 RN 动态化 | React/Vue；Native/Flutter/H5；QQ、腾讯视频 |
| **Kuikly** | 腾讯 | 自定义 | 3.7k | 活跃 | KMP 跨端 | Android/iOS/Harmony/Web/小程序 Beta；约 300KB；许可证禁止未经许可的动态加载改造 |
| **Hummer** | 滴滴 | Apache-2.0 | 1.4k | 低活跃 | JS + 原生渲染 | Yoga；轻量；社区小 |
| **Weex** | 阿里 | Apache-2.0 | 18.5k | 低频 | 动态化 | 生态萎缩；不建议新项目 |
| **Kraken** | 阿里 | Apache-2.0 | 4.9k | 2022 停更 | Flutter Web 渲染 | 冻结在 Flutter 2.8；继任 WebF |
| **WebF** | OpenWebF | GPL-3.0 | 约 2.5k | pub.dev 0.24.x | Flutter Web runtime | GitHub 主仓当前返回 404，接入前需确认仓库状态；GPL 对闭源分发不友好 |
| **MPFlutter** | 社区 | Apache-2.0 | 2.1k | 低活跃 | Flutter→小程序 | 小众 |

**要点**：

- **Lynx** 是当前最值得关注的活跃项目：Apache-2.0，字节内部大规模验证，双线程 + 首帧优化，ReactLynx 可用 Web 技术栈写原生 UI；抖音小程序提供基于 Lynx 的渲染引擎变体，保留 TTML/TTSS/JS 并支持 WebView 回退。它不是 WXML 容器，但适合原生/桌面/IM 的高性能动态 UI。
- **Hippy** 与 Lynx 同类，腾讯系，React/Vue 技术栈；社区和生态偏腾讯内部。
- **Kuikly** 基于 KMP + Compose-like DSL，包增量小、支持鸿蒙；但许可证是腾讯自定义条款，**禁止未经书面同意改造动态加载能力**，对「AI 平台随时生成/更新应用」是硬约束。
- **Hummer** 是滴滴的轻量 JS+原生渲染方案，刻意去掉 DSL/VDOM 层；社区小。
- **Weex** 维护频率低、生态萎缩，已基本淡出选型视野。
- **Kraken** 原项目 2022 年停更，冻结在 Flutter 2.8；社区继任者 WebF 仍在更新，但采用 GPL-3.0，且 GitHub 主仓当前不可访问，接入前要确认维护状态和许可证影响。

---

## 6. 能力矩阵与评分

> 评分是主观横向比较：1 = 弱/需大量自建，5 = 强/开箱即用。「Octop 适配」5 = 可直接嵌入现有 HTML 契约，1 = 需要新契约/新宿主/新包模型。

### 6.1 容器 / 运行时

| 方案 | 微信语法 | 多端 | 沙箱/双线程 | API/组件 | 成熟度 | 许可证 | Octop 适配 | 结论 |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| **Dimina** | 4 | 5 | 4 | 3 | 3 | 5 | 2 | 全开源首选 PoC；需新包模型 + CSP 调整 |
| **weapp-container** | 4 | 4 | 4 | 2 | 1 | 5 | 2 | 观察；无稳定版 |
| **Nebula** | 2 | 3 | 3 | 2 | 1 | 4 | 1 | RN 宿主实验；非 WXML |
| **Glass-easel** | 4 | 3 | 3 | 1 | 2 | 5 | 3 | 组件积木；需自建组件库 |
| **kbone** | 3 | 2 | 2 | 2 | 2 | 4 | 1 | 存量 Web 迁移；性能受限 |
| **HAPJS** | 1 | 3 | 3 | 2 | 2 | 5 | 1 | 快应用标准；非微信 |
| **FinClip** | 5 | 5 | 4 | 4 | 5 | 1 | 1 | 商业容器；私有化付费 |
| **mPaaS** | 2 | 3 | 4 | 3 | 5 | 1 | 1 | 阿里生态；SDK 较重 |
| **Donut** | 5 | 2 | 4 | 3 | 3 | 1 | 1 | 微信官方；闭源 Beta |
| **uniSDK** | 4 | 3 | 3 | 3 | 4 | 2 | 1 | uni-app 原生嵌入；核心闭源 |

### 6.2 作者侧框架

| 方案 | 微信语法 | 多端 | 工程化 | 生态 | 许可证 | Octop 适配 | 结论 |
|---|---:|---:|---:|---:|---:|---:|---|
| **Taro** | 5 | 5 | 5 | 5 | 5 | 3 | 中大型/React 团队；H5 产物需单文件适配 |
| **uni-app** | 5 | 5 | 4 | 5 | 5 | 3 | Vue 团队/快速交付；H5 产物需适配 |
| **Mpx** | 5 | 3 | 4 | 3 | 5 | 2 | 小程序性能/分包；Web 端较弱 |
| **vue-mini** | 5 | 2 | 3 | 2 | 5 | 2 | 轻量 Vue 3；生态小 |
| **kbone** | 3 | 2 | 3 | 3 | 4 | 1 | 存量 Web 迁移；不推荐新项目 |

### 6.3 相邻引擎

| 方案 | 原生渲染 | 动态化 | 多端 | 许可证 | 结论 |
|---|---:|---:|---:|---:|---|
| **Lynx** | 5 | 4 | 5 | 5 | 原生/桌面/IM 首选之一 |
| **Hippy** | 5 | 4 | 4 | 5 | 腾讯系；可作备选 |
| **Kuikly** | 5 | 3 | 5 | 2 | 许可证限制动态加载改造 |
| **Hummer** | 4 | 3 | 2 | 5 | 轻量；社区小 |
| **Weex** | 4 | 3 | 3 | 5 | 维护低频；不建议新项目 |
| **WebF** | 3 | 3 | 3 | 1 | GPL-3.0；仓库状态待确认 |

---

## 7. 对 Octop 的选型建议

### 7.1 当前契约与约束

Octop MiniApp 的界面是**一个自包含 HTML 文件**（`apps/<app_id>/app.html`），运行在 `sandbox="allow-scripts"` 的 opaque-origin iframe 中：

| 约束 | 现状 | 位置 |
|---|---|---|
| 单文件 HTML | CSS/JS/图片/字体全部内联，≤2MB | [`miniapp-overview.md:468`](./miniapp-overview.md) |
| 无凭证 | iframe 是 opaque origin，看不到 Dashboard JWT | [`miniapp-overview.md:479`](./miniapp-overview.md) |
| 无网络 | CSP `connect-src 'none'`，写入时扫描外链/`fetch`/`WebSocket` 等 | [`miniapp-overview.md:496`](./miniapp-overview.md) |
| 双层加固 | wrapper `frame-src 'none'` + srcdoc 内 CSP + WebRTC 冻结 + `load` 探针 | [`miniapp-overview.md:511`](./miniapp-overview.md) |
| 宿主桥 | `window.octopApp` → postMessage → 宿主代调；23 个顶层方法 + `service()` 子方法 | [`miniapp-overview.md:544`](./miniapp-overview.md) |
| 无 Worker/WASM | `worker-src` 未声明，回退 `script-src 'unsafe-inline'`；无 `wasm-unsafe-eval` | [`miniapp-overview.md:532`](./miniapp-overview.md)、[`miniapp-engine-upgrade-plan.md:42`](./miniapp-engine-upgrade-plan.md) |

这套契约的核心收益是：**写入时可扫描、单文件可审计、页面无凭证、无网络、导航不可逃逸**。WXML 容器需要新的包模型（多文件、manifest、编译产物）、宿主侧包管理和权限系统，并且通常会放宽 CSP（Worker/网络），是**产品契约级的变化**，不是一次引擎替换。

### 7.2 决策树

```
需要加载现成的微信小程序包？
├─ 是
│  ├─ 需要商业支持 / 私有化 / 车机 IoT？ → FinClip / mPaaS / Donut
│  └─ 否 → Dimina PoC；weapp-container 观察
└─ 否
   ├─ 要让开发者用 React/Vue 写多端？ → Taro / uni-app / Mpx
   ├─ 只是浏览器里跑 WXML 组件？ → Glass-easel + 自建组件库
   └─ 保持 Octop 单 HTML 契约？ → 宿主注入 runtime（当前路线）
```

### 7.3 保持 HTML 契约（推荐给当前路线）

- 继续使用单 HTML + opaque-origin iframe + 宿主桥；3D/2.5D 按 [`miniapp-engine-upgrade-plan.md:235`](./miniapp-engine-upgrade-plan.md) 的 Three.js/WebGL2 + 宿主注入方案推进。
- **不要**为了「类小程序」引入 WXML 运行时：会丢掉写入时校验、单文件可审计、2MB 预算和现有沙箱不变量。
- 若未来需要组件化/声明式 UI，可借鉴 Glass-easel 的「组件树 + 多后端」设计，但只作为内部实现参考，不直接把 WXML 暴露给 Agent。
- 若未来需要导入外部小程序包，把它作为**独立产品线**（见 §7.4），与 HTML MiniApp 并存。

### 7.4 兼容微信小程序包：Dimina PoC 清单

如果决定做「小程序包」产品线，建议按下面 7 项验证，再决定是否投入：

1. **编译真实小程序**：用 DMCC 编译一个含自定义组件、分包、网络 API 的小程序，不要只用官方 demo。
2. **在 Octop 沙箱里跑 Web 容器**：Dimina Web 容器依赖 Web Worker；当前 CSP `script-src 'unsafe-inline'` 没有可加载的 URL source，Worker 会被拦。需要评估：
   - 放宽为 `worker-src blob:`（扩大攻击面）；
   - 或把容器放到独立的同源/独立 origin 文档中运行（复杂度更高，但边界更清晰）。
3. **安全不变量**：WebRTC 冻结、SDK 自检、`load` 探针是否仍成立；页面能否逃逸、能否拿到宿主 JWT、能否发起网络。
4. **API 覆盖**：对照 Dimina `docs/API-Reference.md` 与 Octop 需要的 storage/network/file/device 能力，列出缺口并决定哪些由宿主 Bridge 补齐。
5. **包格式与更新**：离线包、版本、签名、回滚；与 Octop 现有 `app.html` 写入/上一版回滚模型对齐。
6. **性能**：首屏、setData、长列表、内存，与 HTML 基线对比；特别关注 Web Worker 与主线程消息开销。
7. **许可与维护**：Apache-2.0 合规；锁定 tag；评估 bus factor、issue 响应和长期维护计划。

### 7.5 作者侧 Taro/uni-app 的适配成本

Taro/uni-app 的 H5 产物通常不是「单 HTML」：会带 chunk、字体、图片外链，且可能超过 2MB。要落进 Octop 的 HTML 契约，需要自建构建适配：

- 全量内联 JS/CSS，资源转 `data:`/blob；
- 把 `octopApp` 注入成运行时适配层，替换 `fetch`/`wx.request` 等网络调用；
- 处理路由、生命周期、组件库与 Dashboard 宿主样式的差异；
- 在 2MB 预算内做 tree-shaking、按需组件和图片压缩。

**这不是「引入框架就能用」**，而是一个独立的构建产品。若只是让 Agent 生成应用，HTML 仍然是最低摩擦、最可验证的格式。

### 7.6 原生 / 桌面 / IM

- **Apache-2.0、活跃、原生渲染**：优先评估 **Lynx**；它的双线程/首帧渲染和 ReactLynx 适合高性能动态 UI，但生态和团队经验仍在建立。
- **现成小程序包 + 多端**：**Dimina**。
- **商业支持/私有化/车机 IoT**：**FinClip**。
- **Kuikly**：许可证禁止未经腾讯书面同意改造动态加载能力，和「AI 平台随时生成/更新应用」直接冲突，选型前先过法务。

---

## 8. 许可证与风险

| 风险 | 项目 | 说明 | 建议 |
|---|---|---|---|
| **GPL-3.0** | WebF | 闭源分发/集成需法务评估；GitHub 主仓当前不可访问 | 接入前确认仓库状态和许可证影响 |
| **自定义许可** | Kuikly | MIT-like + 禁止未经许可的动态加载改造 | 动态化场景先过法务 |
| **部分闭源** | uniSDK | 运行时核心闭源，完整源码需商务联系；打包渠道受限 | 需要商业授权/长期支持时再考虑 |
| **闭源商业** | FinClip、mPaaS、Donut | 需采购/私有化；社区版有功能或期限限制 | 按商业支持需求评估 |
| **API 覆盖不足** | Dimina | 官方明确未覆盖全部微信 API/组件 | 逐项核对，列出宿主 Bridge 补齐清单 |
| **成熟度** | weapp-container、Nebula、tiny | 预览版/早期项目，无稳定发布节奏 | 只做技术验证，不进生产 |
| **维护放缓** | kbone、Weex、Kraken、mpvue、WePY、Remax、Chameleon | 归档/停更/低活跃 | 新项目不建议 |
| **性能限制** | kbone | 1000+ DOM 节点明显卡顿 | 只用于存量 Web 迁移 |
| **生态小** | Glass-easel、Mpx、HAPJS、Hummer | 社区/第三方组件少，长期支持需自担 | 评估团队自维护成本 |

> Star 数和提交时间只是活跃度快照，不代表质量。Dimina 只有约 1k stars，但可能是目前最完整的全开源容器；weapp-container 只有 33 stars，但工程完成度看起来不低。选型时更应看 release 节奏、issue 响应、API 覆盖和真实业务案例。

---

## 9. 参考资料

### 运行时 / 容器

- [Dimina（滴滴星河小程序）](https://github.com/didi/dimina) · [Dimina 架构介绍](https://cloud.tencent.com.cn/developer/article/2531875)
- [weapp-container](https://github.com/weapp-container/weapp-container)
- [Nebula](https://github.com/Hector-Zhuang/nebula) · [Nebula 文档](https://nebula.hector.im/en/docs/getting-started/overview)
- [HAPJS（快应用引擎）](https://github.com/hapjs-platform/hapjs) · [AtomGit 镜像](https://atomgit.com/hapjs-org/hapjs)
- [hera](https://github.com/weidian-inc/hera) · [tiny](https://github.com/YufJi/tiny)

### 组件 / 同构框架

- [Glass-easel](https://github.com/wechat-miniprogram/glass-easel) · [Glass-easel 中文 README](https://github.com/wechat-miniprogram/glass-easel/blob/23a038bc73a129fc16ee0f16275850c1c2f43e8d/README-zh_CN.md)
- [kbone](https://github.com/Tencent/kbone) · [kbone 与 glass-easel 讨论](https://github.com/Tencent/kbone/issues/464)

### 开发框架

- [Taro](https://github.com/NervJS/taro)
- [uni-app](https://github.com/dcloudio/uni-app)
- [Mpx](https://github.com/didi/mpx)
- [vue-mini](https://github.com/vue-mini/vue-mini)
- [Remax](https://github.com/remaxjs/remax) · [mpvue](https://github.com/Meituan-Dianping/mpvue) · [WePY](https://github.com/Tencent/wepy) · [Chameleon](https://github.com/didi/chameleon) · [Rax](https://github.com/alibaba/rax) · [Alita](https://github.com/areslabs/alita)
- [MPFlutter](https://github.com/mpflutter/mpflutter) · [weapp-vite](https://github.com/weapp-vite/weapp-vite)

### 跨端 / 动态化引擎

- [Lynx](https://github.com/lynx-family/lynx) · [Lynx 开源博客](https://lynxjs.org/blog/lynx-unlock-native-for-more) · [抖音小程序 Lynx 渲染引擎](https://developer.open-douyin.com/docs/resource/zh-CN/mini-app/develop/tutorial/miniapp-framework/lynx/introduction)
- [Hippy](https://github.com/Tencent/Hippy)
- [Kuikly](https://github.com/Tencent-TDS/KuiklyUI) · [Kuikly 开源报道](https://www.ithome.com/0/835/215.htm)
- [Hummer](https://github.com/didi/Hummer)
- [Weex](https://github.com/alibaba/weex) · [Kraken](https://github.com/openkraken/kraken)
- [WebF（pub.dev）](https://pub.dev/packages/webf)

### 商业方案 / 标准

- [FinClip 对比](https://www.finclip.com/blog/first-app-ep10/) · [mPaaS 对比](https://developer.aliyun.com/article/1735628)
- [Donut 官方文档](https://dev.weixin.qq.com/info-docs/frame/web.html)
- [uniSDK 源码公开策略](https://nativesupport.dcloud.net.cn/UniMPDocs/SDKDownload/opensource.html) · [uni-app 许可协议](https://dcloud.io/license/uni-app.html)
- [W3C MiniApp 白皮书](https://w3c.github.io/miniapp-white-paper/) · [MiniApp Packaging](https://www.w3.org/TR/miniapp-packaging/) · [MiniApp Manifest](https://w3c.github.io/miniapp-manifest/)
- [快应用资源集](https://github.com/vivoquickapp/awesome-quickapp)

### 项目内相关文档

- [MiniApp 功能与架构现状](./miniapp-overview.md)（HTML 契约、沙箱、CSP、SDK）
- [MiniApp 引擎升级方案与落地计划](./miniapp-engine-upgrade-plan.md)（渲染档位、Three.js/WebGL2、资产管线）
- [MiniApp 平台蓝图](./miniapp-blueprint.md)
- [MiniApp 产品定位与路线图](./miniapp-product-plan.md)
