# 几何内核运行态：一个服务，两种协议适配器

- 状态：Proposed（仅设计文档，尚未实施）
- 适用模块：`src/octop/infra/design/`
- 目标读者：几何内核、Agent 工具、MiniApp 平台维护者
- 最后更新：2026-12-02

## 1. 结论

几何内核**不是二选一**。正确的落法是：

> **一个内核进程 + 两个协议适配器：REST 8848 与 MCP 8849。**
>
> - 对话 Agent 走 MCP；
> - MiniApp 页面和服务端脚本走 REST；
> - 两者共享同一套核心逻辑、版本、健康检查和配置入口。

保留两个端口；不保留两套内核逻辑，也不保留两个独立进程。

## 2. 当前实现与问题

### 2.1 当前结构

| 组件 | 当前实现 | 说明 |
|---|---|---|
| REST | `src/octop/infra/design/server.py` | `ThreadingHTTPServer`，`check_drawing` / `takeoff` / `ops` |
| MCP | `src/octop/infra/design/mcp_server.py` | `FastMCP`，`check_drawing` / `takeoff` / `apply_ops` / `export_drawing` |
| CLI | `src/octop/infra/design/__main__.py` | `--mcp` 时跑 MCP，否则跑 REST，**一次只能选一个** |
| 启动脚本 | `/data/.octop/agents/QVKHGP/generated/start_geometry_kernel.sh` | `nohup` 分别拉起 8849 和 8848 两个进程 |
| 容器入口 | `/home/ubuntu/octop-entrypoint.sh` | 只等待 MCP `8849`，不检查 REST `/health` |
| 页面服务 | `interior-plan/services.json` | 自动声明 `geometry` extension，base_url `8848` |
| Agent 工具 | `geometry` custom-mcp + 专家默认 MCP | 走 `8849/mcp` |

### 2.2 具体问题

1. **两套业务逻辑**
   - `server.py` 里的 `_check_drawing` / `_takeoff` / `_ops` 与 `mcp_server.py` 的 tool 实现各自维护一份。
   - 目前逻辑基本一致，但未来规则、错误格式、字段变化很容易漂移。

2. **两个独立进程**
   - `start_geometry_kernel.sh` 分别启动 REST 和 MCP 两个 `python` 进程。
   - 两个进程可能在不同时间被重启，导致版本/规则不一致。
   - 日志分散为 `design-kernel-rest.log` 和 `design-kernel-mcp.log`。

3. **没有统一版本**
   - REST 的 `server_version` 是硬编码。
   - MCP 没有统一版本健康字段。
   - 无法从外部确认两个端口是否是同一版本。

4. **启动检查有误判**
   - `start_geometry_kernel.sh` 用 `curl http://127.0.0.1:8848/` 判断 REST 是否已启动。
   - HTTP 404 也会让 `curl` 返回 0，可能把“错误服务占用 8848”误判为“内核已启动”。
   - 应检查 `/health`，而不是根路径。

5. **容器只探活 MCP**
   - `octop-entrypoint.sh` 只等 `8849/mcp`；REST 8848 不可用时，页面「校验」会失败，但入口仍报告正常。

6. **配置面重复**
   - 用户/管理员需要分别理解：
     - 对话连接器 `geometry`（MCP 8849）
     - 应用服务 `geometry`（REST 8848）
   - 系统模板已自动创建 REST 服务，专家已默认绑定 MCP，但两个配置面仍独立存在。

## 3. 目标架构

```text
                    ┌──────────────────────────────┐
                    │  geometry kernel process     │
                    │                              │
对话 Agent ──MCP──▶ │  MCP adapter   :8849/mcp     │
                    │        │                     │
MiniApp 页面 ─REST─▶│  REST adapter  :8848         │──▶ service.py
                    │        │                     │     checks / takeoff
脚本/服务端 ─REST──▶│        └─────────────────────│     ops / export
                    │  KERNEL_VERSION / health     │
                    └──────────────────────────────┘
```

### 3.1 客户端分工

| 客户端 | 协议 | 用途 |
|---|---|---|
| 对话 Agent | MCP `8849/mcp` | 模型动态发现 `geometry_*` 工具、参数 schema、调用结果 |
| MiniApp 页面 | REST `8848` | `APP.service("geometry")`、write_tools 白名单、页面校验 |
| 服务端脚本 | REST `8848` | 自动化、导出、CI、运维验证 |
| 第三方 Agent | MCP | 标准工具协议 |

### 3.2 明确不允许

- 浏览器不直接访问 MCP；
- Agent 不直接访问 REST 内部地址；
- 不维护两个独立的几何内核；
- 不为了“统一”强行合并成一个端口。

