# MiniApp 今日速览 Widget（Android App Widget）设计

日期：2026-12-11
状态：**已实现并在 Redmi K90 / HyperOS 4.0 验证**
决策：通用 MiniApp 小组件，首个验证对象为「AI 行业日报」；显示今日速览卡；
**本期不做后台推送**，只在 App 打开/添加时更新。

## 0. 目标

把当前打开的 MiniApp 变成手机桌面上的小组件：默认/最小 **2×2**，可拉大为宽卡片。

- 顶部：MiniApp 图标、名称、最新日报日期；
- 主体：最新一期标题 +「条目数 · 待核实数」；
- 底部：最后同步时间，点击整张卡片直接打开该 MiniApp；
- 数据来自 MiniApp 主表最新一行（AI 日报：`date/title/item_count/pending_count`）；
- 没有数据时显示「点击查看最新内容」，不阻塞添加。

不做：后台定时抓取、FCM/Expo Push、快捷方式角标、多 MiniApp 同时展示。
服务端推送需要 FCM/Expo Push + 上游设备 token 注册与日报生成触发，作为下一阶段。

## 1. 方案

| 方案                | 结论                                                       |
| ------------------- | ---------------------------------------------------------- |
| Android App Widget  | **采用**，桌面可见、可显示文字/图标，点击深链打开 MiniApp  |
| 系统通知            | 只能显示在通知栏；角标属于主 App，不属于快捷方式；本期不做 |
| 改快捷方式图标/名称 | 有频率限制、固定副本不刷新，不能当实时提醒；不做           |

### 1.1 数据源

`GET /api/apps/{app_id}/rows?limit=1` 先取 `total`，再用 `offset=total-1` 取最后一行；
最新一期通常最后写入。`src/core/miniapp-widget-data.ts` 做纯解析：

```ts
{ date?: string, title?: string, meta?: string }
```

- `title` 优先 `title`，其次 `heading`；
- `meta = "${item_count} 条 · 待核实 ${pending_count}"`（字段存在且可转数字时）；
- 字段缺失返回 `null`，Widget 用占位文案。

### 1.2 更新时机

- 用户在 AI 日报运行页菜单点「添加桌面小组件」：抓取最新行 + 图标 → 保存配置 → 请求固定；
- 之后每次打开该 MiniApp（WebViewHost detail 加载）且 Widget 配置匹配时，重新抓最新行并更新；
- 无后台调度、无推送；最后同步时间显示在卡片底部。

### 1.3 通用性

- 原生 Widget 只有一个 provider；配置（server/user/appId/label/deepLink/显示数据）存 SharedPreferences；
- 同一时间只服务一个 MiniApp；再次从另一个 MiniApp 添加会更新现有 Widget，而不是再固定一个；
- 深链复用 `octopmobile:///miniapp/...&src=shortcut`，沿用账号门控/登录 `next`；
- 图标复用快捷方式的 Web icon → 预览 SVG → 首字母兜底逻辑。

## 2. 架构

```
App 内运行页「添加桌面小组件」
  → JS 取最新行 + 图标
  → OctopLauncher.requestPinWidget(options)
  → 保存 Widget 配置/图标文件 + 刷新 RemoteViews
  → AppWidgetManager.requestPinAppWidget(provider)
  → 桌面 2×2 卡片（可拉大为宽卡片）

App 打开已配置 MiniApp
  → WebViewHost detail 加载
  → syncMiniAppWidget：配置匹配才抓最新行
  → OctopLauncher.updateWidget(options)
  → 刷新所有 Widget 实例

点击 Widget
  → PendingIntent(ACTION_VIEW, octopmobile:///miniapp/...src=shortcut)
  → 既有路由门控打开 MiniApp
```

## 3. 原生实现

扩展现有 `modules/octop-launcher`（不新增 Gradle 模块）：

- `OctopWidgetProvider`（AppWidgetProvider）：
  - 读 SharedPreferences，RemoteViews 渲染；无配置显示占位与「在 App 内添加」；
  - 点击整卡：优先深链，无配置时打开 App 主入口；
  - `refreshAll` / `hasWidget` 静态方法。
- `OctopWidgetStore`：保存 label/appId/server/userId/deepLink/title/date/meta/updatedAt；
  图标压缩为 PNG 存 `filesDir/octop_widget_icon.png`。
- `OctopLauncherModule` 新增：
  - `requestPinWidget({...})`：保存配置、刷新、判断已有 Widget（已存在则只更新），
    API 26+ `requestPinAppWidget`（UI 线程、前台）。
  - `updateWidget({...})`：保存新数据并刷新。
  - `getWidgetConfig()`：返回目标，用于 App 内判断是否需要同步。
  - `hasWidget()`：是否已有实例。
