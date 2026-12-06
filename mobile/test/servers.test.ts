/**
 * Multi-server history: parse / upsert / remove pure logic.
 *
 * Run via `npm run test:servers`.
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_SERVERS,
  parseServerList,
  removeAccount,
  removeServer,
  serializeServerList,
  upsertAccount,
  upsertServer,
  type SavedServer,
} from "../src/core/servers";

function server(url: string, now: number): SavedServer {
  return { url, lastUsed: now, accounts: [] };
}

test("parseServerList tolerates empty and garbage input", () => {
  assert.deepEqual(parseServerList(null), []);
  assert.deepEqual(parseServerList(""), []);
  assert.deepEqual(parseServerList("not json"), []);
  assert.deepEqual(parseServerList("{}"), []);
  assert.deepEqual(parseServerList('[{"url":1}]'), []);
});

test("serialize round-trips and drops invalid rows", () => {
  const raw = JSON.stringify([
    {
      url: "https://a.example",
      lastUsed: 2,
      accounts: [
        { userId: "7", username: "amy", displayName: "Amy", lastUsed: 2 },
        { broken: true },
      ],
    },
    "nope",
  ]);
  const parsed = parseServerList(raw);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].accounts.length, 1);
  assert.equal(parseServerList(serializeServerList(parsed)).length, 1);
});

test("upsertServer keeps accounts, moves to front, caps the list", () => {
  let list: SavedServer[] = [];
  for (let i = 0; i < MAX_SERVERS + 1; i += 1) {
    list = upsertServer(list, `https://s${i}.example`, undefined, i);
  }
  assert.equal(list.length, MAX_SERVERS);
  assert.equal(list[0].url, `https://s${MAX_SERVERS}.example`);

  list = upsertAccount(list, `https://s${MAX_SERVERS}.example`, {
    userId: "7",
    username: "amy",
  }, 100);
  list = upsertServer(list, `https://s${MAX_SERVERS}.example`, undefined, 101);
  assert.equal(list[0].accounts.length, 1);
});

test("upsertAccount dedupes by userId and moves the server to the front", () => {
  let list: SavedServer[] = [
    server("https://a.example", 2),
    server("https://b.example", 1),
  ];
  list = upsertAccount(
    list,
    "https://b.example",
    { userId: "7", username: "amy", displayName: "Amy" },
    10,
  );
  list = upsertAccount(
    list,
    "https://b.example",
    { userId: "7", username: "amy2" },
    11,
  );
  assert.equal(list[0].url, "https://b.example");
  assert.equal(list[0].accounts.length, 1);
  assert.equal(list[0].accounts[0].username, "amy2");
  assert.equal(list[0].accounts[0].displayName, "Amy");
});

test("upsertAccount ignores unknown servers", () => {
  const list = [server("https://a.example", 1)];
  assert.equal(
    upsertAccount(list, "https://x.example", { userId: "1", username: "u" }),
    list,
  );
});

test("removeAccount and removeServer", () => {
  let list: SavedServer[] = [server("https://a.example", 1)];
  list = upsertAccount(list, "https://a.example", {
    userId: "7",
    username: "amy",
  });
  list = upsertAccount(list, "https://a.example", {
    userId: "8",
    username: "bob",
  });
  assert.equal(removeAccount(list, "https://a.example", "7")[0].accounts.length, 1);
  assert.equal(removeAccount(list, "https://a.example", "7")[0].accounts[0].userId, "8");
  assert.equal(removeServer(list, "https://a.example").length, 0);
});
