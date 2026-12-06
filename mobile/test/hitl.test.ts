/**
 * HITL payload parsing and decision construction for the mobile chat.
 *
 * Run via `npm test` (bundled with the dashboard's esbuild).
 */

import test from "node:test";
import assert from "node:assert/strict";

import { ChatApi, consumeSseBuffer } from "../src/core/api/chat";
import type { HttpClient } from "../src/core/api/http";
import {
  initialChatTurnState,
  reduceChatTurn,
} from "../src/core/chat/turn-reducer";
import {
  ASK_OTHER,
  allQuestionsAnswered,
  allowedDecisionsFor,
  buildApprovalDecisions,
  buildRespondDecisions,
  canApprove,
  composeAskMessage,
  emptyAskAnswers,
  extractQuestions,
  parseHistoryHitl,
  parseHitlRequest,
  questionsFromArgs,
} from "../src/core/chat/hitl";

const askRequest = {
  pending_id: "pending_ask",
  action_requests: [
    {
      name: "ask_user_question",
      args: JSON.stringify({
        questions: [
          {
            header: "口味",
            question: "想要哪种？",
            options: [
              { label: "A", description: "第一个" },
              { label: "B" },
            ],
            multi_select: true,
          },
        ],
      }),
    },
  ],
  review_configs: [
    { action_name: "ask_user_question", allowed_decisions: ["respond"] },
  ],
};

const approvalRequest = {
  pending_id: "pending_approval",
  action_requests: [
    { name: "shell", args: { command: "ls" }, description: "List files" },
    { name: "write_file", args: { path: "a.txt" } },
  ],
  review_configs: [
    { action_name: "shell", allowed_decisions: ["approve", "reject"] },
    { action_name: "write_file", allowed_decisions: ["approve"] },
  ],
};

test("hitl: unwraps interrupt envelopes and extracts ask questions", () => {
  const parsed = parseHitlRequest({ value: askRequest });
  assert.equal(parsed?.pendingId, "pending_ask");
  assert.equal(parsed?.questions.length, 1);
  assert.equal(parsed?.questions[0].question, "想要哪种？");
  assert.equal(parsed?.questions[0].options?.[0].label, "A");
  assert.equal(parsed?.questions[0].multi_select, true);
  assert.equal(parsed?.summary, "想要哪种？");
});

test("hitl: parses action descriptions and args for approval cards", () => {
  const parsed = parseHitlRequest(approvalRequest);
  assert.equal(parsed?.actions.length, 2);
  assert.equal(parsed?.summary, "List files");
  assert.match(parsed?.detail ?? "", /command/);
  assert.equal(parsed?.questions.length, 0);
});

test("hitl: questions parse from args objects and plain questions", () => {
  assert.deepEqual(
    questionsFromArgs({ questions: [{ question: "Q1" }] }),
    [{ question: "Q1" }],
  );
  assert.deepEqual(questionsFromArgs({ question: "Q2" }), [
    { question: "Q2" },
  ]);
  assert.deepEqual(
    extractQuestions([
      { name: "ask_creator", args: { questions: [{ question: "Q3" }] } },
      { name: "shell", args: {} },
    ]),
    [{ question: "Q3" }],
  );
});

test("hitl: approval choices build the matching decisions and policy", () => {
  const actions = parseHitlRequest(approvalRequest)?.actions ?? [];
  assert.deepEqual(buildApprovalDecisions(actions, "approve"), {
    decisions: [{ type: "approve" }, { type: "approve" }],
  });
  assert.deepEqual(buildApprovalDecisions(actions, "reject"), {
    decisions: [
      { type: "reject", message: "Rejected by user" },
      { type: "reject", message: "Rejected by user" },
    ],
  });
  assert.deepEqual(buildApprovalDecisions(actions, "allow_tool"), {
    decisions: [{ type: "approve" }, { type: "approve" }],
    policy: { mode: "allow_tools", tools: ["shell", "write_file"] },
  });
  assert.deepEqual(buildApprovalDecisions(actions, "allow_all"), {
    decisions: [{ type: "approve" }, { type: "approve" }],
    policy: { mode: "allow_all" },
  });
});

test("hitl: review_configs gate which actions may be approved", () => {
  const parsed = parseHitlRequest(approvalRequest);
  assert.ok(parsed);
  assert.equal(canApprove(parsed.actions, parsed.reviewConfigs), true);
  assert.deepEqual(
    [...allowedDecisionsFor([], "anything")].sort(),
    ["approve", "reject"],
  );
  const gated = parsed.reviewConfigs.map((config) =>
    config.action_name === "write_file"
      ? { ...config, allowed_decisions: ["reject"] }
      : config,
  );
  assert.equal(canApprove(parsed.actions, gated), false);
});

