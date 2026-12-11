# MiniApp 小组件内容定制方案

日期：2026-12-11
状态：**P1 已实现并真机验证；P2 待定**
关联：`design/miniapp-widget.md`（当前通用 2×2/可拉大 Widget，打开 App 时更新）

## 0. 结论

分两层做，先做不依赖服务端的用户定制：

1. **P1 用户级定制（推荐先做）**：在 App 内为当前小组件选择「标题 / 副标题 / 日期」
   分别取主表哪一列，或使用带 `{{字段}}` 的模板；默认提供「今日速览」「标题+日期」
   「纯统计」等预设。模板保存在本机（按 server + user + appId），不新增服务端字段。
2. **P2 应用默认模板（可选，跨仓库）**：MiniApp owner 在 Web 端定义推荐模板
   （例如 AI 日报推荐 `{{heading}}` + `{{window}}`），客户端作为默认值，用户仍可覆盖。
   需要上游 AppDetail/API 增加 `widget` 配置字段。

**内容模型**：原生小组件只负责渲染三个文本槽位 + 固定图标/应用名，不认识具体字段；
JS 从主表最新一行取值、套模板、生成最终字符串后交给原生。这样不新增原生网络/数据库能力，
也不会把模板逻辑散落到 RemoteViews。

暂不做：自由 HTML/Markdown、远程图片、按任意聚合值生成图表、后台推送更新。
多行列表、选择特定行/过滤条件作为 P2 再评估。

## 1. 现状与限制

当前实现（已上线到测试包）：

- 数据：`fetchLatestWidgetRow` 取主表最后一行原始对象；P1 由模板引擎渲染三个槽位；
- 原生：`OctopWidgetProvider` 渲染宽/紧凑两套布局，槽位固定；
- 配置：单个 Widget 目标；每次打开该 MiniApp 自动同步；无后台推送；
- 文件：`src/core/miniapp-widget-template.ts`、`src/features/miniapp-widgets.ts`、
  `src/platform/widgets.ts`、`src/app/miniapp/[appId]/widget-settings.tsx`、
  `modules/octop-launcher/`。

限制：

- 内容由代码固定，不能按 MiniApp 的数据结构变化；
- 用户无法隐藏不需要的字段，或把「覆盖区间 / 来源」等放进卡片；
- 一个 MiniApp 的不同用户可能想看不同字段（例如只看待核实数）。

## 2. 定制模型

### 2.1 三个槽位

| 槽位 | 用途 | 示例 |
|---|---|---|
| `headline` | 主标题，最多 2 行 | `{{title}}` / `{{heading}}` / 自定义文本 |
| `meta` | 一行摘要/统计 | `{{item_count}} 条 · 待核实 {{pending_count}}` |
| `date` | 日期/期数，宽卡片显示在右上，紧凑卡片显示在底部 | `{{date}}` / `{{window}}` |

- 应用图标 / 应用名固定，不参与模板；
- 底部「更新于 HH:mm」由原生自动追加，仍代表最后一次同步时间，不允许模板覆盖；
- 空槽位合法：用户可只保留 headline，隐藏 meta/date。

### 2.2 数据来源

- P1：当前 MiniApp 的**主表最新一行**；列定义来自 `AppDetail.columns`；
- 列值按原样转字符串；数字列保留数字（不做本地化）；
- 字段名不存在/该行缺失 → 该 token 渲染为空字符串，保存时校验并提示；
- 若没有可用行，headline 回退到应用名，meta 回退「点击查看最新内容」；
- P2 可增加“取今天这一行 / 指定过滤条件 / 最近 N 条列表”，本期不做。

## 3. 模板语法

### 3.1 存储结构

```json
{
  "version": 1,
  "headline": "{{title}}",
  "meta": "{{item_count}} 条 · 待核实 {{pending_count}}",
  "date": "{{date}}"
}
```

- 纯文本 + `{{column_name}}` token；不执行表达式/函数/HTML；
- token 名必须匹配主表列名（或 `app_name` 伪字段）；
- 每个槽位上限 160 字符，token 数量不限但渲染结果截断；
- 控制字符/换行剔除；
- 不允许 `{{__proto__}}` 等原型链字段；按列名白名单校验。

### 3.2 默认模板

按主表列形状推断，用户可改：

