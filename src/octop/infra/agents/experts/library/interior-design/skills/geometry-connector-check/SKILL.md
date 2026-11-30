---
name: geometry-connector-check
description: 装修专家在使用几何内核前、看不到 geometry_* 工具、对话超时或页面「校验」失败时，检查 geometry MCP 连接器（8849）与页面 extension 服务（8848）的链路。只做工具可见性和端口探活，不读源码、不长排查。触发词：geometry 连接器、内核工具、连接器检查、MCP 没加载、校验失败、8848、8849、超时。
argument-hint: "<当前现象：工具缺失 / 校验报错 / 超时>"
---

# geometry 连接器检查

> 装修专家依赖两条不同的链路。先把它们分开，别把页面服务问题当成 MCP 问题。

| 链路 | 地址 | 用途 | 失败表现 |
|---|---|---|---|
| 对话 MCP | `http://127.0.0.1:8849/mcp` | `geometry_check_drawing` / `takeoff` / `apply_ops` / `export_drawing` | 工具列表里没有 `geometry_*`，或调用超时 |
| 页面 extension | `http://127.0.0.1:8848` | 页面「校验」的 `APP.service("geometry")` | 页面报服务未配置、`APP_SOURCE_INVALID`、`external.write` 未开 |

## 检查顺序

1. **先看工具列表**：当前回合是否同时有 `geometry_check_drawing`、`geometry_takeoff`、`geometry_apply_ops`、`geometry_export_drawing`。
   - 4 个都在：MCP 已装载，不必探活，直接干活。
   - 一个都没有，且这是第一次几何任务：只说一句「内核工具正在装载，请再发一次」，**不要探活、不要读源码**。
2. 用户重发后仍然没有，或用户说调用超时：读本技能，按下面做**每个端点最多一次**探活，然后停下汇报。
3. 运行探活（`execute` 一次命令即可；不要循环、不要写脚本）：

```sh
curl -sS --max-time 3 -o /dev/null -w '8848=%{http_code}\n' http://127.0.0.1:8848/health
curl -sS --max-time 3 -o /dev/null -w '8849=%{http_code}\n' -H 'Accept: application/json, text/event-stream' http://127.0.0.1:8849/mcp
```

4. 解释结果：

| 结果 | 结论 | 下一步 |
|---|---|---|
| 8848=200，8849 非 000（400/405/406/200 都算） | 内核和 MCP 端口都在 | 工具仍缺失 → 连接器没有绑定到当前 Agent/用户；让用户在连接器里选择 `geometry`，或在新建对话的连接器里勾选；不要读源码 |
| 8848=200，8849=000 | REST 在、MCP 没起来 | 让管理员重启几何内核/容器入口脚本；不要用 `execute` 自己拉起长进程 |
| 8848=000，8849=000 | 内核未启动 | 让管理员启动几何内核；告诉用户当前无法校验 |
| 8848=000，8849 非 000 | MCP 在、REST 页面服务不在 | 页面「校验」不可用；对话工具可能可用；检查 8848 REST 进程/端口 |
| `curl` 本身不可用 | 环境异常 | 报告「无法探活」并停止，不要改用 Python/读源码替代 |

> `8849` 对普通 GET 返回 400/405/406 都是正常的——它表示 MCP 端口可达；不是故障。`000` 才是连接失败。

## 页面「校验」失败的单独检查

页面服务走 **8848 REST extension**，不是 8849 MCP：

1. 让用户打开**应用详情 → 服务**，确认名称为 `geometry`；
2. `provider=extension`、`mode=write`、`base_url=http://127.0.0.1:8848`；
3. `write_tools` 含 `check_drawing`、`takeoff`、`apply_ops`；
4. **能力清单**里勾上 `external.write`；
5. 辅助表 `rooms` / `diagnostics` / `bom` 为空或不可见时，页面会读不到；先导入数据并设置可见性。

这些都在 `skills/mini-app-delivery/SKILL.md` 的服务/排障章节，不需要动内核源码。

## 回复用户的话术

把结论放在最前面，例如：

> 连接器自检：对话 MCP 工具 0/4；8848=200、8849=400（端口可达）。说明内核在运行，但 `geometry` 没有绑定到这个对话。请在连接器里勾选 `geometry`，然后重发这次请求。

或者：

> 连接器自检：8848=200、8849=000。REST 在、MCP 没起来；这不是你的操作问题，需要管理员重启几何内核。

## 禁止

- 不要用 `execute` 读 `checks.py`、`catalog.py` 或平台数据库来"替代"连接器检查。
- 不要为一个连接器问题连续调用工具或跑长脚本；探活一次就停。
- 不要把 `8849` 的 400/405/406 当成故障，也不要把 `8848` 的页面服务当成 MCP。
- 不要在工具还没装载的第一回合就断言连接器坏了。