## 4. 目标代码结构

```text
src/octop/infra/design/
  service.py        # 新增：共享业务层 + KERNEL_VERSION
  runtime.py        # 新增：--all 单进程启动
  server.py         # REST adapter，只做 HTTP 解析/响应
  mcp_server.py     # MCP adapter，只做 tool schema
  __main__.py       # 增加 --all，保留 --rest/--mcp 调试模式
  checks.py
  takeoff.py
  ops.py
  export.py
  ir.py
```

### 4.1 `service.py`

```python
KERNEL_VERSION = "1.0.0"

def check_payload(body: dict) -> dict: ...
def takeoff_payload(body: dict) -> dict: ...
def ops_payload(body: dict) -> dict: ...
def export_payload(body: dict) -> dict: ...
def health_payload() -> dict: ...
```

约束：

- 输入/输出都是 JSON 可序列化的 `dict`；
- REST 和 MCP 都只调用这一层；
- `parse_ir`、`check_drawing`、`takeoff`、`apply_ops`、`export` 只在 `service.py` 或 core 模块中被调用；
- `ValueError` 表示请求级错误：REST 映射 400，MCP 返回结构化错误；
- 不在 adapter 中重新实现规则。

`health_payload()` 建议返回：

```json
{
  "ok": true,
  "version": "1.0.0",
  "started_at": 1796180000,
  "rules": ["..."],
  "rest_port": 8848,
  "mcp_port": 8849,
  "pid": 1234
}
```

### 4.2 `runtime.py`

```python
def run_all(host: str, rest_port: int, mcp_port: int) -> None:
    """Run REST in a daemon thread and MCP in the main thread."""
```

- REST 使用 `ThreadingHTTPServer`；
- MCP 使用 `FastMCP(...).run(transport="streamable-http")`；
- 捕获 `SIGTERM`/`SIGINT`，关闭 REST；
- 记录 `kernel_started` / `kernel_stopped`；
- 单进程 PID 写入日志/健康响应。

### 4.3 CLI

```bash
python -m octop.infra.design --rest --host 127.0.0.1 --port 8848
python -m octop.infra.design --mcp --host 127.0.0.1 --mcp-port 8849
python -m octop.infra.design --all --host 127.0.0.1 --port 8848 --mcp-port 8849
```

- 生产默认 `--all`；
- `--rest` / `--mcp` 仅用于调试和故障隔离；
- 兼容现有 `python -m octop.infra.design`（默认 REST）或直接改为默认 `--all`，需在发布说明中写清。

## 5. 启动与健康检查

### 5.1 启动脚本

把脚本从 Agent 工作区移到镜像内：

```text
docker/start_geometry_kernel.sh
```

脚本只做：

1. 检查 `OCTOP_GEOMETRY_REST_PORT` / `OCTOP_GEOMETRY_MCP_PORT`；
2. 启动一个 `python -m octop.infra.design --all`；
3. 等待两个端点：
   - `curl -fsS http://127.0.0.1:8848/health`
   - `curl -sS -o /dev/null -w '%{http_code}' -H 'Accept: application/json, text/event-stream' http://127.0.0.1:8849/mcp` 返回非 `000`
4. 失败时输出明确日志并返回非零；不要用 `/` 判断 REST。

### 5.2 容器入口

`octop-entrypoint.sh` 改为：

```sh
KERNEL=/app/docker/start_geometry_kernel.sh
```

不再依赖 `/data/.octop/agents/QVKHGP/generated/start_geometry_kernel.sh`。

入口等待：

- REST `/health` 200；
- MCP `/mcp` 非 000；
- 读取 `/health.version` 记录到启动日志。

### 5.3 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `OCTOP_GEOMETRY_HOST` | `127.0.0.1` | 仅本机 |
| `OCTOP_GEOMETRY_REST_PORT` | `8848` | 页面 extension |
| `OCTOP_GEOMETRY_MCP_PORT` | `8849` | 对话 custom-mcp |
| `OCTOP_INTERIOR_KERNEL_TOKEN` | 空 | 可选 REST bearer token |

生产环境默认只绑定 `127.0.0.1`；页面服务通过 `allow_private_network` 访问本机。

## 6. 配置与自动装配

现有能力保留，不要求普通用户理解两种协议：

- `interior-plan/services.json` 自动声明 REST `geometry` 服务；
- 专家 Agent `default_mcp_servers=["geometry"]` 自动绑定 MCP；
- `geometry-connector-check` 技能检查两端口和版本；
- 系统模板创建时自动授予模板能力（已实现）。

后续可选优化：

