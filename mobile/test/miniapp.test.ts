/**
 * In-chat MiniApp opening helpers: `app_card` parsing and the open cache.
 *
 * Run via `npm test` (bundled with the dashboard's esbuild).
 */

import test from "node:test";
import assert from "node:assert/strict";

import { appCardFromPayload, parseAppCard } from "../src/miniapp/appCard";
import { annotateAppCards } from "../src/miniapp/chatCards";
import {
  applyToolResult,
  appendToolCall,
  parseToolResultFrame,
  type ChatTimelineItem,
} from "../src/core/chat/timeline";
import type { ChatTurn } from "../src/core/chat/turn-reducer";
import { isAppAccessLost } from "../src/miniapp/api";
import {
  APP_CACHE_TTL_MS,
  appCacheIsFresh,
  clearAppCache,
  deleteAppCache,
  readAppCache,
  writeAppCache,
} from "../src/miniapp/cache";
import type { AppDetail } from "../src/miniapp/types";

const cardPayload = {
  octop_ui: { renderer: "app_card", version: 1 },
  data: {
    app_id: "app_ABC",
    name: "读书记录",
    description: "记录想读、在读、读完的书",
    row_count: 12,
    has_html: true,
    has_preview: true,
  },
  text: "MiniApp 读书记录 (app_ABC)",
};

const detail = (appId: string): AppDetail => ({
  app_id: appId,
  name: appId,
  description: "",
  agent_id: "agent-1",
  agent_name: "Agent",
  agent_owner_user_id: null,
  owner_user_id: 1,
  owner_username: "owner",
  permission: "view",
  row_count: 0,
  has_preview: false,
  capabilities: [],
  updated_at: 0,
  columns: [],
  tables: [],
  media_paths: [],
});

test("app_card: parses the backend JSON string", () => {
  assert.deepEqual(parseAppCard(JSON.stringify(cardPayload)), {
    app_id: "app_ABC",
    name: "读书记录",
    description: "记录想读、在读、读完的书",
    row_count: 12,
    has_html: true,
    has_preview: true,
  });
});

test("app_card: accepts an already decoded payload", () => {
  const parsed = appCardFromPayload(cardPayload);
  assert.equal(parsed?.app_id, "app_ABC");
  assert.equal(parsed?.has_preview, true);
});

test("app_card: rejects non-card and malformed payloads", () => {
  assert.equal(parseAppCard(undefined), null);
  assert.equal(parseAppCard(""), null);
  assert.equal(parseAppCard("not json"), null);
  assert.equal(parseAppCard(JSON.stringify({ ok: true })), null);
  assert.equal(
    parseAppCard(
      JSON.stringify({
        octop_ui: { renderer: "chart" },
        data: { app_id: "app_ABC" },
      }),
    ),
    null,
  );
  assert.equal(
    parseAppCard(
      JSON.stringify({ octop_ui: { renderer: "app_card" }, data: {} }),
    ),
    null,
  );
});

test("tool_result frame: extracts the live ToolMessage payload", () => {
  const parsed = parseToolResultFrame({
    type: "tool_result",
    messages: [
      { type: "ai", content: "thinking…" },
      {
        type: "tool",
        name: "app_open",
        tool_call_id: "call_1",
        content: JSON.stringify(cardPayload),
      },
    ],
  });
  assert.equal(parsed.id, "call_1");
  assert.equal(parsed.name, "app_open");
  assert.equal(parseAppCard(String(parsed.output))?.app_id, "app_ABC");
});

test("tool_result frame: supports data-wrapped and legacy shapes", () => {
  const stored = parseToolResultFrame({
    type: "tool_result",
    messages: [
      {
        type: "tool",
        data: {
          content: "hello",
          tool_call_id: "call_2",
          name: "app_open",
        },
      },
    ],
  });
  assert.deepEqual(stored, {
    id: "call_2",
    name: "app_open",
    output: "hello",
  });
  assert.deepEqual(
    parseToolResultFrame({
      type: "tool_result",
      id: "call_3",
      name: "app_open",
      output: "raw",
    }),
    { id: "call_3", name: "app_open", output: "raw" },
  );
});

test("tool_result frame: joins multi-part text content", () => {
  const parsed = parseToolResultFrame({
    type: "tool_result",
    messages: [
      {
        type: "tool",
        tool_call_id: "call_4",
        content: [{ type: "text", text: "line 1" }, { type: "text", text: "line 2" }],
      },
    ],
  });
  assert.equal(parsed.output, "line 1\nline 2");
});

test("tool results: an unmatched call id still lands on the running tool", () => {
  let items = appendToolCall([], { index: 0, name: "app_open" });
  items = applyToolResult(items, {
    id: "call_missing",
    name: "app_open",
    output: "done",
  });
  assert.equal(
    (items[0] as Extract<(typeof items)[number], { kind: "tool" }>).result,
    "done",
  );
  // A second result for an already-finished tool must not overwrite it.
  const again = applyToolResult(items, {
    id: "call_missing_2",
    name: "app_open",
    output: "again",
  });
  assert.equal(again, items);
});

const cardResult = (
  appId: string,
  overrides: Record<string, unknown> = {},
): string =>
  JSON.stringify({
    octop_ui: { renderer: "app_card", version: 1 },
    data: { app_id: appId, name: appId, has_html: true, ...overrides },
  });

const toolItem = (
  index: number,
  rawName: string,
  result: string,
): ChatTimelineItem => ({
  kind: "tool",
  index,
  name: rawName,
  rawName,
  result,
});

const assistant = (id: string, items: ChatTimelineItem[]): ChatTurn => ({
  kind: "assistant",
  id,
  text: "",
  timeline: items,
});

