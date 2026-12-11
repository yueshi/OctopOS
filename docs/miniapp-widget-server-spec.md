# MiniApp Widget 模板与桌面图标服务端规范

日期：2026-12-11
状态：**服务端实现规范（客户端 P1 已实现；P2 服务端默认模板待接入；桌面图标沿用现有 assets）**
目标读者：OctoOS 服务端 / dashboard 开发者
关联：`design/miniapp-widget-content.md`（客户端模板与设置页）

## 0. 结论

- 模板按 **应用级默认值** 存储，不存用户数据/行数据；
- 存储复用 app workspace：**`apps/<app_id>/widget.json`**，与 `app.html`、`preview.svg`、`assets/` 同级；
- 模板格式与客户端 P1 完全一致：`version/headline/meta/date`，`{{column}}` token；
- 服务端负责**校验/存储/ACL/返回**，不负责渲染；渲染在客户端；
- 客户端本地模板优先于服务端模板；服务端模板作为首次安装/未定制时的默认和 Web 预览推荐；
- 不新增数据库表，不需要新依赖；只需一个文件常量、读写方法、`AppDetail.widget` 和三个 API。

## 1. 存储位置

```
apps/<app_id>/
  app.html
  preview.svg
  schema.json
  data.csv                # 旧 v2 兼容
  assets/                 # 只存图片
  widget.json             # 新增：应用级小组件默认模板
```

- 服务端常量：

```python
# src/octop/infra/apps/service.py
FILE_WIDGET = "widget.json"
WIDGET_MAX_BYTES = 8 * 1024
```

- 路径统一走现有 `app_path(row.app_id, FILE_WIDGET)`；
- 不放进 `assets/`（资产层只接受图片，且对页面/公开链接可见）；
- 不写入数据库、不新增迁移；模板随 app workspace 导出/复制/模板化；
- 更新 `source_files()` 的已知文件列表：

```python
names = [FILE_HTML, FILE_SCHEMA, FILE_MANIFEST, FILE_WIDGET]
```

  旧 app 没有该文件时自然跳过；无效文件读取时按“没有模板”处理，不能让 AppDetail 500。

## 2. 文件格式

UTF-8、无 BOM、单个 JSON 对象，最大 8KiB：

```json
{
  "version": 1,
  "headline": "{{title}}",
  "meta": "{{item_count}} 条 · 待核实 {{pending_count}}",
  "date": "{{date}}",
  "presets": [
    {
      "name": "今日速览",
      "headline": "{{title}}",
      "meta": "{{item_count}} 条 · 待核实 {{pending_count}}",
      "date": "{{date}}"
    },
    {
      "name": "覆盖区间",
      "headline": "{{heading}}",
      "meta": "{{window}}",
      "date": "{{date}}"
    }
  ]
}
```

### 2.1 必填字段

| 字段 | 类型 | 说明 |
|---|---|---|
| `version` | integer | 当前固定 `1` |
| `headline` | string | 标题槽位；最多 800 字符，客户端渲染截断 160 |
| `meta` | string | 副标题/统计；同上 |
| `date` | string | 日期/期数；同上 |

### 2.2 可选字段

- `presets`: 最多 8 个推荐预设；每项 `{name, headline, meta, date}`；`name` ≤20 字符；
- 其他未知字段允许存储并由未来客户端读取，但服务端必须保留（不要静默丢弃未知字段，
  除非后续 schema 升级明确删除）。

### 2.3 token 语法

- 仅支持 `{{field_name}}`：`[A-Za-z0-9_.-]+`；
- 允许的字段：
  - **主表**（main table）schema 中的列名；
  - 伪字段 `app_name`（解析为当前应用名）；
- 不支持嵌套字段、函数、表达式、Markdown、HTML、URL 自动转换；
- 字面文本可以包含中文、数字、空格、`·`、`—` 等；
- token 不匹配 → 400；不允许 `__proto__` 等字段（按列名白名单校验）。

## 3. 校验规则（服务端）

`validate_widget_json(raw: bytes, main_schema) -> dict`：

1. `len(raw) <= 8192`，否则 413 / `APP_SOURCE_INVALID`；
2. 可解析为 JSON object；否则 400；
3. `version == 1`；否则 400；
4. `headline/meta/date` 必须存在且为 string；trim 后保存；
5. 每个槽位原始长度 ≤800；不允许 `\r\n`、控制字符、NUL；允许空字符串（表示隐藏）；
6. 抽取全部 token：
   - 必须在 `{col.name for col in main_schema.columns} ∪ {"app_name"}`；
   - 指向 `pii != null` 的列 → 400，禁止把敏感数据放到桌面；
   - 指向 `ref_table != null` 的引用列 → 默认拒绝（v1 不展开引用标签，显示原始 ID 无意义）；
