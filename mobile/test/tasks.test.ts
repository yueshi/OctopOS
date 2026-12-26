/**
 * Task center helpers: cron trigger text.
 *
 * Run via `npm run test:tasks`.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { describeTrigger, formatLastRun } from "../src/core/cron-display";

test("describeTrigger formats common cron expressions", () => {
  assert.equal(describeTrigger("cron:0 9 * * *"), "每天 09:00");
  assert.equal(describeTrigger("cron:30 8 * * 1"), "每周一 08:30");
  assert.equal(describeTrigger("cron:0 8 15 * *"), "每月 15 日 08:00");
  assert.equal(describeTrigger("cron:*/15 * * * *"), "每 15 分钟");
});

test("describeTrigger formats intervals", () => {
  assert.equal(describeTrigger("interval:3600"), "每 1 小时");
  assert.equal(describeTrigger("interval:300"), "每 5 分钟");
  assert.equal(describeTrigger("interval:90"), "每 90 秒");
  assert.equal(describeTrigger("interval:nope"), "按间隔");
});

test("describeTrigger falls back to the raw expression", () => {
  assert.equal(describeTrigger("cron:not a cron"), "按计划 not a cron");
  assert.equal(describeTrigger("date:not-a-date"), "定时 not-a-date");
  assert.equal(describeTrigger("agently:abc"), "由事件触发");
  assert.equal(describeTrigger("something-else"), "something-else");
});

test("formatLastRun handles unix seconds and missing values", () => {
  assert.equal(formatLastRun(null), null);
  assert.equal(formatLastRun(0), null);
  assert.match(formatLastRun(1_700_000_000) ?? "", /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
});
