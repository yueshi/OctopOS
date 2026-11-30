---
name: plan-ir-contract
description: 装修方案 IR 的建模契约——主表元素类型、毫米与坐标系、门窗起点/合页、房间 polygon 与阳台半室外、家具目录 kind、嵌入/高度/阈值、水电点位、apply_ops。用于录几何、改图元、组装 IR，或排查"门窗/房间/家具为什么校验不对"。触发词：录几何、IR、门窗坐标、房间多边形、阳台、家具 kind、水电点位、apply_ops。
argument-hint: "<要录入或修改的户型/元素>"
---

# 方案 IR 契约

> 这张契约决定内核能不能算对。**判定权在内核**；本文件只规定"怎么把图纸翻译成内核读得懂的 IR"。

## 主表一行一个元素

```jsonc
{ "element_id": "W-001", "kind": "wall", "name": "南墙",
  "payload": "{\"x1\":0,\"y1\":0,\"x2\":3600,\"y2\":0,\"t\":120}",
  "source": "用户户型图", "status": "confirmed" }
```

- `kind`：`wall` / `opening` / `furniture` / `room` / `material` / `mep` / `setting`。
- `payload` 是 **JSON 字符串**，不是对象。
- `source` 必填：`用户户型图` / `用户口述` / `规范默认值` / `我的推断`。
- `status` 必填：用户确认过才写 `confirmed`；自己定的写 `assumption`；用户说了但没落到位置写 `tentative`。
- `element_id` 自己编并保持稳定：墙 `W-xxx`、门窗 `D-xxx`/`N-xxx`、家具 `F-xxx`、水电点位 `P-xxx`。诊断靠它回指图元。

## 单位与坐标系

毫米（整数），原点在户型左下角，**y 轴向上**，x 向右。墙用两个端点 + 厚度 `t`；家具用左下角 + 宽深 + 旋转角。

## 门窗：x,y 是洞口起点，不是中心

```jsonc
{ "element_id": "D-001", "kind": "opening", "name": "入户门",
  "payload": "{\"type\":\"door\",\"x\":1200,\"y\":0,\"width\":900,\"angle\":0,\"host\":\"W-001\"}",
  "source": "用户户型图", "status": "confirmed" }
```

- `x,y` 是**洞口起点**（`hinge=start` 那一端的墙中点）；`width` 沿 `angle` 方向延伸，另一端 = 起点 + width×方向。两端都必须落在宿主墙段内。
- `angle`：0° 沿 +x，逆时针为正；门在两墙之间时不要沿用旧示例的 90° 当"门朝南"。
- `hinge`：`start`（在 x,y 端）或 `end`（在另一端），默认 `start`；它决定门全开时把手在哪一侧。
- `type`：普通平开门可省略或写 `door`；推拉门写 `sliding_door`（不判门扇把手净空，只判洞口和通行）；窗写 `window`，可带 `h`、`sill`。
- `host` 写宿主墙 `W-xxx`；门窗高度可写 `h`（门 2100、窗 1800），窗面积按宽度 × 高度。
- 旧数据若用中心点，会报 `geometry.opening_not_in_wall` / `opening_past_wall_end`；先修起点，不要改规则。

## 房间：polygon，不要用旧 poly 当唯一格式

```jsonc
{ "element_id": "R-001", "kind": "room", "name": "主卧",
  "payload": "{\"name\":\"主卧\",\"kind\":\"bedroom\",\"polygon\":[[0,0],[3400,0],[3400,4000],[0,4000]]}",
  "source": "用户户型图", "status": "confirmed" }
```

- `rooms` 表和主表 `kind=room` 都支持 `polygon`，兼容旧键 `poly`；新数据一律写 `polygon`。
- 建议贴墙中线，门槛/门洞邻接判定才稳定。
- `kind=balcony`（或 `terrace` / `patio`，以及名称含"阳台/露台"）按**半室外**处理：面积照常计入，但不参与房间封闭、采光、通路净宽、家具占用率判定。不要把阳台多边形当普通房间，也不要因为"阳台没窗"误报。
- 房间面积只来自 `takeoff`；不要用多边形自己算面积。

