/**
 * Security regression for the MiniApp host boundary.
 *
 * Covers the three rules the WebView spike made mandatory:
 *   1. every page->RN message is shape-validated (nativeBridge is reachable
 *      from the sandboxed iframe, so the wrapper is not the only sender);
 *   2. write methods are denied for `view` permission and for missing
 *      capabilities before any HTTP call leaves the device;
 *   3. the wrapper iframe keeps `sandbox="allow-scripts"` (never
 *      `allow-same-origin`), and documents with embedded frames are refused.
 *
 * Run via `npm test` (bundled with the dashboard's esbuild).
 */

import test from "node:test";
import assert from "node:assert/strict";

import type { HttpClient } from "../src/core/api/http";
import { handleBridgeRequest } from "../src/miniapp/hostBridge";
import { MAX_MESSAGE_CHARS, parseHostMessage } from "../src/miniapp/protocol";
import {
  effectiveCapabilities,
  isMethodAllowed,
  LEGACY_CAPABILITIES,
} from "../src/miniapp/vendor/capabilities";
import { buildWrapperDocRn } from "../src/miniapp/vendor/wrapperRn";
import { buildSrcDoc, hasEmbeddedFrame } from "../src/miniapp/vendor/sdk";
import type { AppDetail } from "../src/miniapp/types";

class MockHttp {
  calls: { method: string; path: string; body?: unknown }[] = [];

  async get(path: string): Promise<any> {
    this.calls.push({ method: "GET", path });
    return { rows: [] };
  }
  async post(path: string, body: unknown): Promise<any> {
    this.calls.push({ method: "POST", path, body });
    return {};
  }
  async patch(path: string, body: unknown): Promise<any> {
    this.calls.push({ method: "PATCH", path, body });
    return {};
  }
  async delete(path: string): Promise<any> {
    this.calls.push({ method: "DELETE", path });
    return {};
  }
  async postForm(path: string): Promise<any> {
    this.calls.push({ method: "POSTFORM", path });
    return {};
  }
  async requestRaw(): Promise<any> {
    throw new Error("requestRaw not expected in these tests");
  }
}

const http = () => new MockHttp() as unknown as MockHttp & HttpClient;

const baseDetail: AppDetail = {
  app_id: "app_TEST",
  name: "test",
  description: "",
  agent_id: "agent-1",
  agent_name: "Agent",
  agent_owner_user_id: null,
  owner_user_id: 1,
  owner_username: "owner",
  permission: "edit_data",
  row_count: 0,
  has_preview: false,
  capabilities: ["data.read", "data.write", "asset.write"],
  updated_at: 0,
  columns: [],
  tables: [],
  media_paths: [],
};

const detailWith = (over: Partial<AppDetail>): AppDetail => ({
  ...baseDetail,
  ...over,
});

const WRITE_CALLS = [
  { method: "append", params: { row: { title: "x" } } },
  { method: "update", params: { rowId: "r1", row: { title: "x" } } },
  { method: "remove", params: { rowId: "r1" } },
  {
    method: "upload",
    params: { fileName: "a.jpg", bytes: { __octop_bytes__: "AAAA" } },
  },
];

// ---------------------------------------------------------------------------
// 1. Page -> RN message validation
// ---------------------------------------------------------------------------

test("protocol: rejects non-JSON, non-object, and oversized payloads", () => {
  assert.equal(parseHostMessage(undefined), null);
  assert.equal(parseHostMessage(42), null);
  assert.equal(parseHostMessage("not json"), null);
  assert.equal(parseHostMessage("null"), null);
  assert.equal(parseHostMessage("[]"), null);
  assert.equal(parseHostMessage("42"), null);
  assert.equal(
    parseHostMessage("x".repeat(MAX_MESSAGE_CHARS + 1)),
    null,
    "oversized frame must be dropped",
  );
});

test("protocol: messages from other sources are ignored", () => {
  assert.equal(
    parseHostMessage(JSON.stringify({ source: "octop-host", type: "ready" })),
    null,
  );
  assert.equal(
    parseHostMessage(JSON.stringify({ type: "request", id: 1, method: "me" })),
    null,
  );
});

