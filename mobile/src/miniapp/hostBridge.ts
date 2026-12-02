import { File, Paths } from "expo-file-system";

import type { HttpClient } from "../core/api/http";
import { effectiveCapabilities, isMethodAllowed } from "./vendor/capabilities";
import type { AppDetail, AppTableSummary } from "./types";

/** Methods this host implements; everything else is explicitly unsupported. */
const IMPLEMENTED = new Set([
  "me",
  "schema",
  "tables",
  "rows",
  "aggregate",
  "append",
  "update",
  "updateMany",
  "remove",
  "upload",
  "asset",
  "service",
  "serviceImage",
  "generate",
  "runTask",
  "getTask",
  "cancelTask",
]);

const WRITE_METHODS = new Set([
  "append",
  "update",
  "updateMany",
  "remove",
  "upload",
]);

const MAX_ASSET_BYTES = 5 * 1024 * 1024;

const BASE64 =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const hasB = i + 1 < bytes.length;
    const hasC = i + 2 < bytes.length;
    const b = hasB ? bytes[i + 1] : 0;
    const c = hasC ? bytes[i + 2] : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += BASE64[(triple >> 18) & 63] + BASE64[(triple >> 12) & 63];
    out += hasB ? BASE64[(triple >> 6) & 63] : "=";
    out += hasC ? BASE64[triple & 63] : "=";
  }
  return out;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function base64ToBytes(text: string): Uint8Array {
  const clean = text.replace(/\s+/g, "");
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  const usable = clean.length - padding;
  const bytes = new Uint8Array(Math.floor((usable * 3) / 4));
  let out = 0;
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < usable; i += 1) {
    const code = clean.charCodeAt(i);
    let value = -1;
    if (code >= 65 && code <= 90) value = code - 65;
    else if (code >= 97 && code <= 122) value = code - 71;
    else if (code >= 48 && code <= 57) value = code + 4;
    else if (code === 43) value = 62;
    else if (code === 47) value = 63;
    if (value < 0) continue;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[out++] = (buffer >> bits) & 0xff;
    }
  }
  return bytes.subarray(0, out);
}

function uploadBytes(raw: unknown): Uint8Array | null {
  if (raw instanceof ArrayBuffer) {
    return new Uint8Array(raw);
  }
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  const record = asRecord(raw);
  const encoded = record.__octop_bytes__;
  if (typeof encoded === "string") {
    return base64ToBytes(encoded);
  }
  return null;
}

/**
 * Host side of the MiniApp bridge. Shapes mirror
 * `dashboard/src/components/MiniAppFrame/index.tsx` — the page depends on that
 * contract, not on the raw REST responses.
 */
