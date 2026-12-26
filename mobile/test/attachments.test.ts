/**
 * Attachment frame conversion and URL safety for the mobile chat.
 *
 * Run via `npm test` (bundled with the dashboard's esbuild).
 */

import test from "node:test";
import assert from "node:assert/strict";

import type { HttpClient } from "../src/core/api/http";
import { listThreadArtifacts } from "../src/core/api/artifacts";
import { FileCheckpointsApi } from "../src/core/api/fileCheckpoints";
import {
  attachmentFromFrame,
  attachmentUrl,
  attachmentsFromToolOutput,
  editedFilesFrom,
  sameAttachment,
} from "../src/core/chat/attachments";
import {
  initialChatTurnState,
  reduceChatTurn,
} from "../src/core/chat/turn-reducer";

test("attachments: converts an image frame with a workspace path", () => {
  const attachment = attachmentFromFrame({
    type: "attachment",
    kind: "image",
    preview_url:
      "/api/agents/a/media/preview?source=out%2Fshot.png&mime_type=image%2Fpng",
    filename: "shot.png",
    mime_type: "image/png",
  });
  assert.equal(attachment?.type, "image");
  assert.equal(attachment?.workspace_path, "out/shot.png");
  assert.equal(attachment?.filename, "shot.png");
  assert.equal(attachment?.media_type, "image/png");
});

test("attachments: converts file and base64 frames", () => {
  const file = attachmentFromFrame({
    type: "attachment",
    kind: "file",
    url: "/api/agents/a/workspace/download?path=out%2Freport.pdf",
    path: "out/report.pdf",
    filename: "report.pdf",
    mime_type: "application/pdf",
  });
  assert.equal(file?.type, "file");
  assert.equal(file?.workspace_path, "out/report.pdf");

  const inline = attachmentFromFrame({
    type: "attachment",
    kind: "image",
    data: "AAAA",
    mime_type: "image/png",
  });
  assert.equal(inline?.url, "data:image/png;base64,AAAA");
  assert.equal(attachmentFromFrame({ type: "attachment" }), null);
});

test("attachments: only server URLs are renderable", () => {
  assert.equal(
    attachmentUrl("http://host:8088", "/api/x"),
    "http://host:8088/api/x",
  );
  assert.equal(
    attachmentUrl("http://host:8088", "http://host:8088/api/x"),
    "http://host:8088/api/x",
  );
  assert.equal(
    attachmentUrl("http://host:8088", "data:image/png;base64,AA"),
    "data:image/png;base64,AA",
  );
  assert.equal(attachmentUrl("http://host:8088", "https://evil.test/x"), "");
  assert.equal(attachmentUrl("http://host:8088", ""), "");
});

test("attachments: duplicates are detected by url or path+name", () => {
  const first = attachmentFromFrame({
    type: "attachment",
    kind: "image",
    preview_url:
      "/api/agents/a/media/preview?source=out%2Fa.png",
    filename: "a.png",
  });
  const again = attachmentFromFrame({
    type: "attachment",
    kind: "image",
    preview_url:
      "/api/agents/a/media/preview?source=out%2Fa.png",
    filename: "a.png",
  });
  assert.ok(first && again);
  assert.equal(sameAttachment(first, again), true);
});

test("attachments: history media blocks become preview attachments", () => {
  const image = attachmentsFromToolOutput(
    JSON.stringify({
      images: [
        {
          type: "image",
          source: { type: "url", url: "outbound/a.png" },
          filename: "a.png",
          media_type: "image/png",
        },
      ],
    }),
    "agent_1",
  );
  assert.equal(image.length, 1);
  assert.equal(image[0].type, "image");
  assert.equal(image[0].workspace_path, "outbound/a.png");
  assert.match(image[0].url ?? "", /\/media\/preview\?/);

  const file = attachmentsFromToolOutput(
    JSON.stringify({
      type: "file",
      path: "outbound/report.pdf",
      filename: "report.pdf",
      mime_type: "application/pdf",
    }),
    "agent_1",
  );
  assert.equal(file.length, 1);
  assert.equal(file[0].type, "file");
  assert.match(file[0].url ?? "", /\/workspace\/download\?/);

  const preview = attachmentsFromToolOutput(
    JSON.stringify({
      type: "image",
      preview_url: "/api/agents/a/media/preview?source=out%2Fb.png",
      filename: "b.png",
    }),
    "agent_1",
  );
  assert.equal(preview[0].url, "/api/agents/a/media/preview?source=out%2Fb.png");
});

test("attachments: video and audio blocks keep their kind", () => {
  const video = attachmentsFromToolOutput(
    JSON.stringify({
      type: "video",
      source: { type: "url", url: "outbound/clip.mp4" },
      filename: "clip.mp4",
      media_type: "video/mp4",
    }),
    "agent_1",
  );
  assert.equal(video.length, 1);
  assert.equal(video[0].type, "video");
  assert.match(video[0].url ?? "", /\/media\/preview\?/);

  const audio = attachmentsFromToolOutput(
    JSON.stringify({
      type: "audio",
      source: { type: "url", url: "outbound/voice.mp3" },
      filename: "voice.mp3",
      media_type: "audio/mpeg",
    }),
    "agent_1",
  );
  assert.equal(audio.length, 1);
  assert.equal(audio[0].type, "audio");
  assert.match(audio[0].url ?? "", /\/media\/preview\?/);
});

