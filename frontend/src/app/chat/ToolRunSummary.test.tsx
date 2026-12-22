import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ToolActivityCall } from "./activity/agentActivity";
import { lifecycleCall } from "./activity/callLifecycle";
import { useChatStore } from "./useChatStore";
import ToolRunSummary, { countToolRun } from "./ToolRunSummary";
import { GroupedToolCards } from "./GroupedToolCards";

const base: ToolActivityCall = {
  key: "k", toolUseId: "k", turnId: "t", messageId: "m", createdAt: "2026-11-03T00:00:00Z",
  index: 1, iteration: 1, name: "Bash", arguments: { command: "true" }, status: "completed", result: "ok",
};
const mk = (key: string, extra: Partial<ToolActivityCall> = {}): ToolActivityCall => ({ ...base, key, toolUseId: key, ...extra });
const text = (html: string) => html.replace(/<[^>]*>/g, "");

test("all-completed run reads 'Tool activity · N calls · all successful'", () => {
  const html = renderToStaticMarkup(<ToolRunSummary calls={[mk("a"), mk("b"), mk("c"), mk("d")]} />);
  assert.equal(text(html), "Tool activity·4 calls·all successful");
  assert.match(html, /data-tool-run-summary/);
});

test("failed and running calls replace 'all successful' with toned counts", () => {
  const calls = [mk("a"), mk("b", { error: true, result: "boom" }), mk("c", { status: "pending", result: null })];
  assert.deepEqual(countToolRun(calls), { total: 3, failed: 1, running: 1, queued: 0, interrupted: 0, stopped: 0 });
  const html = renderToStaticMarkup(<ToolRunSummary calls={calls} />);
  assert.equal(text(html), "Tool activity·3 calls·1 failed·1 running");
  assert.match(html, /text-rose-300">1 failed/);
  assert.doesNotMatch(html, /all successful/);
});

test("GroupedToolCards adds the summary only for runs of two or more when getCall is supplied", () => {
  const render = (items: ToolActivityCall[], withCall: boolean) => renderToStaticMarkup(
    <GroupedToolCards items={items} getName={c => c.name} getKey={c => c.key}
      getCall={withCall ? c => c : undefined} renderCard={c => <div className="tool-card">{c.key}</div>} />);
  assert.match(render([mk("a"), mk("b")], true), /data-tool-run-summary/);
  assert.doesNotMatch(render([mk("a")], true), /data-tool-run-summary/);
  assert.doesNotMatch(render([mk("a"), mk("b")], false), /data-tool-run-summary/);
  assert.match(render([mk("a"), mk("b")], true), /gap-x-2\.5 gap-y-2/);
});

test("TASK-3760: a background command still running is counted as running, then by how it ended", () => {
  const calls = [mk("a"), mk("bg", { turnId: "bg-turn", arguments: { command: "sleep 60", run_in_background: true } })];
  const worker = (status: "running" | "stopped", updatedAt: number) =>
    useChatStore.getState().upsertSubagent("", "bg", { taskId: "b1", description: "", status, updatedAt });
  // renderToStaticMarkup reads the store's initial state, so mount-free checks use the shared rule.
  const shown = () => countToolRun(calls.map((c) =>
    lifecycleCall(c, useChatStore.getState().bots[""]?.subagentsByToolUseId[c.key] ?? [], false)));
  worker("running", 1);
  assert.equal(shown().running, 1);
  worker("stopped", 2);
  assert.deepEqual([shown().running, shown().stopped, shown().interrupted], [0, 1, 0]);
});
