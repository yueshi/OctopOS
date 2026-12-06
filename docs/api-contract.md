# Octop API Contract — 智总管移动端

> 冻结基准：本仓库 `feature/miniapp-ai-native` @ `52800c44`（2026-11-29）
> 上游参考：`jubaoliang/OctopBot` `docs/api-contract.md`（pin 到 Octop 1.0.3b4）
> 口径：只列移动端实际消费的端点。标 **stable** 的已由 S0 真机验证；
> 标 **preview** 的供 S1/S2 使用，形状以代码为准，冻结前需再复核。

---

## 1. 约定

- **Base URL**：用户配置的统一入口根地址，所有路径相对它。
- **认证**：`Authorization: Bearer <JWT>`。
- **错误信封**：`{"error":{"code","message","details?"}}`。
  未初始化实例返回 `503 {"setup_required": true}`，客户端提示"先在电脑上初始化"。
- **滑动续期**：剩余寿命 < 2/3 TTL 时，任意认证响应可带
  `X-Octop-Access-Token`；客户端替换本地 token。无 refresh 端点。
- **WebSocket 认证**：`?token=<JWT>`（见 B9，token 会进 access log）。
- **ID**：`user.id` 为整数；`agent_id` / `app_id` / `thread_id` 为字符串。
- **权限**：MiniApp 的 `permission` 为 `view` / `edit_data` / `edit_structure`。

---

## 2. 认证（stable，S0 已验证）

| Method | Path | 说明 |
|---|---|---|
| POST | `/api/auth/login` | 匿名。`{username,password,captcha_token?}` → `{access_token,token_type,expires_in,user}`；启用 MFA 时返回 `{mfa_required:true,mfa_token,methods,...}`（本版不支持，fork 默认无 MFA） |
| POST | `/api/auth/invite/redeem` | 匿名。`{code,username,password,display_name?,email?}` → 同 login 的 token payload，**不用再登录一次** |
| POST | `/api/auth/invite/validate` | 匿名。`{code}` → 邀请码状态 |
| GET | `/api/auth/me` | → `{id,username,role,display_name,locale,permissions,has_password,avatar_icon?,avatar_url?}` |
| POST | `/api/auth/logout` | 204（无状态 JWT，仅审计） |
| POST | `/api/auth/change-password` | `{old_password,new_password}` → 204，可能带新 token 头 |
| GET | `/api/auth/captcha` | `{provider,site_key?}`；默认 slider `requires_token=false` |

`user`：`{id, username, role, display_name, locale, permissions}`。

---

## 3. 专家（stable，S0 已验证）

| Method | Path | 说明 |
|---|---|---|
| GET | `/api/agents?scope=mine` | 当前用户可用的专家（own + shared）。`scope=all` 需要 `users` 权限 |
| GET | `/api/agents/{agent_id}` | 单个专家 |
| GET | `/api/agents/{agent_id}/chat/welcome` | 问候语 / 快捷提示（可选） |

`AgentSummary` 移动端字段：`agent_id, name, description, state, is_shared,
owner_username, unread_count, icon_name, icon_url, color, welcome_message`。

---

## 4. 会话（stable，S0 已验证）

| Method | Path | 说明 |
|---|---|---|
| POST | `/api/agents/{agent_id}/threads` | 新建会话 → `{thread_id, session_key}` |
| GET | `/api/agents/{agent_id}/threads?limit=50` | 会话列表 |
| GET | `/api/agents/{agent_id}/threads/{thread_id}/history?limit=25&cursor=` | 历史页：`{thread_id,messages[],has_more,next_cursor,turn_active,hitl_pending}` |
| PATCH | `…/threads/{thread_id}` | 标题 / pin 等 |
| DELETE | `…/threads/{thread_id}` | 删除；turn 进行中返回 409 |

`HistoryMessage`：`{id?, role:"user"|"assistant"|"tool", content:[block],
created_at?, status?:"error", error_code?}`。

---

## 5. 聊天 WebSocket（stable，S0 已验证）

```
WS /api/agents/{agent_id}/chat/ws?token=<JWT>
```

客户端帧：

| type | 字段 | 说明 |
|---|---|---|
| `subscribe` | `thread_id` | 连接后订阅会话；重连后需重发 |
| `user_turn` | `thread_id, text, messages?, attachments?` | 发送用户消息；附件必须走 `messages[].content` |
| `cancel` | `thread_id` | 停止当前回合 |
| `ping` | — | 心跳；服务端回 `pong` |

服务端帧（移动端消费）：

| type | 关键字段 | 说明 |
|---|---|---|
| `turn.started` | `turn_id, seq, phase, thread_id?` | 回合开始 |
| `token` | `content, thread_id?` | 正文增量；客户端缓冲后批量渲染 |
| `reasoning` | `content` | 思考增量（S5 展示） |
| `tool_call_chunk` | `name, args, index, display_name?, thread_id?` | 工具调用增量；同一 `index` 合并 |
| `tool_result` | `name, id, output, display_name?` | 工具结果（S0 只做摘要） |
| `user` | `content, message_id?, attachments?` | 服务端回显用户消息 |
| `usage` / `state_update` / `state_snapshot` | 可变 | 客户端忽略，不崩溃 |
| `done` | `duration_ms?, hitl_paused?, thread_id?` | 回合结束 |
| `turn.ended` | `turn_id, failed, hitl_paused?, thread_id?` | 终态 |
| `error` | `message, error_code?` | 回合错误 |
| `hitl_required` | `request.pending_id, ...` | 需要人工确认（S2+） |
| `pong` | — | 心跳响应 |
| 未知 type | — | 必须忽略（向前兼容） |