7. `presets`（如有）：≤8；`name` 非空且 ≤20；内部模板重复上述校验；
8. 返回**规范化后的对象**（保留 presets/未知字段；字段顺序无关）。

> 渲染长度由客户端再截断为 160 字符；服务端只负责模板自身长度和安全性。

## 4. API 契约

### 4.1 读取（view 权限）

```http
GET /api/apps/{app_id}/widget
```

- 有模板：200，返回文件对象（规范化后）：

```json
{"version":1,"headline":"{{title}}","meta":"{{item_count}} 条 · 待核实 {{pending_count}}","date":"{{date}}","presets":[…]}
```

- 无文件/文件无效：404 `APP_WIDGET_NOT_FOUND`（客户端按“无服务端默认”处理）；
- 不需要 token/行数据；模板可缓存，但建议 `Cache-Control: no-store`（文件很小）。

### 4.2 写入（owner only）

```http
PUT /api/apps/{app_id}/widget
Content-Type: application/json
```

- ACL：`Action.MANAGE_APP_SETTINGS`（当前仅 owner；如需允许 edit_structure，明确改 ACL）；
- body 为模板 JSON；校验通过后以 UTF-8 原子写入 `widget.json`，并 `touch` 应用行；
- 响应 200 返回规范化后的模板；
- 400 参数/字段/PII 错误；413 文件过大；409 不存在应用；
- 写入后无需通知，客户端下次打开 AppDetail/设置页时生效。

### 4.3 删除（owner only）

```http
DELETE /api/apps/{app_id}/widget
```

- 删除 `widget.json`，`touch` 应用行；返回 `{"ok": true}`；
- 客户端回退到本地推断默认。

### 4.4 AppDetail

在 `AppDetail` 增加：

```python
widget: WidgetTemplateOut | None = None
```

- 读取时调用 `read_widget(row)`；无文件/非法文件返回 `None`，不阻断 AppDetail；
- 旧客户端忽略该字段，无破坏性；
- `AppSummary` 不返回模板（列表不需要，避免 N 次读取）。

### 4.5 公开页面

- 默认**不**暴露到 `/api/public/apps/{token}`（公开页不需要模板；避免无谓字段名泄露）；
- 如需公开页也预览小组件样式，可后续在 public app 输出加同一对象，但不要再暴露 PII 字段。

## 5. 模板生产规范（Web / Agent）

谁写：

- **Owner** 在 Web 应用详情「小组件默认内容」编辑；调用 `PUT /widget`；
- **Agent** 可在创建/更新 MiniApp 时同时产出模板（通过服务端内部方法工具，不经过
  MiniApp 页面桥接）；必须走同一校验；
- 普通用户不能改服务端默认，只能在手机端覆盖本地模板。

生成步骤：

1. 读主表 schema（列名、类型、label、pii、ref_table）；
2. 选 **headline**：`title` / `heading` / 第一个短文本列；
3. 选 **meta**：统计/短字段，如 `{{item_count}} 条 · 待核实 {{pending_count}}`；
4. 选 **date**：`date` 列；如果标题已含日期，可留空；
5. 不引用 `pii` 列和引用列；不要把长文本（信源清单、完整正文）放进 headline；
6. 用最新一行和两个布局（2×2 / 宽卡）自测显示长度；
7. 写入 `widget.json`，version 固定 1；
8. 同时提供至少一个「今日速览」preset 作为 Web 编辑器的推荐。

推荐模板（AI 行业日报）：

```json
{
  "version": 1,
  "headline": "{{title}}",
  "meta": "{{item_count}} 条 · 待核实 {{pending_count}}",
  "date": "{{date}}"
}
```

覆盖区间版本：

```json
{"version":1,"headline":"{{heading}}","meta":"{{window}}","date":"{{date}}"}
```

通用兜底（没有 title 的应用）：

```json
{"version":1,"headline":"","meta":"点击查看最新内容","date":""}
```

## 6. 客户端消费顺序（P2）

1. 本地模板（用户在「小组件设置」保存过）优先；
2. 否则 `AppDetail.widget`（服务端默认）；
3. 否则客户端根据最新行推断默认（P1 当前逻辑）；
4. 服务端返回的模板仍需通过客户端同一套 `validateWidgetTemplate`；无效则忽略并回退；
5. 旧客户端不认识 `widget` 字段 → 使用本地/推断默认，不崩。

客户端 P1 已经实现模板格式、校验、渲染和本地存储；P2 只需在读取
`AppDetail.widget` 后作为默认值，并在设置页显示「应用推荐」预设。

## 7. 生命周期