test("edited_files: stamps are cleaned and blank entries dropped", () => {
  assert.deepEqual(
    editedFilesFrom([" outbound/a.md ", "", 42, "src/b.py"]),
    ["outbound/a.md", "src/b.py"],
  );
  assert.deepEqual(editedFilesFrom(undefined), []);
  assert.deepEqual(editedFilesFrom("outbound/a.md"), []);
});

test("attachments: host-absolute image sources go through media preview", () => {
  const items = attachmentsFromToolOutput(
    JSON.stringify({
      type: "image",
      source: { type: "url", url: "/render/img/slide-01.jpg" },
      filename: "slide-01.jpg",
      media_type: "image/jpeg",
    }),
    "agent_1",
  );
  assert.equal(items.length, 1);
  assert.match(
    items[0].url ?? "",
    /^\/api\/agents\/agent_1\/media\/preview\?source=%2Frender%2Fimg%2Fslide-01\.jpg/,
  );
  assert.ok(
    items[0].fallback_urls?.some((url) =>
      url.includes("source=temp%2Frender%2Fimg%2Fslide-01.jpg"),
    ),
    "expected a temp/-relative fallback",
  );
  assert.equal(items[0].workspace_path, "/render/img/slide-01.jpg");
});

test("attachments: plain text image paths are restored", () => {
  const items = attachmentsFromToolOutput(
    "Screenshot saved to outbound/shot.png",
    "agent_1",
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].type, "image");
  assert.equal(items[0].workspace_path, "outbound/shot.png");
  assert.match(items[0].url ?? "", /\/media\/preview\?/);
});

test("attachments: external media URLs and duplicates are dropped", () => {
  const external = attachmentsFromToolOutput(
    JSON.stringify({
      type: "image",
      source: { type: "url", url: "https://evil.test/x.png" },
      filename: "x.png",
    }),
    "agent_1",
  );
  assert.equal(external.length, 0);

  const duplicate = attachmentsFromToolOutput(
    JSON.stringify({
      blocks: [
        { type: "image", path: "outbound/a.png", filename: "a.png" },
        { type: "image", path: "outbound/a.png", filename: "a.png" },
      ],
    }),
    "agent_1",
  );
  assert.equal(duplicate.length, 1);
});

test("artifacts: thread files are normalized and deduplicated", async () => {
  const http = {
    get: async () => ({
      items: [
        {
          path: "outbound/a.pdf",
          name: "a.pdf",
          agent_id: "agent_1",
          thread_id: "t1",
          in_workspace: true,
        },
        {
          path: "outbound/a.pdf",
          name: "a.pdf",
          agent_id: "agent_1",
          thread_id: "t1",
          in_workspace: true,
        },
        { path: "" },
      ],
    }),
  } as unknown as HttpClient;
  const items = await listThreadArtifacts(http, "agent_1", "t1");
  assert.equal(items.length, 1);
  assert.equal(items[0].name, "a.pdf");
  assert.equal(items[0].in_workspace, true);
});

test("checkpoints: URLs encode ids and the diff path", async () => {
  const calls: string[] = [];
  const http = {
    get: async (path: string) => {
      calls.push(path);
      return { path: "out/x y.md", diff: "" };
    },
    post: async (path: string) => {
      calls.push(path);
      return { applied: [], blocked: [] };
    },
  } as unknown as HttpClient;
  const api = new FileCheckpointsApi(http);
  await api.diff("a g", "t1", "m1", "out/x y.md");
  await api.rewindApply("a g", "t1", "m1");
  assert.equal(
    calls[0],
    "/api/agents/a%20g/threads/t1/messages/m1/files/diff?path=out%2Fx%20y.md",
  );
  assert.match(calls[1], /\/rewind\/apply$/);
});

test("attachments: reducer appends once to the active assistant turn", () => {
  const start = {
    ...initialChatTurnState(),
    threadId: "thread_1",
    turns: [{ kind: "assistant" as const, id: "a1", text: "hi" }],
  };
  const frame = {
    type: "attachment",
    kind: "image",
    preview_url: "/api/agents/a/media/preview?source=out%2Fa.png",
    filename: "a.png",
    mime_type: "image/png",
    thread_id: "thread_1",
  };
  const once = reduceChatTurn(start, {
    type: "frame",
    frame: frame as never,
    defaults: { hitlTitle: "需要确认", sendFailed: "失败" },
  });
  const turn = once.turns[0];
  assert.ok(turn.kind === "assistant");
  assert.equal(turn.attachments?.length, 1);
  const twice = reduceChatTurn(once, {
    type: "frame",
    frame: frame as never,
    defaults: { hitlTitle: "需要确认", sendFailed: "失败" },
  });
  assert.equal(
    twice.turns[0].kind === "assistant"
      ? twice.turns[0].attachments?.length
      : -1,
    1,
  );
});