- 增加 `system extension registry`，模板只写 `extension_id=interior-geometry`，平台解析 base_url/端口；
- 但这不应阻塞本次单进程改造。

## 7. 测试计划

### 7.1 契约测试

新增 `tests/integration/test_geometry_contract.py`：

1. 启动一个 `--all` 内核进程（ephemeral ports）；
2. 用同一份 golden IR 调用：
   - REST `/check_drawing` vs MCP `check_drawing`
   - REST `/takeoff` vs MCP `takeoff`
   - REST `/ops` vs MCP `apply_ops`
3. 断言输出完全一致；
4. 断言 `/health.version` 与 MCP server 版本一致。

如果 MCP 客户端在 CI 中过重，可先用 adapter 函数级契约测试；但发布前至少跑一次真实 MCP transport。

### 7.2 既有测试

```bash
uv run pytest tests/unit/design -q
uv run pytest tests/integration/test_interior_plan_page.py -q
uv run pytest tests/integration/test_interior_design_flow.py -q
```

### 7.3 运行验收

```bash
docker exec octop ps -ef | grep 'octop.infra.design'
curl -fsS http://127.0.0.1:8848/health
curl -sS -o /dev/null -w '%{http_code}' \
  -H 'Accept: application/json, text/event-stream' \
  http://127.0.0.1:8849/mcp
```

期望：

- 只有一个 `octop.infra.design` 进程；
- `/health` 返回 `ok/version/rules`；
- MCP 返回 400/406/200（非 000）；
- 页面「校验」和 Agent `geometry_check_drawing` 均正常。

## 8. 实施阶段

### Phase 0：文档与基线

- [x] 本设计文档
- [ ] 记录当前两进程/两日志/版本基线
- [ ] 确认生产回滚镜像

### Phase 1：共享业务层

- [ ] 新增 `service.py`，迁移 `_check_drawing/_takeoff/_ops/export`
- [ ] `server.py` 改为调用 `service.py`
- [ ] `mcp_server.py` 改为调用 `service.py`
- [ ] 加 `KERNEL_VERSION`
- [ ] 单元测试：payload 契约

### Phase 2：单进程 runtime

- [ ] 新增 `runtime.py`
- [ ] `__main__.py` 加 `--all`
- [ ] 保留 `--rest` / `--mcp`
- [ ] 验证 REST/MCP 同进程可同时访问
- [ ] 验证 SIGTERM 干净退出

### Phase 3：启动/健康

- [ ] 新增 `docker/start_geometry_kernel.sh`
- [ ] 删除对 QVKHGP 工作区脚本的依赖
- [ ] `octop-entrypoint.sh` 改用镜像内脚本
- [ ] REST 健康检查改为 `/health`
- [ ] 记录版本来启动日志

### Phase 4：契约测试

- [ ] `test_geometry_contract.py`
- [ ] CI 加入 MCP transport 快速用例
- [ ] 页面回归保持通过

### Phase 5：部署

- [ ] 构建镜像
- [ ] 回滚 tag
- [ ] 重启容器
- [ ] 验收单进程/双端点/页面/Agent
- [ ] 观察 24h 内存/端口/日志

### Phase 6（可选）：配置面收敛

- [ ] system extension registry
- [ ] 模板只声明 extension_id
- [ ] 统一管理员健康页

## 9. 风险与回滚

| 风险 | 处理 |
|---|---|
| 单进程崩溃导致 REST/MCP 同时不可用 | 当前容器有自动重启；后续可加 supervisor；短期接受 |
| 端口被错误服务占用 | 启动脚本检查 `/health` 的 `version`，不只检查端口 |
| MCP 版本字段缺失 | 先在 REST `/health` 提供版本；MCP 用 `kernel_info` tool 或 server metadata 补齐 |
| 现有 App/Agent 配置不需要改 | 端口/服务名保持不变 |
| 旧工作区脚本仍在 | 镜像内脚本优先；旧文件保留但不再被 entrypoint 引用 |
| 回滚 | 保留上一镜像 tag，重新 `docker compose up -d` |

## 10. 非目标

本次不做：

- 不合并 8848/8849 为一个端口；
- 不引入外部 MCP/REST 网关；
- 不改变 Agent 工具名、App 服务名、页面 SDK；
- 不改变几何内核规则或 IR 契约；
- 不引入外部队列或平台级 EventBus。

## 11. 完成定义

- 一个 `octop.infra.design` 进程同时服务 8848/8849；
- REST `/health` 返回统一版本与规则；
- MCP 与 REST 同 IR 结果一致；
- 页面校验和 Agent 工具均正常；
- 启动不再依赖 QVKHGP 工作区；
- 有契约测试、回滚 tag 和部署验收记录。