test("protocol: requests need a numeric id and a non-empty method", () => {
  const bad = [
    { source: "octop-app", type: "request", method: "rows" },
    { source: "octop-app", type: "request", id: "1", method: "rows" },
    { source: "octop-app", type: "request", id: 1, method: "" },
    { source: "octop-app", type: "request", id: 1 },
    { source: "octop-app", type: 42, id: 1, method: "rows" },
  ];
  for (const payload of bad) {
    assert.equal(parseHostMessage(JSON.stringify(payload)), null);
  }
});

test("protocol: valid request is parsed; non-object params become {}", () => {
  const message = parseHostMessage(
    JSON.stringify({
      source: "octop-app",
      type: "request",
      id: 7,
      method: "rows",
      params: ["array"],
    }),
  );
  assert.deepEqual(message, {
    kind: "request",
    id: 7,
    method: "rows",
    params: {},
  });

  const withParams = parseHostMessage(
    JSON.stringify({
      source: "octop-app",
      type: "request",
      id: 8,
      method: "append",
      params: { row: { a: 1 } },
    }),
  );
  assert.deepEqual(withParams, {
    kind: "request",
    id: 8,
    method: "append",
    params: { row: { a: 1 } },
  });
});

test("protocol: console and violation envelopes keep string fields only", () => {
  assert.deepEqual(
    parseHostMessage(
      JSON.stringify({
        source: "octop-app",
        type: "console",
        level: 3,
        text: { evil: true },
      }),
    ),
    { kind: "console", level: "log", text: "" },
  );
  assert.deepEqual(
    parseHostMessage(
      JSON.stringify({ source: "octop-app", type: "violation", kind: 9 }),
    ),
    {
      kind: "violation",
      violationKind: "csp_violation",
      directive: "",
      blockedURI: "",
    },
  );
  assert.deepEqual(
    parseHostMessage(
      JSON.stringify({ source: "octop-app-host", type: "escaped" }),
    ),
    { kind: "host", type: "escaped" },
  );
});

// ---------------------------------------------------------------------------
// 2. Bridge permission / capability enforcement
// ---------------------------------------------------------------------------

test("bridge: a view user cannot write, even with declared capabilities", async () => {
  for (const { method, params } of WRITE_CALLS) {
    const client = http();
    await assert.rejects(
      handleBridgeRequest({
        httpClient: client,
        detail: detailWith({ permission: "view" }),
        method,
        params,
      }),
      /permission denied/,
      `${method} must be denied for view`,
    );
    assert.equal(
      client.calls.length,
      0,
      `${method} must not reach the network for view`,
    );
  }
});

test("bridge: a view user can still read", async () => {
  const client = http();
  await handleBridgeRequest({
    httpClient: client,
    detail: detailWith({ permission: "view" }),
    method: "rows",
    params: { limit: 10 },
  });
  assert.equal(client.calls.length, 1);
  assert.equal(client.calls[0].method, "GET");
  assert.match(client.calls[0].path, /^\/api\/apps\/app_TEST\/rows\?/);
});

test("bridge: undeclared capabilities are denied before HTTP", async () => {
  const client = http();
  await assert.rejects(
    handleBridgeRequest({
      httpClient: client,
      detail: detailWith({ capabilities: ["data.read"] }),
      method: "append",
      params: { row: {} },
    }),
    /capability not declared/,
  );
  assert.equal(client.calls.length, 0);
});

test("bridge: legacy manifests never gain upload or AI-task rights", () => {
  // Missing capability manifest -> frozen R1 set. Adding a capability later
  // must not silently open it for old apps.
  assert.equal(effectiveCapabilities(undefined), LEGACY_CAPABILITIES);
  assert.ok(!isMethodAllowed("upload", undefined));
  assert.ok(!isMethodAllowed("runTask", undefined));
  assert.ok(!isMethodAllowed("service", undefined));
  assert.ok(isMethodAllowed("rows", undefined));
  assert.ok(isMethodAllowed("me", []));
});

test("bridge: an edit user with data.write reaches the rows endpoint", async () => {
  const client = http();
  await handleBridgeRequest({
    httpClient: client,
    detail: detailWith({ permission: "edit_data" }),
    method: "append",
    params: { row: { title: "x" } },
  });
  assert.deepEqual(client.calls, [
    {
      method: "POST",
      path: "/api/apps/app_TEST/rows",
      body: { row: { title: "x" }, table: "main" },
    },
  ]);
});