| 数据形状 | headline | meta | date |
|---|---|---|---|
| date + title + item_count/pending_count（AI 日报） | `{{title}}` | `{{item_count}} 条 · 待核实 {{pending_count}}` | `{{date}}` |
| title + date | `{{title}}` | `{{date}}` | 空（避免重复） |
| 只有任意文本列 | 该列或应用名 | 空 | 空 |
| 无可用行 | 应用名 | 「点击查看最新内容」 | 空 |

预设：

1. **今日速览**：AI 日报默认模板；
2. **标题+日期**：`{{title}}` / 空 / `{{date}}`；
3. **纯统计**：`{{item_count}} 条` / `待核实 {{pending_count}}` / `{{date}}`；
4. **自定义**：逐槽位编辑。

示例（把覆盖区间作为副标题）：

```json
{ "headline": "{{heading}}", "meta": "{{window}}", "date": "{{date}}" }
```

## 4. 数据流与存储

```
P1 设置页/预设
  → 保存模板（AsyncStorage，key = octop.widget.template.<server>|<uid>|<appId>）
  → 取最新行 → renderTemplate(template,row) → final {headline,meta,date}
  → widgetsNative.requestPinWidget/updateWidget
  → 原生保存最终字符串并刷新 RemoteViews

打开 MiniApp（已配置 Widget）
  → WebViewHost sync
  → 读取该 app 的模板（缺失用默认）
  → 最新行 → 渲染 → updateWidget
```

- 模板属于**用户 + 应用**，不是单个 Widget 实例；同一应用重装/重新添加复用；
- 当前 Widget 只服务一个 MiniApp；切换到另一个 MiniApp 时，使用该应用各自的模板；
- 修改模板后立即抓一次最新行并更新 Widget；
- 模板不写入原生配置的额外 JSON，只保存最终文本；原生无需理解 token。

## 5. UI / UX

入口：

- 运行页 `•••` →「小组件设置」（已有「添加桌面小组件」）；
- 添加 Widget 默认使用默认模板，添加后可再定制，避免首屏变成复杂表单；
- 应用信息页入口暂未加，避免本次扩大 UI 改动。

设置页（`/miniapp/[appId]/widget-settings`）结构：

```
┌ 小组件设置 ────────────────┐
│  [预览：紧凑 2×2 / 宽卡片]   │
│                            │
│  预设  [今日速览] [标题+日期] [纯统计] │
│                            │
│  标题   [字段选择 ▾]  或 [{{...}} 输入] │
│  副标题 [字段选择 ▾]  或 [{{...}} 输入] │
│  日期   [字段选择 ▾]  或 [不显示]       │
│                            │
│  预览基于主表最新一行       │
│  [保存并更新]               │
└────────────────────────────┘
```

- 字段选择器列出 `detail.columns` 的 label/name；提供「应用名称」「不显示」；
- 「高级」模式开放整段模板输入，普通模式只做字段映射；
- 保存前校验 token 对应列存在、长度限制；空模板允许；
- 预览实时更新；未添加 Widget 时按钮为「保存并添加」；
- 视觉沿用 `theme.ts`；测试 id：`widget-settings-*`、`widget-preview`、`widget-preset-*`、`widget-settings-save`。

## 6. 原生改动

- 增加显式空槽位支持：当前有数据但 `meta/date/title` 为空时，不要再回退
  「打开 App 查看详情」；由 JS 在保存/同步时填好默认/空字符串；
- `date` 仍参与宽/紧凑布局位置（宽卡右上、紧凑底部），不把日期硬编码进 footer；
- 可选增加 `showDate/showMeta` 布尔开关；若不增加，空字符串即隐藏；
- 原生不读取模板、不访问数据库/网络；只存最终字符串；
- Provider 仍是单目标；不新增权限。

## 7. P2：应用 owner 默认模板（跨仓库）

目标：AI 日报等应用在 Web 端定义推荐内容，用户首次添加即接近预期。

最小契约（需上游同步）：

```jsonc
// AppDetail / AppSummary 可选字段
"widget": {
  "version": 1,
  "headline": "{{heading}}",
  "meta": "{{window}}",
  "date": "{{date}}",
  "presets": [
    { "name": "今日速览", "headline": "{{title}}", "meta": "{{item_count}} 条 · 待核实 {{pending_count}}", "date": "{{date}}" }
  ]
}
```

