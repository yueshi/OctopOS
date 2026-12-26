/**
 * MiniApp host bridge parity: tables / schema freshness, aggregate, batch edits.
 *
 * Run via `npm test` (bundled with the dashboard's esbuild; expo-file-system
 * is aliased to the local test stub).
 */

import test from "node:test";
import assert from "node:assert/strict";

import type { HttpClient } from "../src/core/api/http";
import type { AppDetail, AppTableSummary } from "../src/miniapp/types";
import { handleBridgeRequest } from "../src/miniapp/hostBridge";

class FakeHttp {
  getCalls: string[] = [];
  patchCalls: { path: string; body: unknown }[] = [];
  tables: AppTableSummary[] = [];
  failPatch = new Set<string>();

  async get<T>(path: string): Promise<T> {
    this.getCalls.push(path);
    if (path.endsWith("/tables")) {
      return { tables: this.tables } as T;
    }
    if (path.includes("/aggregate?")) {
      return { groups: [] } as T;
    }
    throw new Error(`unexpected get ${path}`);
  }

  async patch<T>(path: string, body?: unknown): Promise<T> {
    this.patchCalls.push({ path, body });
    if (this.failPatch.has(path)) {
      throw new Error("boom");
    }
    return { ok: true } as T;
  }
}

function makeDetail(overrides: Partial<AppDetail> = {}): AppDetail {
  return {
    app_id: "app_1",
    name: "Test app",
    description: "",
    agent_id: "agent_1",
    agent_name: "Expert",
    agent_owner_user_id: 1,
    owner_user_id: 1,
    owner_username: "me",
    permission: "edit_data",
    row_count: 1,
    has_preview: false,
    capabilities: ["data.read", "data.write"],
    updated_at: 0,
    columns: [{ name: "title" }],
    tables: [
      {
        table_key: "main",
        label: "Main",
        row_count: 1,
        is_main: true,
        columns: [{ name: "title" }],
      },
    ],
    media_paths: [],
    ...overrides,
  } as unknown as AppDetail;
}

function fake() {
  return new FakeHttp() as unknown as FakeHttp & HttpClient;
}

const freshTables: AppTableSummary[] = [
  {
    table_key: "main",
    label: "Main",
    row_count: 1,
    is_main: true,
    columns: [{ name: "title" }],
  },
  {
    table_key: "orders",
    label: "Orders",
    row_count: 3,
    is_main: false,
    columns: [{ name: "status" }, { name: "amount" }],
  },
];

test("bridge: tables uses fresh metadata and trims the payload", async () => {
  const http = fake();
  http.tables = freshTables;
  const result = await handleBridgeRequest({
    httpClient: http,
    detail: makeDetail(),
    method: "tables",
    params: {},
  });
  assert.deepEqual(result, {
    tables: [
      { table_key: "main", label: "Main", row_count: 1, is_main: true },
      { table_key: "orders", label: "Orders", row_count: 3, is_main: false },
    ],
  });
  assert.equal(http.getCalls[0], "/api/apps/app_1/tables");
});

test("bridge: schema reads non-main columns from fresh tables", async () => {
  const http = fake();
  http.tables = freshTables;
  const result = await handleBridgeRequest({
    httpClient: http,
    detail: makeDetail(),
    method: "schema",
    params: { table: "orders" },
  });
  assert.deepEqual(result, {
    table: "orders",
    columns: [{ name: "status" }, { name: "amount" }],
  });

  await assert.rejects(
    handleBridgeRequest({
      httpClient: http,
      detail: makeDetail(),
      method: "schema",
      params: { table: "missing" },
    }),
    /unknown table: missing/,
  );
});

test("bridge: aggregate maps table, grouping, filters and the limit cap", async () => {
  const http = fake();
  const result = await handleBridgeRequest({
    httpClient: http,
    detail: makeDetail(),
    method: "aggregate",
    params: {
      table: "orders",
      groupBy: "status",
      metric: "amount",
      agg: "sum",
      limit: 500,
      filters: { status: "paid", region: 3, ignored: true },
    },
  });
  assert.deepEqual(result, { groups: [] });
  const url = new URL("http://host" + http.getCalls[0]);
  assert.equal(url.pathname, "/api/apps/app_1/aggregate");
  assert.equal(url.searchParams.get("table"), "orders");
  assert.equal(url.searchParams.get("agg"), "sum");
  assert.equal(url.searchParams.get("limit"), "200");
  assert.equal(url.searchParams.get("group_by"), "status");
  assert.equal(url.searchParams.get("metric"), "amount");
  assert.deepEqual(url.searchParams.getAll("filter"), [
    "status=paid",
    "region=3",
  ]);
});

test("bridge: updateMany keeps partial failures", async () => {
  const http = fake();
  http.failPatch.add("/api/apps/app_1/rows/r2");
  const result = await handleBridgeRequest({
    httpClient: http,
    detail: makeDetail(),
    method: "updateMany",
    params: {
      rows: [
        { row_id: "r1", row: { title: "A" }, expected_version: 2 },
        { row_id: "r2", row: { title: "B" } },
      ],
    },
  });
  assert.deepEqual(result, {
    updated: 1,
    failed: 1,
    failures: [{ row_id: "r2", error: "boom" }],
  });
  assert.deepEqual(http.patchCalls, [
    {
      path: "/api/apps/app_1/rows/r1",
      body: { row: { title: "A" }, expected_version: 2 },
    },
    { path: "/api/apps/app_1/rows/r2", body: { row: { title: "B" } } },
  ]);
});

test("bridge: tables still needs data.read", async () => {
  await assert.rejects(
    handleBridgeRequest({
      httpClient: fake(),
      detail: makeDetail({ capabilities: [] }),
      method: "tables",
      params: {},
    }),
    /capability not declared/,
  );
});

test("bridge: updateMany is blocked for view permission", async () => {
  await assert.rejects(
    handleBridgeRequest({
      httpClient: fake(),
      detail: makeDetail({ permission: "view" }),
      method: "updateMany",
      params: { rows: [] },
    }),
    /permission denied/,
  );
});