| 场景 | 行为 |
|---|---|
| 应用创建 | 无 `widget.json`；客户端推断默认 |
| Owner 保存模板 | 原子写文件 + touch app；AppDetail/GET 立即返回新值 |
| 应用复制/导出 | 把 `widget.json` 纳入 source files；旧目标无文件时自然为空 |
| 模板文件被手改/损坏 | 读时校验失败 → 当作无模板；不 500，记录 warning |
| 删除模板 | DELETE；客户端回退推断默认 |
| 应用删除 | workspace 一并删除 |
| 版本升级 | 未来 `version:2` 由服务端/新旧客户端协商；旧客户端忽略/回退 |

## 8. 安全清单

- 只有 owner 可写（`MANAGE_APP_SETTINGS`）；
- 读需要 view 权限；
- 禁止 PII 列、引用列、HTML/脚本/远程资源；
- 模板不包含任何行数据、token、附件 URL；
- 文件大小/槽位长度/预设数量上限；
- 非法文件永远降级为 `None`，不能影响 AppDetail、导出或公开页；
- 写入使用现有 app 锁/原子写，和 preview 一致；`touch` 使缓存/客户端刷新。

## 9. 服务端改动清单

| 位置 | 改动 |
|---|---|
| `src/octop/infra/apps/service.py` | `FILE_WIDGET`、`WIDGET_MAX_BYTES`、`read_widget/write_widget/delete_widget`、`source_files` 加入 `FILE_WIDGET` |
| `src/octop/infra/apps/widget.py`（新） | 纯函数校验：JSON、version、token、长度、PII/ref 过滤 |
| `src/octop/api/routers/apps.py` | `WidgetTemplateOut`、AppDetail.widget、GET/PUT/DELETE |
| `dashboard` 应用详情 | 「小组件默认内容」编辑器（可复用客户端模板格式预览；P2） |
| `src/octop/api/routers/apps.py` (`upload_app_asset`) | `icon.png` 保留名校验、owner/edit_structure ACL、禁止 `page=true` 覆盖 |
| `src/octop/infra/apps/service.py` (`save_asset`) | 可选：`icon.png` PNG/方形/尺寸/1MiB 校验或归一化到 512 |
| `dashboard` 应用详情 | 「应用图标」上传（统一转 `icon.png`） |
| `tests/integration/test_apps_api.py` | 模板/图标：读写、权限、非法输入、回退、导出 |
| 文档/API contract | 新端点、公开字段、图标约定 |

## 10. 验收用例

1. AI 日报写入默认模板 → `GET /widget` 和 `AppDetail.widget` 返回同一对象；
2. 写入 `{{sources}}`（长文本）可存，但 Web 预览提示过长/客户端截断；
3. 写入 `{{pii_column}}` 或 `{{ref_column}}` → 400；
4. 未知 token → 400；超 8KiB → 413；损坏 JSON → 读取时 404/None；
5. 非 owner PUT → 403；view 用户 GET → 200；
6. 删除模板 → AppDetail.widget=null，客户端本地/推断默认继续工作；
7. 旧客户端（无 widget 字段处理）不报错；
8. 导出/复制应用包含 widget.json；
9. `source_files` 列表中可见 `widget.json`；
10. 公开页不因 widget.json 损坏而 500。


## 11. 桌面图标（icon.png）规范

### 11.1 结论

- 桌面快捷方式与 2×2 Widget 共用同一个图标；客户端优先级：
  **Web 应用图标 `assets/icon.png` → 预览图 `preview.svg` → 首字母兜底**；
- 存储复用现有 app assets，不新增目录、不新增数据库字段、不新增读取端点；
- 该图标影响**工作台桌面图标 / 桌面快捷方式 / Widget**；App 内小程序列表仍使用预览图 `preview.svg`，本次不改；
- 旧应用没有 `icon.png` 时继续使用预览图，行为不变。

### 11.2 存储与命名

```text
apps/<app_id>/assets/icon.png     # 桌面图标（唯一规范名）
apps/<app_id>/preview.svg         # 应用预览封面（保持不变）
```

- 规范文件名固定为 **`icon.png`**；客户端 `resolveShortcutIcon` 只查这个名字；
- 同一目录下可以有 `share.png` / `cover.png` 等公共分享图，但不会作为桌面图标；
- 服务端 public app 头图当前支持 `icon.png/icon.jpg/icon.jpeg/icon.webp`；
  桌面端只保证 `icon.png`，因此 Web 上传必须统一转成 `icon.png`；
- `icon.png` 属于 assets，随应用源文件导出/复制/模板化；不新增 `FILE_*` 常量；
- 不要在 `widget.json` 或数据库中另存一份图标路径；路径固定，避免多源。

### 11.3 格式与视觉规范