test("bridge: AI tasks require ai.agent_task", async () => {
  const denied = http();
  await assert.rejects(
    handleBridgeRequest({
      httpClient: denied,
      detail: detailWith({ capabilities: ["data.read", "data.write"] }),
      method: "runTask",
      params: { taskType: "pre_review", rowId: "r1" },
    }),
    /capability not declared/,
  );
  assert.equal(denied.calls.length, 0);

  const allowed = http();
  await handleBridgeRequest({
    httpClient: allowed,
    detail: detailWith({ capabilities: ["ai.agent_task"] }),
    method: "runTask",
    params: { taskType: "pre_review", rowId: "r1" },
  });
  assert.equal(allowed.calls.length, 1);
  assert.equal(allowed.calls[0].method, "POST");
  assert.equal(allowed.calls[0].path, "/api/apps/app_TEST/tasks");
});

test("bridge: generate requires ai.generate and calls the app endpoint", async () => {
  const denied = http();
  await assert.rejects(
    handleBridgeRequest({
      httpClient: denied,
      detail: detailWith({ capabilities: ["data.read"] }),
      method: "generate",
      params: { prompt: "hi" },
    }),
    /capability not declared/,
  );
  assert.equal(denied.calls.length, 0);

  const allowed = http();
  await handleBridgeRequest({
    httpClient: allowed,
    // A view user may still spend the owner's model quota, matching the
    // server's Action.AI rule.
    detail: detailWith({ permission: "view", capabilities: ["ai.generate"] }),
    method: "generate",
    params: { prompt: "  summarize  ", system: "brief" },
  });
  assert.deepEqual(allowed.calls, [
    {
      method: "POST",
      path: "/api/apps/app_TEST/generate",
      body: { prompt: "summarize", system: "brief" },
    },
  ]);
});

test("bridge: methods the host does not implement stay unsupported", async () => {
  const client = http();
  await assert.rejects(
    handleBridgeRequest({
      httpClient: client,
      detail: detailWith({ capabilities: ["game.launch"] }),
      method: "launchGame",
      params: {},
    }),
    /unsupported method/,
  );
  assert.equal(client.calls.length, 0);
});

test("bridge: me is always allowed and leaks only the page's own grants", async () => {
  const result = await handleBridgeRequest({
    httpClient: http(),
    detail: detailWith({ permission: "view", capabilities: ["data.read"] }),
    method: "me",
    params: {},
  });
  assert.deepEqual(result, {
    permission: "view",
    capabilities: ["data.read"],
  });
});

// ---------------------------------------------------------------------------
// 3. Wrapper / app-document invariants
// ---------------------------------------------------------------------------

test("wrapper: the app iframe keeps opaque-origin sandboxing", () => {
  const doc = buildWrapperDocRn("<html><body>hi</body></html>");
  assert.ok(
    doc.includes('setAttribute("sandbox", "allow-scripts")'),
    "sandbox must be exactly allow-scripts",
  );
  assert.ok(
    !doc.includes("allow-same-origin"),
    "allow-same-origin must never appear",
  );
  assert.ok(!doc.includes("allow-forms"));
  assert.ok(!doc.includes("allow-popups"));
});

test("wrapper: uploads above the bridge guard are refused by the wrapper", () => {
  const doc = buildWrapperDocRn("<html></html>");
  assert.ok(doc.includes("uploadTooLarge"));
  assert.ok(doc.includes("3 * 1024 * 1024"));
  assert.ok(doc.includes("图片太大，请压缩后再上传"));
});

test("app document: embedded frames are refused, freeze + CSP are injected", () => {
  assert.ok(hasEmbeddedFrame('<div><iframe src="x"></iframe></div>'));
  assert.equal(hasEmbeddedFrame("<div>plain</div>"), false);

  const blocked = buildSrcDoc('<html><body><iframe src="evil"></iframe></body></html>');
  assert.ok(blocked.includes("cannot be displayed"));
  assert.ok(!blocked.includes("<iframe"));

  const normal = buildSrcDoc("<html><body>ok</body></html>");
  assert.ok(normal.includes("RTCPeerConnection"));
  assert.ok(normal.includes('http-equiv="Content-Security-Policy"'));
  assert.ok(normal.includes("window.octopApp"));
});