- 资源：`octop_widget_small.xml`（默认 2×2 紧凑竖排）、`octop_widget.xml`（拉大后的宽卡片）、
  圆角背景、`octop_widget_info.xml`（minWidth/minHeight 110dp、targetCell 2×2）、
  strings；`AndroidManifest.xml` 注册 receiver。
- Provider 根据 `OPTION_APPWIDGET_MIN_WIDTH` 选择布局：<180dp 用紧凑 2×2，否则用宽卡片；
  `onAppWidgetOptionsChanged` 时重新渲染。
- 图标渲染复用现有 `iconFrom` 的位图逻辑（重构出 `bitmapFrom`）。
- `updatePeriodMillis=0`，不做原生定时刷新。

## 4. 安全与边界

- Widget 配置不存 token/密码；只有 server URL、userId、appId、显示文本与深链；
- 深链继续走 `parseIntent` 校验（scheme octopmobile、空 host、/miniapp/<id>）；
- 数据抓取只在 App 运行且用户打开该 MiniApp 时发生，沿用 HttpClient 与登录态；
- 不新增权限；App Widget 不需要网络权限（主 App 已具备 INTERNET）；
- HyperOS/MIUI 实测可通过系统「将小部件添加到桌面？」确认添加；若 App 内添加无效，可从桌面小组件选择器添加。

## 5. 文件

| 文件                                            | 改动                                        |
| ----------------------------------------------- | ------------------------------------------- |
| `src/core/miniapp-widget-data.ts`               | 行 → 今日速览摘要纯函数                     |
| `src/miniapp/api.ts`                            | `fetchLatestWidgetSummary`（total/offset）  |
| `src/platform/widgets.ts`                       | 原生 Widget API 懒加载封装                  |
| `src/features/miniapp-widgets.ts`               | 添加/同步 Widget                            |
| `src/features/miniapp-shortcuts.ts`             | 导出 `resolveMiniAppIcon` 复用图标          |
| `src/miniapp/WebViewHost.tsx`                   | 菜单「添加桌面小组件」+ detail 加载自动同步 |
| `modules/octop-launcher/`                       | provider/store/resources/module 新 API      |
| `test/miniappWidgets.test.ts`                   | 摘要解析测试                                |
| `README.md` / `docs/mobile-miniapp-widget.html` | 使用说明、限制                              |

## 6. 测试

- 单测：`summarizeWidgetRow`（AI 日报示例行、字符串数字、缺字段、非法值）；
- 原生 kernel 编译；完整 fast 构建；
- Redmi K90 / HyperOS 4.0：
  1. 打开 AI 行业日报 → 菜单「添加桌面小组件」→ 桌面出现默认 2×2 卡片（可拉大）；
  2. 卡片显示最新日期、标题、条目/待核实、同步时间；
  3. 点击卡片打开 AI 行业日报；
  4. 返回/重新打开日报，确认同步路径不报错；
  5. 删除 Widget 后再添加、其他 MiniApp 覆盖配置（P2 可再细化）。
- 未连接 AOSP 设备时，AOSP `requestPinAppWidget` 路径记录为未验证。

## 7. 真机验证结果（2026-12-11）

- 打开 AI 行业日报 → `•••` →「添加桌面小组件」→ 系统「将小部件添加到桌面？」→ 确认：
  桌面出现 **2×2** 卡片，显示 AI 日报图标、`2026-12-11`、
  「每日 AI 行业简报 · 12-11」、「23 条 · 待核实 3」、最后同步时间；
  名称在紧凑布局中完整显示，日期移到底部，避免被日期截断。
- 点击卡片直接打开 AI 行业日报；
- 再次打开日报后，卡片底部同步时间从 08:06 更新为 08:10（WebViewHost 自动同步生效）；
- 卡片默认/最小 2×2；拉到 3 列以上时 Provider 自动切换为宽卡片布局；
- `dumpsys appwidget` 存在 `OctopWidgetProvider` 实例；MIUI 桌面日志显示 RemoteViews 更新成功；
- 桌面固定弹窗确认后，系统未要求额外 Widget 权限；此前已开启「桌面快捷方式」特殊权限。

## 8. 后续（服务端推送，本期不做）

需要上游 OctoOS：

1. 移动端注册 Expo Push Token（`expo-notifications` + EAS FCM 凭据）；
2. 服务端存设备 token（可复用 `/api/notifications` 用户体系）；
3. 日报生成/入库时发送 data-only/notification push（标题、date、counts、headline、deepLink）；
4. 客户端后台任务接收 push 后调用 `updateWidget`；App 被杀时仍可刷新。

当前先用「打开 App 更新」，不引入推送基础设施。
