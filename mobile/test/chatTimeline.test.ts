/**
 * Chat timeline display rules: the final answer survives trailing tool calls.
 *
 * Run via `npm test` (bundled with the dashboard's esbuild).
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  lastAnswerIndex,
  type ChatTimelineItem,
} from "../src/core/chat/timeline";

test("timeline: final answer survives a trailing tool call", () => {
  const items: ChatTimelineItem[] = [
    { kind: "thinking", text: "plan" },
    { kind: "tool", index: 0, name: "read_file" },
    { kind: "text", text: "答案在这里。" },
    { kind: "tool", index: 1, name: "write_file" },
  ];
  assert.equal(lastAnswerIndex(items), 2);
});

test("timeline: trailing blank text is not an answer", () => {
  const items: ChatTimelineItem[] = [
    { kind: "text", text: "最终答案" },
    { kind: "text", text: "   \n" },
  ];
  assert.equal(lastAnswerIndex(items), 0);
});

test("timeline: process-only turns have no answer", () => {
  assert.equal(lastAnswerIndex([]), -1);
  assert.equal(lastAnswerIndex([{ kind: "thinking", text: "…" }]), -1);
});