| 项 | 要求 |
|---|---|
| 格式 | PNG（24/32 位，sRGB）；不接受 SVG/GIF 动画 |
| 尺寸 | 正方形；推荐 512×512；最小 256×256；最大 1024×1024 |
| 文件大小 | ≤1 MiB（客户端上传/读取上限；现有 assets 5MB 上限不适用于本项目桌面图标规范） |
| 背景 | 建议实底/浅中性底；避免全透明图标在 Launcher 上不可见 |
| 安全区 | 关键内容位于中心 80%；避免贴边 |
| 可读性 | 48dp 下仍可辨认；不要放小字、截图、长文案 |
| 内容 | 仅应用品牌；不含用户数据/行数据/PII/第三方商标（未授权） |
| 一致性 | 同一套 MiniApp 建议统一视觉（底色/线条/圆角尺度），便于桌面并排识别 |

示例：AI 行业日报当前的 `assets/icon.png` 为 600×600 黑底 AI 图标；桌面快捷方式与
2×2 Widget 都读取它，因此与其他使用预览图的应用视觉不同——这是规范预期行为。

### 11.4 上传与权限

- Web 应用详情增加「应用图标」控件；复用现有
  `POST /api/apps/{app_id}/assets`（multipart，`file` 文件名 `icon.png`）；
- **写入 ACL**：`icon.png` 是品牌配置，建议 owner 或 `edit_structure`；
  现有 assets 上传（`MANAGE_ASSETS` → `edit_data`）可保留给普通素材；
- **保留名**：`page=true`（MiniApp 页面 `asset.write`）或非 owner/edit_structure
  上传 `icon.png` → 403，防止页面/协作者改桌面品牌图；
- 同名覆盖即可更新；沿用 `save_asset` 的原子写与 `touch(row.app_id)`，
  使 `AppDetail.updated_at` 变化，客户端可感知；
- 服务端在写入时校验：
  1. 文件名严格 `icon.png`；
  2. 内容为 PNG（magic，不只看扩展名）；
  3. 正方形、256–1024、≤1MiB；
  4. 无动画；
  5. 可选：服务端缩放到 512×512 后统一存储（推荐，减小 APK/桌面加载差异）；
- 读取走现有 `GET /api/apps/{app_id}/assets/icon.png`（view 权限，ACL 生效）；
  公开应用可继续由 public app 头图读取同一资产。

### 11.5 客户端消费与刷新

- 工作台桌面：应用列表返回 `has_icon`（`AppSummary` / `AppDetail`），桌面图标优先渲染
  `assets/icon.png`，缺失或读取失败时回退到按名称生成的图标；
- 快捷方式：`installMiniAppShortcut` / `syncMiniAppShortcutIcon` 读取 `icon.png`；
- Widget：`resolveMiniAppIcon` 复用同一逻辑；安装或打开 MiniApp 时更新；
- 快捷方式图标是 Launcher 保存的副本：
  - 打开 MiniApp「应用信息」页会 best-effort 调 `updateShortcuts`；
  - 部分 Launcher 不刷新，需要长按删除快捷方式后重新添加；
- 无 `icon.png` / 读取失败 → 预览图 → 首字母；
- `icon.png` 更新后，Widget 在下一次打开该 MiniApp 时刷新；快捷方式按上述同步机制。

### 11.6 生命周期与兼容

| 场景 | 行为 |
|---|---|
| 应用无 icon.png | 快捷方式/Widget 使用 preview.svg；不报错 |
| Web 上传/覆盖 icon.png | `save_asset` 覆盖 + touch；下次同步生效 |
| 删除 icon.png（或重命名） | 客户端回退 preview.svg |
| 应用复制/导出 | assets 整体带走，无需额外逻辑 |
| 非法图标（非 PNG/非方形/过大） | 上传 400 `APP_SOURCE_INVALID`；读取端回退 preview |
| 旧服务端/旧 APK | 旧 APK 无该逻辑时继续使用预览；不参与兼容分支 |
| 页面尝试写 icon.png | 403，不允许 MiniApp 页面改桌面图标 |

### 11.7 验收用例

1. 上传 512×512 PNG 为 `icon.png` → 桌面快捷方式与 Widget 都显示该图标；
2. 不传 icon.png → 两者回退 preview.svg；
3. 上传非方形/小于 256/大于 1024/超过 1MiB/非 PNG → 400；
4. `page=true` 或 edit_data 用户上传 `icon.png` → 403；
5. view 用户可读取 `/assets/icon.png`；公开应用头图同步显示该图标；
6. 更换 icon.png 后打开 MiniApp「应用信息」→ 快捷方式图标 best-effort 更新；
7. 应用导出/复制包含 assets/icon.png；
8. 删除 icon.png → 客户端回退预览，不报错；
9. 无 PII/用户数据进入图标（人工检查/上传扫描）；
10. 桌面图标与 Widget 图标一致。