发送示例：

```json
{"type":"subscribe","thread_id":"thr_..."}
{"type":"user_turn","thread_id":"thr_...","text":"你好"}
{"type":"cancel","thread_id":"thr_..."}
```

---

## 6. MiniApp（preview，S1/S2 使用）

> 以下已存在并由设计核实；bridge 的**参数/返回形状**以
> `dashboard/src/components/MiniAppFrame/index.tsx` 的 handler 为准，不要按
> REST 原样交给页面。

| Method | Path | 说明 |
|---|---|---|
| GET | `/api/apps` | `{apps: AppSummary[]}`；own + shared + agent 托管 |
| GET | `/api/apps/{app_id}` | AppDetail：`columns,tables,permission,capabilities,media_paths` |
| GET | `/api/apps/{app_id}/html` | 单文件 HTML（`text/html`，响应头 `CSP: sandbox`） |
| GET | `/api/apps/{app_id}/preview` | agent 画的 SVG（需 JWT） |
| GET | `/api/apps/in-thread?agent_id=&thread_id=` | 整条会话提及的 MiniApp（最新优先） |
| GET | `/api/apps/{app_id}/rows` | 行数据（筛选/排序/分页） |
| POST | `/api/apps/{app_id}/rows` | 新增行 |
| PATCH | `/api/apps/{app_id}/rows/{row_id}` | 更新行 |
| DELETE | `/api/apps/{app_id}/rows/{row_id}` | 删除行 |
| GET | `/api/apps/{app_id}/aggregate` | 聚合 |
| POST | `/api/apps/{app_id}/assets?page=true` | 资产上传（5MB，`asset.write`） |
| GET | `/api/apps/{app_id}/assets` / `/{name}` | 资产列表 / 原始字节 |
| POST | `/api/apps/{app_id}/services/{name}/call` | 外部服务调用（`external.fetch`） |
| POST | `/api/apps/{app_id}/services/{name}/image` | 外部图片落资产 → `{asset}` |
| POST | `/api/apps/{app_id}/tasks` | 创建 AI 任务（`ai.agent_task`） |
| GET | `/api/apps/{app_id}/tasks` / `/{task_id}` | 任务列表 / 状态 |
| POST | `/api/apps/{app_id}/tasks/{task_id}/cancel` | 取消任务 |
| POST | `/api/apps/{app_id}/security-events` | CSP / 沙箱事件上报（服务端限流 + 脱敏） |

`AppSummary` 移动端字段：`app_id,name,description,agent_id,agent_name,
agent_owner_user_id,owner_user_id,owner_username,permission,row_count,
has_preview,capabilities,updated_at`。

**不在本版**：`service.invoke` / `service.upload*` / `service.mediaToken` /
`game.launch` / `events*` / `openExternal`。

---

## 7. 稳定性与兼容

| 范围 | 状态 |
|---|---|
| auth / agents / threads / chat WS | **stable**，S0 红米真机已验证 |
| apps 列表 / detail / html / preview / rows / assets | **preview**，S1/S2 冻结前复核 |
| tasks（runTask/getTask/cancelTask） | **stable**，S4 红米真机验证 |
| services / serviceImage / security-events | **preview**，S3 已实现，待更多应用覆盖 |
| 上游 OctopBot b4 契约 | 本 fork 基线 b8；S0 实测 login/agents/threads/WS 字段兼容。后续升级上游需重跑 S0 冒烟 |
| 改契约的原则 | 只增不改；未知字段/帧客户端必须忽略；破坏性变更需新版 App |

---

## 8. S0 冒烟记录（2026-11-29，红米 + 本地实例）

```
[auth] invite ok <username>
[experts] loaded 1
[chat] thread thr_...
[chat] status connecting → open
[chat] send <n chars>
[chat] frame turn.started
[chat] frame tool_call_chunk ×N
[chat] frame tool_result
[chat] frame done
[chat] frame turn.ended
```

结论：移动端所需的 auth / agents / threads / chat WS 契约与 fork 实现一致。

---

## 9. S1–S4 冒烟记录（2026-11-29，红米 + 本地实例）

- **S1**：`GET /api/apps` → 3 个应用；宫格/搜索/归属分栏/预览图正常。
- **S2**：reading-tracker → `me` / `schema` / `rows` / `append` 通过；手动录入回显。
- **S3**：`service`（豆瓣 search_books）/ `serviceImage` / `asset` 通过；封面转存显示。
  `update`/`remove`/`upload` 已实现，upload 需应用具备 `asset.write`（待专门用例）。
- **S4**：内容审核台 `pre_review` → `runTask` + `getTask` ×3 → `tsk_61AN85837GB85PEZ`
  `succeeded`（verdict=approve），页面回填 AI 三列。
