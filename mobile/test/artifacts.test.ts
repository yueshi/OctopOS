/**
 * "本会话文件" drawer grouping: type buckets, search and filter counts.
 *
 * Run via `npm test` (bundled with the dashboard's esbuild).
 */

import test from "node:test";
import assert from "node:assert/strict";

import type { AgentArtifact } from "../src/core/api/artifacts";
import {
  artifactKind,
  buildArtifactView,
  queryTerms,
} from "../src/components/chat/artifactGroups";

function row(path: string, agent = "host", last = 1): AgentArtifact {
  return {
    path,
    name: path.split("/").pop() ?? path,
    agent_id: agent,
    thread_id: "t1",
    thread_title: "会话",
    last_active: last,
    in_workspace: !path.startsWith("/outside"),
  };
}

test("artifactKind classifies by extension, unknown falls back to other", () => {
  assert.equal(artifactKind("报告.PDF"), "doc");
  assert.equal(artifactKind("outbound/data.xlsx"), "sheet");
  assert.equal(artifactKind("a.png"), "image");
  assert.equal(artifactKind("clip.mp4"), "media");
  assert.equal(artifactKind("voice/call.mp3"), "media");
  assert.equal(artifactKind("archive.zip"), "other");
  assert.equal(artifactKind(".env"), "other");
  assert.equal(artifactKind("README"), "other");
});

test("queryTerms splits whitespace including full-width spaces", () => {
  assert.deepEqual(queryTerms("  报告　pdf "), ["报告", "pdf"]);
  assert.deepEqual(queryTerms(""), []);
});

test("buildArtifactView groups by type in fixed order and keeps API order", () => {
  const items = [
    row("outbound/report.pdf", "host", 10),
    row("data/sheet.xlsx", "host", 9),
    row("charts/trend.png", "host", 8),
    row("voice/call.mp3", "host", 7),
    row("scripts/run.py", "host", 6),
    row("outbound/report.pdf", "member", 5),
  ];
  const view = buildArtifactView(items, "", "all");
  assert.equal(view.total, 6);
  assert.deepEqual(
    view.sections.map((section) => section.kind),
    ["doc", "sheet", "image", "media", "other"],
  );
  assert.deepEqual(
    view.sections.map((section) => section.data.length),
    [2, 1, 1, 1, 1],
  );
  assert.equal(view.counts.all, 6);
  assert.equal(view.counts.doc, 2);
  assert.equal(view.sections[0]?.data[0]?.agent_id, "host");
});

test("search matches every term across name and path", () => {
  const items = [
    row("outbound/report.pdf", "host", 10),
    row("outbound/report.pdf", "member", 5),
    row("data/sheet.xlsx", "host", 9),
  ];
  assert.equal(buildArtifactView(items, "report pdf", "all").counts.all, 2);
  assert.equal(buildArtifactView(items, "outbound report", "all").counts.all, 2);
  assert.equal(buildArtifactView(items, "sheet", "all").counts.sheet, 1);
  assert.equal(buildArtifactView(items, "missing", "all").sections.length, 0);
});

test("category filter narrows sections but counts stay query-wide", () => {
  const items = [
    row("report.pdf"),
    row("photo.png"),
    row("chart.png"),
  ];
  const view = buildArtifactView(items, "", "image");
  assert.deepEqual(view.sections.map((section) => section.kind), ["image"]);
  assert.equal(view.sections[0]?.data.length, 2);
  assert.equal(view.counts.all, 3);
  assert.equal(view.counts.doc, 1);
});

console.log("artifact groups: ok");
