---
name: mini-app-delivery
description: 把装修 IR 交付成一个可用的 MiniApp——模板创建、rooms/diagnostics/bom/operations 表结构、CSV 批量导入、诊断/BOM/面积回写、geometry extension 服务、external.write、页面校验、DXF/DWG 导出与常见排障。用于建应用、整表导入、配置页面服务、校验按钮报错、交付图纸。触发词：建应用、MiniApp、导入、rooms、diagnostics、bom、服务、external.write、校验、导出、DXF、DWG、页面空白。
argument-hint: "<要交付的方案/应用>"
---

# 装修 MiniApp 交付

> 页面不是每次重写的。模板已经会读表、画平面/2.5D、列诊断和工程量；你只维护数据和服务声明。

## 1. 建应用

```text
app_create_from_template(template="interior-plan", source="system", name="<项目名>", description="...")
```

模板只带主表；再建四张辅助表：

```text
app_add_table(app_id, key="rooms",       label="房间",   columns=[...])
app_add_table(app_id, key="diagnostics", label="诊断",   columns=[...])
app_add_table(app_id, key="bom",         label="工程量", columns=[...])
app_add_table(app_id, key="operations",  label="操作日志", columns=[...])
```

列定义必须**逐字照抄**（页面按列名读，名字错了界面就空）：

```jsonc
// rooms
[{ "name": "room_id", "label": "房间 ID", "type": "string", "required": true },
 { "name": "name", "label": "房间名", "type": "string" },
 { "name": "area_mm2", "label": "面积 (mm²)", "type": "number" },
 { "name": "payload", "label": "多边形", "type": "text" },
 { "name": "source", "label": "来源", "type": "string" }]

// diagnostics
[{ "name": "rule_id", "label": "规则 ID", "type": "string", "required": true },
 { "name": "severity", "label": "严重度", "type": "enum", "required": true,
   "values": ["blocking", "significant", "improvement"] },
 { "name": "status", "label": "状态", "type": "enum",
   "values": ["non_compliant", "not_verifiable", "not_applicable", "compliant"] },
 { "name": "message", "label": "说明", "type": "text" },
 { "name": "elements", "label": "涉及元素", "type": "string" },
 { "name": "acknowledged", "label": "已接受", "type": "boolean" }]

// bom
[{ "name": "category", "label": "类别", "type": "string" },
 { "name": "item", "label": "项目", "type": "string" },
 { "name": "qty", "label": "数量", "type": "number" },
 { "name": "unit", "label": "单位", "type": "string" },
 { "name": "source_element", "label": "来源元素", "type": "string" }]

// operations
[{ "name": "seq", "label": "序号", "type": "integer" },
 { "name": "op", "label": "操作", "type": "string" },
 { "name": "target", "label": "对象", "type": "string" },
 { "name": "args", "label": "参数", "type": "text" },
 { "name": "created_at", "label": "时间", "type": "datetime" }]
```

> 系统模板 `interior-plan` 自带 `services.json` 和 `auto_grant_capabilities`：用 `app_create_from_template(..., source="system")` 新建 App 时，平台会自动创建 `geometry` 服务并授予模板能力（含 `external.write`），不需要用户手配。只有旧 App 或自定义模板才需要 owner/admin 在应用详情补。

## 2. 批量导入优先

初次录入/整表重构**不要逐行 `app_append_row`**：

1. 在 workspace 生成 CSV，例如 `generated/plan_main.csv`，列 `element_id,kind,name,payload,source,status`；
2. `app_import_rows(app_id, path="generated/plan_main.csv", table="main", mode="replace")`；
3. `rooms` / `diagnostics` / `bom` 同理；导入前可 `dry_run=true` 看行数。

CSV 的 `payload` 是 JSON 字符串，按 CSV 规则转义。一次 20–100 行，比逐行调用快一个数量级。少量单行改动才用 `app_append_row` / `app_update_row` / `app_delete_row`；后者必须传完整行和 `expected_version`，否则缺列会被清空。

每轮改动后，往 `operations` 表追加一行（`seq` 递增、`op` 操作名、`target` element_id、`args` JSON），用于回退和追溯。

## 3. 页面校验服务（与对话工具分开）

页面上的「校验」用 `APP.service("geometry").invoke(...)`，走 **extension `/invoke`**。系统模板会自动声明；旧 App 的声明必须是：