export async function handleBridgeRequest({
  httpClient,
  detail,
  method,
  params,
}: {
  httpClient: HttpClient;
  detail: AppDetail;
  method: string;
  params: Record<string, unknown>;
}): Promise<unknown> {
  if (!IMPLEMENTED.has(method)) {
    throw new Error("unsupported method");
  }
  const capabilities = effectiveCapabilities(detail.capabilities);
  if (!isMethodAllowed(method, capabilities)) {
    throw new Error("capability not declared");
  }
  if (WRITE_METHODS.has(method) && detail.permission === "view") {
    throw new Error("permission denied");
  }

  const appPath = `/api/apps/${encodeURIComponent(detail.app_id)}`;

  // Fresh table metadata so tables added after the page opened are visible.
  // Fall back to the snapshot taken at open when the request fails.
  const fetchTables = async (): Promise<AppTableSummary[]> => {
    try {
      const response = await httpClient.get<{ tables?: AppTableSummary[] }>(
        `${appPath}/tables`,
      );
      return response.tables ?? [];
    } catch {
      return detail.tables ?? [];
    }
  };

  const updateRow = async (
    rowId: string,
    row: unknown,
    expectedVersion?: unknown,
  ) =>
    httpClient.patch<unknown>(`${appPath}/rows/${encodeURIComponent(rowId)}`, {
      row: asRecord(row),
      ...(typeof expectedVersion === "number"
        ? { expected_version: expectedVersion }
        : {}),
    });

  switch (method) {
    case "me":
      return { permission: detail.permission, capabilities };

    case "schema": {
      const tableKey =
        typeof params.table === "string" && params.table ? params.table : "main";
      const tables = await fetchTables();
      if (tableKey === "main") {
        const main =
          tables.find((item) => item.is_main) ??
          tables.find((item) => item.table_key === "main");
        return {
          table: "main",
          columns: main?.columns ?? detail.columns ?? [],
        };
      }
      const table = tables.find((item) => item.table_key === tableKey);
      if (!table) {
        throw new Error(`unknown table: ${tableKey}`);
      }
      return { table: tableKey, columns: table.columns ?? [] };
    }

    case "tables": {
      const tables = await fetchTables();
      return {
        tables: tables.map((table) => ({
          table_key: table.table_key,
          label: table.label,
          row_count: table.row_count,
          is_main: table.is_main,
        })),
      };
    }

    case "rows": {
      const query = new URLSearchParams();
      const limit = Number(params.limit);
      const offset = Number(params.offset);
      query.set(
        "limit",
        String(Number.isFinite(limit) && limit > 0 ? Math.min(limit, 500) : 200),
      );
      query.set(
        "offset",
        String(Number.isFinite(offset) && offset > 0 ? offset : 0),
      );
      query.set(
        "table",
        typeof params.table === "string" && params.table ? params.table : "main",
      );
      const filters = asRecord(params.filters);
      for (const [column, value] of Object.entries(filters)) {
        if (typeof value === "string" || typeof value === "number") {
          query.append("filter", `${column}=${value}`);
        }
      }
      if (typeof params.sort === "string" && params.sort) {
        query.set("sort", params.sort);
      }
      if (params.expandRefs === true) {
        query.set("expand_refs", "true");
      }
      return httpClient.get<unknown>(`${appPath}/rows?${query.toString()}`);
    }

    case "aggregate": {
      const query = new URLSearchParams();
      const table =
        typeof params.table === "string" && params.table ? params.table : "main";
      query.set("table", table);
      query.set(
        "agg",
        typeof params.agg === "string" && params.agg ? params.agg : "count",
      );
      const limit = Number(params.limit);
      query.set(
        "limit",
        String(
          Number.isFinite(limit) && limit > 0 ? Math.min(limit, 200) : 50,
        ),
      );
      if (typeof params.groupBy === "string" && params.groupBy) {
        query.set("group_by", params.groupBy);
      }
      if (typeof params.metric === "string" && params.metric) {
        query.set("metric", params.metric);
      }
      const filters = asRecord(params.filters);
      for (const [column, value] of Object.entries(filters)) {
        if (typeof value === "string" || typeof value === "number") {
          query.append("filter", `${column}=${value}`);
        }
      }
      return httpClient.get<unknown>(
        `${appPath}/aggregate?${query.toString()}`,
      );
    }

    case "append": {
      const row = asRecord(params.row);
      const table =
        typeof params.table === "string" && params.table ? params.table : "main";
      return httpClient.post<unknown>(`${appPath}/rows`, { row, table });
    }

    case "update": {
      const rowId =
        typeof params.rowId === "string" ? params.rowId.trim() : "";
      if (!rowId) {
        throw new Error("rowId required");
      }
      return updateRow(rowId, params.row, params.expectedVersion);
    }

    case "updateMany": {
      const items = Array.isArray(params.rows) ? params.rows : [];
      const failures: { row_id: string; error: string }[] = [];
      let updated = 0;
      for (const raw of items) {
        const item = asRecord(raw);
        const rowId = String(item.row_id ?? "").trim();
        if (!rowId) {
          failures.push({ row_id: rowId, error: "rowId required" });
          continue;
        }
        try {
          await updateRow(rowId, item.row, item.expected_version);
          updated += 1;
        } catch (err) {
          failures.push({
            row_id: rowId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      return { updated, failed: failures.length, failures };
    }

    case "remove": {
      const rowId =
        typeof params.rowId === "string" ? params.rowId.trim() : "";
      if (!rowId) {
        throw new Error("rowId required");
      }
      const expected =
        typeof params.expectedVersion === "number"
          ? `?expected_version=${params.expectedVersion}`
          : "";
      return httpClient.delete<unknown>(
        `${appPath}/rows/${encodeURIComponent(rowId)}${expected}`,
      );
    }

    case "upload": {
      const bytes = uploadBytes(params.bytes);
      if (!bytes || bytes.byteLength === 0) {
        throw new Error("upload requires file bytes");
      }
      if (bytes.byteLength > MAX_ASSET_BYTES) {
        throw new Error("file exceeds the 5 MB limit");
      }
      let safeName =
        typeof params.fileName === "string" && params.fileName
          ? params.fileName.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 100)
          : "upload.jpg";
      if (!/\.[a-z0-9]+$/i.test(safeName)) {
        safeName += ".jpg";
      }
      // RN's Blob cannot be built from an ArrayBuffer, and Expo's fetch rejects
      // React Native's { uri, name, type } descriptor. Use a real cache file
      // as the multipart part instead.
      const cacheName = `octop-upload-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 8)}-${safeName}`;
      const file = new File(Paths.cache, cacheName);
      await file.write(bytes);
      const form = new FormData();
      form.append("file", file, safeName);
      try {
        return await httpClient.postForm<unknown>(
          `${appPath}/assets?page=true`,
          form,
        );
      } finally {
        try {
          file.delete();
        } catch {
          // Cache cleanup is best-effort.
        }
      }
    }

    case "asset": {
      const name = typeof params.name === "string" ? params.name.trim() : "";
      if (!name) {
        throw new Error("asset name required");
      }
      const response = await httpClient.requestRaw(
        `${appPath}/assets/${encodeURIComponent(name)}`,
      );
      const mime =
        (response.headers.get("content-type") || "application/octet-stream")
          .split(";")[0]
          .trim() || "application/octet-stream";
      const buffer = await response.arrayBuffer();
      return {
        name,
        mime,
        data_url: `data:${mime};base64,${bytesToBase64(new Uint8Array(buffer))}`,
      };
    }

    case "service": {
      const name =
        typeof params.name === "string" ? params.name.trim() : "";
      const tool =
        typeof params.tool === "string" ? params.tool.trim() : "";
      if (!name || !tool) {
        throw new Error("service name and tool required");
      }
      const result = await httpClient.post<{ value: unknown }>(
        `${appPath}/services/${encodeURIComponent(name)}/call`,
        { tool, args: asRecord(params.args) },
      );
      return result.value;
    }

    case "serviceImage": {
      const name =
        typeof params.name === "string" ? params.name.trim() : "";
      const url = typeof params.url === "string" ? params.url.trim() : "";
      if (!name || !url) {
        throw new Error("service name and image url required");
      }
      const result = await httpClient.post<{ asset: string }>(
        `${appPath}/services/${encodeURIComponent(name)}/image`,
        { url },
      );
      return result.asset;
    }

    case "generate": {
      const prompt =
        typeof params.prompt === "string" ? params.prompt.trim() : "";
      if (!prompt) {
        throw new Error("prompt required");
      }
      // The model call is slower than a CRUD request; the page SDK gives up
      // at 30s, so do not abort underneath it with the 15s JSON default.
      return httpClient.post<unknown>(
        `${appPath}/generate`,
        {
          prompt,
          system: typeof params.system === "string" ? params.system : "",
        },
        { timeoutMs: 60_000 },
      );
    }

    case "runTask": {
      const taskType =
        typeof params.taskType === "string" ? params.taskType.trim() : "";
      const rowId = typeof params.rowId === "string" ? params.rowId.trim() : "";
      if (!taskType || !rowId) {
        throw new Error("taskType and rowId required");
      }
      return httpClient.post<unknown>(`${appPath}/tasks`, {
        task_type: taskType,
        table:
          typeof params.table === "string" && params.table
            ? params.table
            : "main",
        row_id: rowId,
        input: asRecord(params.input),
        idempotency_key:
          typeof params.idempotencyKey === "string"
            ? params.idempotencyKey
            : "",
      });
    }

    case "getTask": {
      const taskId =
        typeof params.taskId === "string" ? params.taskId.trim() : "";
      if (!taskId) {
        throw new Error("taskId required");
      }
      return httpClient.get<unknown>(
        `${appPath}/tasks/${encodeURIComponent(taskId)}`,
      );
    }

    case "cancelTask": {
      const taskId =
        typeof params.taskId === "string" ? params.taskId.trim() : "";
      if (!taskId) {
        throw new Error("taskId required");
      }
      return httpClient.post<unknown>(
        `${appPath}/tasks/${encodeURIComponent(taskId)}/cancel`,
      );
    }

    default:
      throw new Error("unsupported method");
  }
}