- Web 应用详情增加「小组件默认内容」；client 读取 `AppDetail.widget` 作为默认/推荐预设；
- 用户本地模板优先于应用默认；
- 兼容旧服务端：字段缺失时使用客户端推断默认；
- 不采用给 Widget 传 HTML/远程图片或让 MiniApp 页面直接写 Widget 数据（新增桥接
  capability 的安全面更大，除非后续有事件驱动内容需求）。

## 8. 安全与隐私

- Widget 内容最终显示在**桌面**，可能被他人看到；P1 暂未接入移动端还没有映射的 `pii`
  列元数据，选择器会列出主表全部字段；接入 `AppColumnSummary.pii` 后默认排除敏感列（P1.1）；
- 模板只允许文本与列 token，拒绝 HTML/URL/脚本；渲染后长度上限；
- 不把 token、完整 HTML、附件鉴权 URL 写入 Widget；
- 数据仍通过现有 HttpClient 获取，仅在 App 打开时刷新；没有新增后台网络；
- 模板修改只影响本机该账号的 Widget，不影响服务端数据。

## 9. P1 实现记录（2026-12-11）

- 设置页：`src/app/miniapp/[appId]/widget-settings.tsx`，入口在 MiniApp `•••` →「小组件设置」；
- 核心：`src/core/miniapp-widget-template.ts`（默认推断、token 校验、渲染、空槽）；
- 存储：`src/features/miniapp-widgets.ts` 中按 server/user/appId 存 AsyncStorage；
- 原生：Provider 对已配置数据不再给空槽回退占位；紧凑卡片日期可自定义（ISO 日期自动缩短）；
- 真机（Redmi K90 / HyperOS 4.0）：
  1. 设置页显示预览、3 个预设和字段 chips；
  2. 将标题改为 `{{heading}}`、副标题改为 `{{window}}` 后保存，2×2 小组件立即更新；
  3. 恢复「今日速览」预设后，小组件显示 `每日 AI 行业简报 · 12-11`、`26 条 · 待核实 3`；
  4. 打开日报自动同步仍按当前模板；
- 验证：`npm run verify` 通过；`test:widget` 6 项；
- 测试包：`dist/octopbot-0.1.1-vc19-arm64.apk`
  SHA-256 `04ba7025ed0212d97e2bdaf37e799c2bdacadffcf75a4e7113b667cd1242fc16`。

## 10. 改动清单（P1）

| 文件 | 改动 |
|---|---|
| `src/core/miniapp-widget-template.ts` | 模板类型、token 校验、渲染、默认模板；纯 TS |
| `src/miniapp/api.ts` | `fetchLatestWidgetRow` 返回原始行供模板取值 |
| `src/features/miniapp-widgets.ts` | 读取/保存模板、渲染槽位、安装/同步（AsyncStorage 按 server/user/appId） |
| `src/app/miniapp/[appId]/widget-settings.tsx` | 设置页/预览/预设/字段 chips/模板输入 |
| `src/miniapp/WebViewHost.tsx` | 「小组件设置」入口 + 自动同步 |
| `modules/octop-launcher/` | 已配置数据允许空槽位；日期槽可自定义 |
| `test/miniappWidgets.test.ts` | token/渲染/默认模板/空槽位/长度测试 |
| `design/miniapp-widget.md`、README、docs | 文档同步 |

工作量：P1 约 **2–4 人日**；P2 另加 **2–3 人日 + 上游改字段**。

## 11. 测试与验收

- 单测（6 项）：渲染 `{{title}}`、混合文本/app_name、未知 token 拒绝、缺失字段为空、
  长度截断、默认模板推断；
- 真机（Redmi K90 / HyperOS 4.0，已验证）：
  1. 设置页显示预览、3 个预设和字段 chips；
  2. 标题 `{{heading}}`、副标题 `{{window}}` 保存后 2×2 卡片立即更新；
  3. 恢复「今日速览」后卡片显示 title/counts/date；
  4. 打开日报自动同步仍按当前模板；
- 未在真机单独验证：只隐藏 meta/date 的最简卡片、切换应用后的模板、PII 过滤。
- `npm run verify` 通过；本次改了 Provider，已重新 fast 构建。

## 12. 待确认

已落地：字段 chips + 完整 `{{}}` 模板输入、空槽位、本机按账号保存。
待定：PII 列映射与过滤（需补 `AppColumnSummary.pii`）；P2 应用默认模板（需上游）；
多行列表/按日期选行（P2）。