- 名称 `geometry`；
- `provider=extension`、`mode=write`；
- `base_url=http://127.0.0.1:8848`（REST 内核，不是 8849 的 MCP）；
- `write_tools` 至少 `check_drawing`（POST `/check_drawing`）、`takeoff`（POST `/takeoff`）、`apply_ops`（POST `/ops`）；
- `cache_ttl_seconds=0`、`idempotency_required=true`、`allow_private_network=true`（仅管理员可开）；
- `public_live=false`；页面校验要在登录态/可编辑入口使用，公开链接只读。

对话里的 `geometry_*` 工具走 `custom-mcp` 连接器（8849）。**custom-mcp 不能当页面服务**；用 `provider=connector` 调 `/invoke` 会报 `APP_SOURCE_INVALID`。页面服务名是 `geometry`（旧模板的 `cad` 已停用）。

页面读取辅助表还要求这些表对当前入口可见；如果用户报「读不到 rooms / diagnostics / bom」，在应用详情把对应表设为公开/成员可见，或改用登录态入口。

8848/8849 的链路区分和一次探活步骤见 `.octop/skills/geometry-connector-check/SKILL.md`；先判断是 MCP 工具缺失还是页面服务配置错误，不要读源码。

## 4. 校验与回写

组装 IR（`main` 按 `kind` 归类成 `walls` / `openings` / `furniture`，加上 `rooms`），调内核：

```text
check_drawing(ir, changed_ids=["W-005", "F-001"])
```

`changed_ids` 只在增量时传：第一次校验不传，之后只传这轮改动过的元素 id。全量重跑很贵，会把已解决的旧问题又翻出来。

拿到 `diagnostics` 后，**先清空再写回 `diagnostics` 表**，页面才会高亮：

```text
app_read_data(app_id, table="diagnostics", limit=500)
app_delete_row(...) × N
app_append_row(app_id, table="diagnostics", row={rule_id, severity, status, message, elements, acknowledged=false}) × M
```

`elements` 写成逗号分隔的 element_id 串（`"W-005,F-001"`）。

算量用 `takeoff(ir)`，结果写进 `rooms`（房间面积）和 `bom`（`source_element` 写清来自哪个元素）。**数量和面积只来自内核输出，不要自己估。**

## 5. 修复流程

1. 组装当前 IR；
2. `apply_ops(ir, ops)` 拿新 IR 和 `rejected`（有 rejected 就修操作）；
3. 写回 `main`：少量单行用 update/delete/append；整表/大量改动用 CSV + `app_import_rows(mode="replace")`；
4. `check_drawing(新IR, changed_ids=这轮改过的元素)` 增量复检；
5. 没有新问题就更新 `rooms` / `bom`。

用户明确接受某条 blocking 时，把该诊断 `acknowledged=true`，并在交付清单记「用户已接受：<规则>（原因）」。不要偷偷改规则阈值。

## 6. 交付与导出

交付固定三段（见 SOUL.md）：已校验 / 我的假设 / 待专业确认；再附工程量摘要和量级造价参考。

用户要图纸：**应用详情 → 「更多」→ 导出图纸**，选 DXF 或 DWG。DXF 任何部署都能用；DWG 需要运维安装 ODA File Converter 并设置 `OCTOP_ODA_CONVERTER`。你不需要自己生成文件；检查图层可调 `export_drawing` 拿 DXF 文本。

## 7. 排障

| 现象 | 多半是 |
|---|---|
| 页面「校验」报服务未配置/数据源无效 | 服务不是 `extension` + `mode=write`，或没开 `external.write`；服务名必须是 `geometry` |
| 页面「读不到 rooms/diagnostics/bom」 | 辅助表为空或 `public_visible=false`；导入数据并设置可见性 |
| 平面图空白 | `main` 没有 `kind=wall`，或 payload 不是合法 JSON |
| 诊断高亮不生效 | `diagnostics.elements` 没写 element_id，或与 main 对不上 |
| 内核工具调不通 | custom-mcp 没配/地址不对（默认 `http://127.0.0.1:8849/mcp`） |
| `apply_ops` 返回 rejected | `add` 要 `element`，`update` 要 `patch`，`move` 要 `dx`/`dy` |
| 房间面积是 0 | 没跑 `takeoff`，或 `rooms` 没写回 |
