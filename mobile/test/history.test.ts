/**
 * Persisted history → grouped turns, plus page/refresh merging.
 *
 * Run via `npm run test:history`.
 */

import test from "node:test";
import assert from "node:assert/strict";

import type { HistoryMessage } from "../src/core/api/types";
import {
  answerText,
  mergeHistoryTurns,
  mergeRefreshedHistory,
  prependTurns,
  turnsFromHistory,
} from "../src/core/chat/history";

const text = (value: string) => ({ type: "text" as const, text: value });
const thinking = (value: string) => ({
  type: "thinking" as const,
  thinking: value,
});
const toolUse = (id: string, name: string) => ({
  type: "tool_use" as const,
  id,
  name,
  input: {},
});
const toolResult = (id: string, name: string, output: unknown) => ({
  type: "tool_result" as const,
  id,
  name,
  output,
});

function user(id: string, value: string): HistoryMessage {
  return { id, role: "user", content: [text(value)] };
}

function assistant(
  id: string,
  content: HistoryMessage["content"],
  extra: Partial<HistoryMessage> = {},
): HistoryMessage {
  return { id, role: "assistant", content, ...extra };
}

test("one ReAct round becomes a single assistant turn", () => {
  const turns = turnsFromHistory(
    [
      user("u1", "hi"),
      assistant("a1", [thinking("plan"), toolUse("t1", "search")]),
      {
        role: "tool",
        id: "tr1",
        content: [toolResult("t1", "search", "found")],
      },
      assistant("a2", [thinking("more"), text("final answer")]),
    ],
    "agent",
  );
  assert.equal(turns.length, 2);
  const reply = turns[1];
  assert.equal(reply.kind, "assistant");
  if (reply.kind !== "assistant") {
    return;
  }
  assert.equal(answerText(reply), "final answer");
  assert.equal(reply.serverId, "a2");
  assert.equal(reply.id, "hist:a:a2");
  const timeline = reply.timeline ?? [];
  assert.equal(timeline.filter((item) => item.kind === "thinking").length, 2);
  const tool = timeline.find((item) => item.kind === "tool");
  assert.equal(tool?.kind === "tool" ? tool.result : undefined, "found");
});

test("two user rounds stay separate", () => {
  const turns = turnsFromHistory(
    [
      user("u1", "one"),
      assistant("a1", [text("first reply")]),
      user("u2", "two"),
      assistant("a2", [text("second reply")]),
    ],
    "agent",
  );
  assert.equal(turns.length, 4);
  assert.deepEqual(
    turns.map((turn) => turn.kind),
    ["user", "assistant", "user", "assistant"],
  );
});

test("HITL records break the group and keep their pending id", () => {
  const turns = turnsFromHistory(
    [
      user("u1", "deploy"),
      assistant("a1", [text("may I run it?")], {
        hitl: {
          pending_id: "p1",
          action_requests: [{ name: "shell", args: { command: "ls" } }],
          status: "approved",
          resolution: "approve",
        },
      }),
      assistant("a2", [text("done")]),
    ],
    "agent",
  );
  assert.deepEqual(
    turns.map((turn) => turn.kind),
    ["user", "assistant", "hitl", "assistant"],
  );
  assert.equal(turns[2].id, "hitl:p1");
});

test("speaker changes split assistant groups", () => {
  const turns = turnsFromHistory(
    [
      user("u1", "team"),
      assistant("a1", [text("member one")], { agent_id: "m1" }),
      assistant("a2", [text("member two")], { agent_id: "m2" }),
    ],
    "agent",
  );
  assert.deepEqual(
    turns.map((turn) => turn.kind),
    ["user", "assistant", "assistant"],
  );
});

test("error messages break the group", () => {
  const turns = turnsFromHistory(
    [
      user("u1", "go"),
      assistant("a1", [text("boom")], { status: "error" }),
      assistant("a2", [text("recovered")]),
    ],
    "agent",
  );
  assert.deepEqual(
    turns.map((turn) => turn.kind),
    ["user", "error", "assistant"],
  );
});

test("prepending merges a turn split across a page boundary", () => {
  const older = turnsFromHistory(
    [user("u0", "go"), assistant("a1", [thinking("step one")])],
    "agent",
  );
  const newer = turnsFromHistory(
    [assistant("a2", [toolUse("t1", "search"), text("answer")]), user("u1", "next")],
    "agent",
  );
  const merged = prependTurns(newer, older);
  assert.deepEqual(
    merged.map((turn) => turn.kind),
    ["user", "assistant", "user"],
  );
  const reply = merged[1];
  if (reply.kind !== "assistant") {
    return;
  }
  // The merged turn keeps the on-screen identity and both timelines.
  assert.equal(reply.id, "hist:a:a2");
  assert.equal(answerText(reply), "answer");
  assert.equal(
    (reply.timeline ?? []).filter((item) => item.kind === "thinking").length,
    1,
  );
});

test("initial history drops a completed local turn but keeps an active one", () => {
  const history = turnsFromHistory(
    [user("u1", "hi"), assistant("a1", [text("answer")])],
    "agent",
  );
  const live = turnsFromHistory(
    [
      user("u1", "hi"),
      assistant("live-a", [thinking("live thought"), text("ans")]),
    ],
    "agent",
  );
  const completed = mergeHistoryTurns(live, history, false);
  assert.equal(completed.length, history.length);

  const active = mergeHistoryTurns(live, history, true);
  assert.equal(active.length, history.length + 1);
  assert.equal(active[active.length - 1].kind, "assistant");
});

test("initial history keeps a turn sent while the snapshot was loading", () => {
  const history = turnsFromHistory(
    [user("u1", "old"), assistant("a1", [text("old reply")])],
    "agent",
  );
  const live = turnsFromHistory(
    [user("u2", "new send"), assistant("live", [text("new reply")])],
    "agent",
  );
  const merged = mergeHistoryTurns(live, history, false);
  assert.equal(merged.length, history.length + 2);
  assert.equal(merged[merged.length - 1].kind, "assistant");
});

test("refresh keeps older pages, replaces completed tails, keeps new sends", () => {
  const olderPage = turnsFromHistory(
    [user("u0", "older"), assistant("a0", [text("older reply")])],
    "agent",
  );
  const existingTail = turnsFromHistory(
    [
      user("u1", "same text"),
      assistant("live", [thinking("thought"), text("partial")]),
    ],
    "agent",
  );
  const existing = [...olderPage, ...existingTail];
  const refreshed = turnsFromHistory(
    [user("u1", "same text"), assistant("a1", [text("complete")])],
    "agent",
  );
  const merged = mergeRefreshedHistory(existing, refreshed, false);
  assert.deepEqual(
    merged.map((turn) => turn.kind),
    ["user", "assistant", "user", "assistant"],
  );
  assert.equal(answerText(merged[3]), "complete");

  const whileActive = mergeRefreshedHistory(existing, refreshed, true);
  // Historical user matches, so only its live assistant continuation is kept.
  assert.equal(whileActive.length, merged.length + 1);
});
