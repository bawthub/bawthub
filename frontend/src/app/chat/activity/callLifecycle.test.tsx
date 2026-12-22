import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mergeActivityCalls, type SubagentInfo, type ToolActivityCall } from "./agentActivity";
import { isBackgroundCommand, lifecycleCall } from "./callLifecycle";
import ToolCallStatus from "../ToolCallStatus";
import { ToolCardHeaderMeta, ToolCardHeaderSummary } from "../ToolCardHeaderInfo";
import { ToolResponseLabel } from "../toolResults/ToolRequestResponse";
import { ToolCallElapsed } from "../ToolCallHeaderStatus";

const START = Date.parse("2026-12-21T20:00:00Z") / 1000;
const call: ToolActivityCall = {
  key: "k", turnId: "t", messageId: "m", index: 1, iteration: 1, name: "Bash", toolUseId: "tu",
  createdAt: "2026-12-21T20:00:00Z", status: "completed", durationMs: 40,
  arguments: { command: "sleep 60", description: "Wait a minute", run_in_background: true },
  result: "Command running in background with ID: b1.",
};
const slow: ToolActivityCall = { ...call, arguments: { command: "sleep 60" }, result: "done", durationMs: 60_000 };
const worker = (status: SubagentInfo["status"], at: number, summary?: string): SubagentInfo =>
  ({ taskId: "b1", description: "", status, summary, updatedAt: START + at });

test("only the call's own argument makes it a background command", () => {
  assert.equal(isBackgroundCommand(call), true);
  assert.equal(isBackgroundCommand(slow), false);
  assert.equal(isBackgroundCommand({ ...call, name: "Agent" }), false);
});

test("a background command runs until its worker ends, then shows its own duration", () => {
  const running = lifecycleCall(call, [worker("started", 0)], false);
  assert.equal(running.status, "pending");
  const done = lifecycleCall(call, [worker("completed", 60, "Background command completed (exit code 0)")], false);
  assert.equal(done.status, "completed");
  assert.equal(done.durationMs, 60_000);
  assert.equal(done.result, "Background command completed (exit code 0)");
  assert.match(renderToStaticMarkup(<ToolCallElapsed call={done} />), /60 s/);
});

test("an ended command's output never says it is running; Raw keeps the launch notice", () => {
  assert.equal(lifecycleCall(call, [worker("running", 3)], false).result, call.result);
  for (const [status, summary, output] of [
    ["completed", undefined, "Finished"],
    ["failed", undefined, "Failed"],
    ["failed", "exit code 3", "exit code 3"],
    ["stopped", undefined, "Stopped before it finished"],
    ["running", undefined, "Interrupted; outcome unknown"],
  ] as const) {
    const ended = lifecycleCall(call, [worker(status, 5, summary)], true);
    assert.equal(ended.result, output);
    assert.equal(ended.launchResult, call.result);
  }
});

test("failed and stopped commands read as failed and stopped", () => {
  const failed = lifecycleCall(call, [worker("failed", 5, "exit code 3")], true);
  assert.match(renderToStaticMarkup(<ToolCallStatus call={failed} />), /aria-label="Tool failed"/);
  const stopped = lifecycleCall(call, [worker("stopped", 7)], true);
  assert.equal(stopped.durationMs, 7_000);
  const html = renderToStaticMarkup(<ToolCallStatus call={stopped} />);
  assert.match(html, />Stopped</);
  assert.doesNotMatch(html, /outcome unknown/);
  assert.match(renderToStaticMarkup(<ToolResponseLabel call={stopped} />), />Stopped</);
});

test("nothing runs on once its turn has ended", () => {
  const lost = lifecycleCall(call, [worker("running", 3)], true);
  assert.equal(lost.status, "interrupted");
  assert.equal(lost.durationMs, undefined);
  assert.equal(lifecycleCall(slow, [worker("running", 3)], true), slow);
});

test("a stop noticed by a later session claims no duration", () => {
  const ended = { ...call, turnEndedAt: "2026-12-21T20:01:00Z" };
  assert.equal(lifecycleCall(ended, [worker("stopped", 4000)], true).durationMs, undefined);
  assert.equal(lifecycleCall(ended, [worker("stopped", 60)], true).durationMs, 60_000);
});

test("a refused launch and an ordinary finished call are unchanged", () => {
  const refused = { ...call, error: true };
  assert.equal(lifecycleCall(refused, [worker("running", 1)], false), refused);
  assert.equal(lifecycleCall(slow, [worker("completed", 60)], false), slow);
});

test("the header says Background only for a background command, running or ended", () => {
  for (const status of ["pending", "completed", "interrupted"] as const) {
    assert.match(renderToStaticMarkup(<ToolCardHeaderSummary call={{ ...call, status }} />), />Background</);
  }
  assert.doesNotMatch(renderToStaticMarkup(<ToolCardHeaderSummary call={slow} />), /Background/);
});

test("history carries the turn's end onto a card already loaded live", () => {
  const live = { ...call, callId: "c1" };
  const [history] = mergeActivityCalls([live], [{ ...live, turnEndedAt: "2026-12-21T20:01:00Z" }]);
  assert.equal(history.turnEndedAt, "2026-12-21T20:01:00Z");
});

test("a finished background command shows its duration, not its launch notice's size", () => {
  const done = lifecycleCall(call, [worker("completed", 60)], true);
  assert.doesNotMatch(renderToStaticMarkup(<ToolCardHeaderMeta call={done} />), /tok|hidden @\[32rem\]\/tool-card:contents"><span aria-label="Tool duration/);
  assert.match(renderToStaticMarkup(<ToolCardHeaderMeta call={slow} />), /tok/);
});
