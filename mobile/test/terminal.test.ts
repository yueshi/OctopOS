import assert from "node:assert/strict";

import {
  isFatalCloseCode,
  newSessionId,
  parsePageFrame,
  parseServerFrame,
  reconnectDelayMs,
  terminalWsUrl,
} from "../src/terminal/protocol";

function test(name: string, fn: () => void): void {
  try {
    fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    console.error(`not ok - ${name}`);
    throw error;
  }
}

test("terminalWsUrl maps http to ws and keeps host + port", () => {
  assert.equal(
    terminalWsUrl("http://192.168.3.119:8088", "a/b", "tok+en", "sid 1"),
    "ws://192.168.3.119:8088/api/agents/a%2Fb/terminal/ws?token=tok%2Ben&session_id=sid%201",
  );
});

test("terminalWsUrl maps https to wss and drops paths", () => {
  assert.equal(
    terminalWsUrl("https://example.test/base", "agent", "t", "s"),
    "wss://example.test/api/agents/agent/terminal/ws?token=t&session_id=s",
  );
});

test("parseServerFrame accepts known fields and rejects junk", () => {
  assert.deepEqual(parseServerFrame('{"type":"output","data":"hi"}'), {
    type: "output",
    data: "hi",
    message: undefined,
    code: undefined,
  });
  assert.equal(parseServerFrame("not json"), null);
  assert.equal(parseServerFrame('{"data":"no-type"}'), null);
});

test("parsePageFrame requires the octop-terminal source", () => {
  assert.deepEqual(
    parsePageFrame('{"source":"octop-terminal","type":"closed","code":4003}'),
    {
      source: "octop-terminal",
      type: "closed",
      code: 4003,
      reason: undefined,
      message: undefined,
    },
  );
  assert.equal(
    parsePageFrame('{"source":"octop-app","type":"closed","code":4003}'),
    null,
  );
  assert.equal(
    parsePageFrame('{"source":"octop-terminal","type":"unknown"}'),
    null,
  );
});

test("fatal close codes do not retry; network drops do", () => {
  for (const code of [1011, 4001, 4003, 4029, 4033, 4404]) {
    assert.equal(isFatalCloseCode(code), true, `code ${code}`);
  }
  for (const code of [0, 1000, 1006]) {
    assert.equal(isFatalCloseCode(code), false, `code ${code}`);
  }
});

test("reconnect backoff is capped at 15s", () => {
  assert.equal(reconnectDelayMs(1), 1000);
  assert.equal(reconnectDelayMs(2), 2000);
  assert.equal(reconnectDelayMs(10), 15_000);
});

test("newSessionId is stable format and varies", () => {
  const a = newSessionId(1_000, () => 0.5);
  const b = newSessionId(1_000, () => 0.6);
  assert.match(a, /^m[0-9a-z]+$/);
  assert.notEqual(a, b);
});

console.log("terminal protocol tests passed");