test("hitl: ask answers compose the desktop-format reply message", () => {
  const questions = [
    { question: "Q1", header: "H1", options: [{ label: "A" }, { label: "B" }], multi_select: true },
    { question: "Q2" },
  ];
  const answers = [
    { picked: ["A", "B"], other: "" },
    { picked: [ASK_OTHER], other: "自定义" },
  ];
  assert.equal(composeAskMessage(questions, answers), "H1: A; B\nQ2: 自定义");
  assert.equal(allQuestionsAnswered(questions, answers), true);
  assert.equal(
    allQuestionsAnswered(questions, emptyAskAnswers(questions)),
    false,
  );
});

test("hitl: respond decisions match the paused actions", () => {
  const actions = parseHitlRequest(askRequest)?.actions ?? [];
  assert.deepEqual(buildRespondDecisions(actions, "A"), [
    { type: "respond", message: "A" },
  ]);
});

test("hitl: SSE frames parse across chunk boundaries", () => {
  const frames: { type?: string; content?: string }[] = [];
  const first = consumeSseBuffer(
    'data: {"type":"token","content":"你好"}\n\ndata: {"type":"do',
    (frame) => frames.push(frame as { type?: string; content?: string }),
  );
  assert.equal(frames.length, 1);
  assert.equal(frames[0].type, "token");
  assert.equal(frames[0].content, "你好");
  consumeSseBuffer(`${first}ne"}\n\n`, (frame) =>
    frames.push(frame as { type?: string; content?: string }),
  );
  assert.deepEqual(
    frames.map((frame) => frame.type),
    ["token", "done"],
  );
});

test("hitl: reducer keeps the full pending payload and recovers from failure", () => {
  const start = { ...initialChatTurnState(), threadId: "thread_1" };
  const frame = {
    type: "hitl_required",
    request: approvalRequest,
    thread_id: "thread_1",
  };
  let state = reduceChatTurn(start, {
    type: "frame",
    frame: frame as never,
    defaults: { hitlTitle: "需要确认", sendFailed: "失败" },
  });
  assert.equal(state.hitl?.pendingId, "pending_approval");
  assert.equal(state.hitl?.actions.length, 2);
  assert.equal(state.turns.length, 0);
  assert.equal(state.busy, true);

  state = reduceChatTurn(state, { type: "hitlSubmitting" });
  assert.equal(state.hitl?.submitting, true);
  state = reduceChatTurn(state, { type: "hitlFailed", message: "网络失败" });
  assert.equal(state.hitl?.submitting, false);
  assert.equal(state.hitl?.error, "网络失败");
  assert.equal(state.busy, true);

  state = reduceChatTurn(state, { type: "hitlDecide" });
  assert.equal(state.hitl, null);
  assert.equal(state.streaming, true);
});

test("hitl: a pending card is dropped when switching threads", () => {
  const start = { ...initialChatTurnState(), threadId: "thread_1" };
  const pending = reduceChatTurn(start, {
    type: "frame",
    frame: {
      type: "hitl_required",
      request: approvalRequest,
      thread_id: "thread_1",
    } as never,
    defaults: { hitlTitle: "需要确认", sendFailed: "失败" },
  });
  const switched = reduceChatTurn(pending, {
    type: "threadReady",
    threadId: "thread_2",
  });
  assert.equal(switched.hitl, null);
  assert.equal(switched.busy, false);
});

test("hitl: reducer keeps ask questions for the dock", () => {
  const start = { ...initialChatTurnState(), threadId: "thread_1" };
  const state = reduceChatTurn(start, {
    type: "frame",
    frame: {
      type: "hitl_required",
      request: askRequest,
      thread_id: "thread_1",
    } as never,
    defaults: { hitlTitle: "需要确认", sendFailed: "失败" },
  });
  assert.equal(state.hitl?.questions.length, 1);
  assert.equal(state.hitl?.questions[0].options?.length, 2);
});

test("hitl: resume streams frames and opens the dock exactly once", async () => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode('data: {"type":"token","content":"a"}\n\n'),
      );
      controller.enqueue(encoder.encode('data: {"type":"done"}\n\n'));
      controller.close();
    },
  });
  const http = {
    streamRequest: async () => ({ body: stream }),
  } as unknown as HttpClient;
  let opened = 0;
  const frames: { type?: string }[] = [];
  await new ChatApi(http).resumeHitl(
    "agent_1",
    { thread_id: "thread_1", decisions: [{ type: "approve" }] },
    (frame) => frames.push(frame as { type?: string }),
    { onOpen: () => (opened += 1) },
  );
  assert.equal(opened, 1);
  assert.deepEqual(
    frames.map((frame) => frame.type),
    ["token", "done"],
  );
});

test("hitl: history records keep status and resolution", () => {
  const record = parseHistoryHitl({
    status: "approved",
    resolution: "allow_tool",
    pending_id: "pending_history",
    action_requests: [{ name: "shell", args: { command: "ls" } }],
  });
  assert.equal(record?.status, "approved");
  assert.equal(record?.resolution, "allow_tool");
  assert.equal(record?.actions.length, 1);
  assert.equal(parseHistoryHitl({ status: "approved" }), null);
});
