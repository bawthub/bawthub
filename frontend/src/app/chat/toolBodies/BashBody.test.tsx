import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import type { ToolActivityCall } from "../activity/agentActivity";
import { markup, staticMarkup } from "../toolResults/testRender";
import { BashBody } from "./BashBody";

const command = "printf 'first line'\nprintf 'second line'\nprintf 'third line'";
const call: ToolActivityCall = {
  key: "bash-preview", toolUseId: "bash-preview", turnId: "t", messageId: "m",
  createdAt: "2026-10-31T00:00:00Z", index: 1, iteration: 1,
  name: "Bash", arguments: { command }, status: "completed", result: "three lines printed",
};

test("completed Med Bash shows the multiline command before output without an inner one-line clamp", () => {
  const html = staticMarkup(<BashBody call={call} />);
  assert.match(html, /first line/);
  assert.match(html, /second line/);
  assert.match(html, /third line/);
  assert.ok(html.indexOf("third line") < html.indexOf("three lines printed"));
  assert.doesNotMatch(html, /max-h-\[1\.6em\]/);
});

test("pending Med Bash and manually expanded Bash retain the full command", () => {
  for (const props of [{ call: { ...call, status: "pending" as const } }, { call, expanded: true }]) {
    const html = staticMarkup(<BashBody {...props} />);
    assert.match(html, /third line/);
    assert.doesNotMatch(html, /max-h-\[1\.6em\]/);
  }
});

test("an opened long command scrolls in a capped pane that still holds every line", () => {
  const long = Array.from({ length: 200 }, (_, i) => `echo step-${i}`).join("\n");
  const longCall = { ...call, arguments: { command: long } };
  const html = staticMarkup(<BashBody call={longCall} expanded />);
  assert.match(html, /max-h-\[min\(50dvh,26rem\)\] overflow-y-auto/);
  assert.match(html, /step-0[\s\S]*step-199/);
  assert.doesNotMatch(staticMarkup(<BashBody call={longCall} />), /26rem/);
});

test("stacked Bash labels Command, Output and Request panes, and Raw", () => {
  const html = markup(<BashBody call={call} />);
  assert.equal((html.match(/data-tool-request="1"/g) ?? []).length, 1);
  assert.equal((html.match(/data-tool-response-label="1"/g) ?? []).length, 1);
  assert.match(html, />Request</);
  assert.match(html, />Command</);
  assert.match(html, />Output</);
  assert.doesNotMatch(html, />Response</);
  // TASK-3199: panes carry no copies; the card header's one button copies all.
  assert.doesNotMatch(html, /aria-label="Copy/);
  assert.doesNotMatch(html, /group-hover\/block:opacity-100/);
  // TASK-2057: Command and Output lead; the raw Request row comes last, above Raw.
  assert.ok(html.indexOf(">Command<") < html.indexOf(">Output<"));
  assert.ok(html.indexOf(">Output<") < html.indexOf(">Request<"));
  assert.ok(html.indexOf(">Request<") < html.indexOf(">Raw<"));
  assert.match(html, />Raw</);
  assert.doesNotMatch(html, /data-tool-request-full|data-tool-raw/);
});

test("Bash shows empty/pending/interrupted/failure state without losing supplied output", () => {
  for (const result of [null, ""]) {
    assert.match(markup(<BashBody call={{ ...call, result }} />), /No response recorded/);
    assert.match(markup(<BashBody call={{ ...call, result, status: "pending" }} />), /No response yet/);
    assert.match(markup(<BashBody call={{ ...call, result, status: "interrupted" }} />), /Interrupted; outcome unknown/);
  }
  const failed = markup(<BashBody call={{ ...call, error: true, result: "EXITCODEONEMARKER" }} />);
  assert.match(failed, />Failed</);
  assert.match(failed, /EXITCODEONEMARKER/);
  const interrupted = markup(<BashBody call={{ ...call, status: "interrupted", result: "PARTIALOUTPUTMARKER" }} />);
  assert.match(interrupted, />Interrupted</);
  assert.match(interrupted, /PARTIALOUTPUTMARKER/);
});

test("Full Bash keeps detailed args closed while command display canonicalizes shell wrapper", () => {
  const html = markup(<BashBody call={{ ...call, arguments: { command: '/bin/bash -lc "printf hello"', description: "stored-description-marker" } }} expanded />);
  assert.doesNotMatch(html, /data-tool-request-full="1"/);
  assert.match(html, /data-tool-request="1"/);
  assert.match(html, /printf hello/);
});

test("Codex exec_command passes `cmd`: the card shows and copies it, arguments unchanged (TASK-1984)", async () => {
  const { default: ClaudeToolCallCard } = await import("../ClaudeToolCallCard");
  const { toolDetail } = await import("../toolMeta");
  const args = { cmd: "pwd && ls synthetic-dir", workdir: "/fixture" };
  const exec: ToolActivityCall = { ...call, key: "exec", toolUseId: "exec", name: "exec_command", arguments: args, result: "/fixture" };
  assert.equal(toolDetail(exec), "pwd && ls synthetic-dir");
  const html = markup(<ClaudeToolCallCard call={exec} defaultExpanded groupViewLevel="expanded" />);
  assert.match(html, />Command</);
  assert.match(html, /pwd &(?:amp;)?& ls synthetic-dir/);
  assert.deepEqual(exec.arguments, { cmd: "pwd && ls synthetic-dir", workdir: "/fixture" });
});