## 家具与电器：kind 必须来自目录

`kind` 不是自由文本。内核目录（`src/octop/infra/design/catalog.py`）带类别、默认尺寸和语义标记；写错会报 `catalog.unknown_kind`。

- **床**：`bed_double` / `bed_single` / `bed_king` / `crib`
- **座具**：`sofa` / `armchair` / `chair` / `stool` / `bench`
- **桌**：`dining_table` / `coffee_table` / `desk` / `side_table`
- **储物**：`wardrobe` / `cabinet` / `bookshelf` / `shoe_cabinet` / `tv_stand` / `bedside_table`
- **厨房**：`kitchen_counter` / `sink` / `stove` / `hood` / `fridge` / `oven` / `dishwasher`
- **洗衣**：`washer` / `dryer`
- **洁具**：`toilet` / `basin` / `shower` / `bathtub`

```jsonc
{ "element_id": "F-001", "kind": "furniture", "name": "三人沙发",
  "payload": "{\"x\":400,\"y\":1600,\"w\":2000,\"d\":900,\"rot\":0,\"kind\":\"sofa\"}",
  "source": "默认布置", "status": "assumption" }
```

- 省略 `w` / `d` 时内核按目录补全；仍应显式写用户给的尺寸。
- 嵌入件（台面上的水槽/灶台、灶上的烟机）用 `host` 指向被嵌入件；被嵌入件允许与 host 重叠，净空按 host 算。不要把水槽挪出台面"避免重叠"。
- 高度 `h`：家具省略按目录；衣柜 2200、餐桌 750、椅面 450 等。高柜 ≥1800mm 会检查层高下能否立起。
- 门 `hinge`、座椅 `facing`（0 朝 +x，逆时针为正）能显式写就写；不写座椅取四面最好的一面，明显挤墙角仍会报。
- 旧别名 `closet`→`wardrobe`、`refrigerator`→`fridge`、`washing machine`→`washer` 会自动归一，新方案直接用标准名。

## 层高与项目口径

```jsonc
{ "element_id": "S-001", "kind": "setting", "name": "层高与口径",
  "payload": "{\"ceiling_height\":2600,\"thresholds\":{\"route.width_mm\":800,\"front_clearance.fridge\":1000}}",
  "source": "用户口述", "status": "confirmed" }
```

- 层高不写按 2800；用户说层高矮必须写 setting。
- `thresholds` 把地区/项目要求真正交给内核；可用键见 `interior-checks` 的"阈值覆盖"。
- 不要为了消诊断偷偷改阈值；改阈值必须有用户/项目依据，并在交付里注明。

## 水电点位

插座、开关、给水、排水、空调、燃气一律 `kind=mep` 的 `P-xxx`，不要当家具：

```jsonc
{ "element_id": "P-001", "kind": "mep", "name": "厨房给水",
  "payload": "{\"type\":\"water\",\"x\":3400,\"y\":700}",
  "source": "默认布置", "status": "assumption" }
```

用水电器（洗衣机、洗碗机、水槽、洁具）的给排水点要在 1500mm 内，否则报 `mep.wet_appliance_services`。

## apply_ops 的写法

内核无状态：`apply_ops(ir, ops)` 返回 `{ir, applied, rejected}`。操作四种：

- `add`：`{op:"add", kind:"wall|opening|furniture|…", element:{…}}`
- `update`：`{op:"update", id:"F-001", patch:{…}}`
- `move`：`{op:"move", id:"F-001", dx:100, dy:0}`
- `delete`：`{op:"delete", id:"F-001"}`

有 `rejected` 就是字段写错了，修好再来，不要硬写。改完先 `apply_ops`，再把新 IR 写回 `main` 表；写回方式见 `mini-app-delivery`。