const user = (id: string): ChatTurn => ({ kind: "user", id, text: "hi" });

test("chat cards: one per turn, the latest snapshot of the same app wins", () => {
  const turns = [
    user("u1"),
    assistant("a1", [
      toolItem(0, "app_open", cardResult("app_1", { row_count: 1 })),
      toolItem(1, "app_open", cardResult("app_1", { row_count: 2 })),
    ]),
  ];
  const presented = annotateAppCards(turns);
  const turn = presented[1];
  assert.equal(turn.kind, "assistant");
  assert.equal(turn.appCards?.get(0)?.row_count, 2);
  assert.equal(turn.appCards?.has(1), false);
});

test("chat cards: app_write_html folds when an explicit card exists", () => {
  const turns = [
    user("u1"),
    assistant("a1", [
      toolItem(0, "app_write_html", cardResult("app_1")),
      toolItem(1, "app_open", cardResult("app_1")),
    ]),
  ];
  const turn = annotateAppCards(turns)[1];
  assert.equal(turn.kind, "assistant");
  assert.equal(turn.appCards?.has(0), false);
  assert.equal(turn.appCards?.get(1)?.app_id, "app_1");
});

test("chat cards: a new user turn gets a fresh card", () => {
  const turns = [
    assistant("a1", [toolItem(0, "app_open", cardResult("app_1"))]),
    user("u1"),
    assistant("a2", [toolItem(0, "app_open", cardResult("app_1"))]),
  ];
  const presented = annotateAppCards(turns);
  assert.ok(presented[0].kind === "assistant" && presented[0].appCards?.get(0));
  assert.ok(presented[2].kind === "assistant" && presented[2].appCards?.get(0));
});

test("chat cards: only the first of different apps in one turn is shown", () => {
  const turns = [
    user("u1"),
    assistant("a1", [
      toolItem(0, "app_open", cardResult("app_1")),
      toolItem(1, "app_open", cardResult("app_2")),
    ]),
  ];
  const turn = annotateAppCards(turns)[1];
  assert.equal(turn.kind, "assistant");
  assert.equal(turn.appCards?.size, 1);
  assert.equal(turn.appCards?.get(0)?.app_id, "app_1");
});

test("chat cards: turns without cards keep their identity", () => {
  const plain = assistant("a1", [
    { kind: "tool", index: 0, name: "app_list", result: '{"ok":true}' },
  ]);
  assert.equal(annotateAppCards([plain])[0], plain);
});

test("app_card: falls back to the id when the name is missing", () => {
  const parsed = appCardFromPayload({
    octop_ui: { renderer: "app_card" },
    data: { app_id: "app_X" },
  });
  assert.equal(parsed?.name, "app_X");
  assert.equal(parsed?.has_html, undefined);
});

test("cache: freshness uses the TTL boundary", () => {
  clearAppCache();
  writeAppCache("app_1", { html: "<html></html>", at: 1_000 });
  const entry = readAppCache("app_1");
  assert.equal(appCacheIsFresh(entry, 1_000), true);
  assert.equal(appCacheIsFresh(entry, 1_000 + APP_CACHE_TTL_MS), true);
  assert.equal(appCacheIsFresh(entry, 1_000 + APP_CACHE_TTL_MS + 1), false);
  assert.equal(appCacheIsFresh(undefined, 0), false);
});

test("cache: a detail refresh does not extend the HTML TTL", () => {
  clearAppCache();
  writeAppCache("app_1", { html: "<html>a</html>", at: 1_000 });
  writeAppCache("app_1", { detail: detail("app_1"), at: 2_000 });
  const entry = readAppCache("app_1");
  assert.equal(entry?.detail?.app_id, "app_1");
  assert.equal(entry?.htmlAt, 1_000);
  assert.equal(appCacheIsFresh(entry, 1_000 + APP_CACHE_TTL_MS), true);
  assert.equal(appCacheIsFresh(entry, 1_000 + APP_CACHE_TTL_MS + 1), false);
});

test("cache: delete drops the entry", () => {
  clearAppCache();
  writeAppCache("app_1", { html: "page", at: 1 });
  deleteAppCache("app_1");
  assert.equal(readAppCache("app_1"), undefined);
});

test("access: 401/403/404 invalidate the cache; other failures do not", () => {
  assert.equal(isAppAccessLost({ status: 401 }), true);
  assert.equal(isAppAccessLost({ status: 403 }), true);
  assert.equal(isAppAccessLost({ status: 404 }), true);
  assert.equal(isAppAccessLost({ status: 500 }), false);
  assert.equal(isAppAccessLost(new Error("network")), false);
  assert.equal(isAppAccessLost(undefined), false);
});

test("cache: patches keep fields the caller did not supply", () => {
  clearAppCache();
  const page = detail("app_1");
  writeAppCache("app_1", { detail: page, html: "<html>a</html>", at: 1 });
  writeAppCache("app_1", { html: "<html>b</html>", at: 2 });
  const entry = readAppCache("app_1");
  assert.equal(entry?.detail?.app_id, "app_1");
  assert.equal(entry?.html, "<html>b</html>");
  assert.equal(entry?.at, 2);
});

test("cache: evicts the least recently used app", () => {
  clearAppCache();
  for (let i = 0; i < 8; i += 1) {
    writeAppCache(`app_${i}`, { html: `page-${i}`, at: i });
  }
  // Bump app_0 so app_1 becomes the oldest.
  readAppCache("app_0");
  writeAppCache("app_8", { html: "page-8", at: 8 });
  assert.equal(readAppCache("app_1"), undefined);
  assert.ok(readAppCache("app_0"));
  assert.ok(readAppCache("app_8"));
});
