import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ToolCallElapsed, ToolCallTimestamp } from "./ToolCallHeaderStatus";
import ToolCallStatus from "./ToolCallStatus";
import ClaudeToolCallCard from "./ClaudeToolCallCard";
import AgentActivityRow from "./AgentActivityRow";
import { mapToolEventsByMessageId, type ToolActivityCall } from "./activity/agentActivity";
import { Window } from "happy-dom";

const call: ToolActivityCall = {
  key: "timing", turnId: "t", messageId: "u", name: "Bash",
  createdAt: "2026-09-27T10:00:00.123Z", index: 1, iteration: 1,
  arguments: {}, result: "done", status: "completed", durationMs: 1567,
};

for (const [durationMs, label] of [[0, "0 ms"], [42.7, "43 ms"], [999, "999 ms"], [1000, "1 s"], [1499, "1 s"], [1567, "2 s"]] as const) {
  test(`final duration ${durationMs} is rounded to ${label}`, () => {
    const html = renderToStaticMarkup(<ToolCallElapsed call={{ ...call, durationMs }} />);
    assert.match(html, new RegExp(`aria-label="Tool duration: ${label}"`));
    assert.ok(html.endsWith(`>${label}</span>`));
    assert.doesNotMatch(html, /border-r/);
    assert.doesNotMatch(html, /role="timer"/);
  });
}

test("missing and invalid final durations do not invent elapsed time", () => {
  for (const durationMs of [undefined, NaN, Infinity, -1]) {
    assert.equal(renderToStaticMarkup(<ToolCallElapsed call={{ ...call, durationMs }} />), "");
  }
});

test("pending status stays icon-only and never shows a stale final duration", () => {
  const pending = { ...call, status: "pending" as const };
  assert.doesNotMatch(renderToStaticMarkup(<ToolCallStatus call={pending} />), /role="timer"|Tool duration:/);
  // The clock initializes after mount; SSR never guesses an elapsed value.
  assert.equal(renderToStaticMarkup(<ToolCallElapsed call={pending} />), "");
});

test("hydrated tracked call renders queued without a ticking elapsed timer", () => {
  const hydrated = mapToolEventsByMessageId([{
    turn_id: "t", message_id: "u", tool_calls: [{
      name: "Bash", started_at: 100, exec_tracked: true, exec_started_at: null, status: "pending",
    }],
  }]).u[0];
  const window = new Window();
  try {
    const root = window.document.createElement("div");
    root.innerHTML = renderToStaticMarkup(<><ToolCallStatus call={hydrated} /><ToolCallElapsed call={hydrated} /></>);
    assert.ok(root.querySelector('[aria-label="Tool queued"]'));
    assert.ok(root.querySelector('[role="timer"]') === null);
    assert.ok(root.querySelector('[aria-label="Tool running"]') === null);
    assert.equal(root.textContent, "queued");
  } finally {
    void window.happyDOM.close();
  }
});

test("a call still being written is not called queued", () => {
  const writing = { ...call, status: "pending" as const, execTracked: true, argsSeq: 3 };
  assert.equal(renderToStaticMarkup(<ToolCallElapsed call={writing} />), "");
  assert.match(renderToStaticMarkup(<ToolCallStatus call={writing} />), /aria-label="Tool call being written"/);
});

test("timestamp has no fractional seconds on its face and remains compact on mobile", () => {
  const html = renderToStaticMarkup(<ToolCallTimestamp call={call} />);
  assert.match(html, /hidden .*sm:inline/);
  assert.doesNotMatch(html.replace(/<[^>]*>/g, ""), /\.123/);
  assert.match(html, /dateTime="2026-09-27T10:00:00.123Z"/);
  assert.equal(renderToStaticMarkup(<ToolCallTimestamp call={{ ...call, createdAt: "invalid" }} />), "");
});

for (const generic of [false, true]) {
  test(`${generic ? "generic" : "specialized"} card orders status, badge, then right-hand duration and timestamp`, () => {
    const namedCall = { ...call, name: generic ? "legacy_custom" : "Bash" };
    const html = renderToStaticMarkup(generic
      ? <AgentActivityRow messageId="u" calls={[namedCall]} defaultCollapsed={false} />
      : <ClaudeToolCallCard call={namedCall} defaultExpanded={false} groupViewLevel="minimal" />);
    const status = html.indexOf('aria-label="Tool completed"');
    const badge = html.indexOf(`>${namedCall.name}</span>`, status);
    const elapsed = html.indexOf('aria-label="Tool duration: 2 s"', status);
    const timestamp = html.indexOf('<time ', status);
    assert.ok(status >= 0 && badge > status && elapsed > badge && timestamp > elapsed);
    assert.equal((html.match(/aria-label="Tool duration:/g) ?? []).length, 1);
    // TASK-1979: duration leads the right-hand meta group (band order).
    assert.match(html.slice(badge, elapsed), /ml-auto/);
  });
}

test("narrow cards show a completed call's result tokens in duration's slot (TASK-2004)", () => {
  const card = (c: ToolActivityCall) =>
    renderToStaticMarkup(<ClaudeToolCallCard call={c} defaultExpanded={false} groupViewLevel="minimal" />);
  // Completed with a size: duration only from 32rem up; tokens down to 19rem,
  // where a phone's card beside the bot rail keeps the room for its summary.
  const sized = card({ ...call, resultMeta: { totalTokens: 1234 } } as ToolActivityCall);
  assert.match(sized, /<span class="hidden @\[32rem\]\/tool-card:contents"><span aria-label="Tool duration: 2 s"/);
  assert.match(sized, /<span class="whitespace-nowrap @max-\[19rem\]\/tool-card:hidden [^"]*" title="[^"]*">1\.2k <span/);
  assert.doesNotMatch(sized, /hidden @\[32rem\]\/tool-card:inline/);
  // No measurable size: duration takes that slot, down to the same width.
  const unsized = card({ ...call, result: "" });
  assert.match(unsized, /<span class="contents @max-\[19rem\]\/tool-card:hidden"><span aria-label="Tool duration: 2 s"/);
  // Running: live timer stays, no tokens yet.
  const running = card({ ...call, status: "pending", durationMs: undefined });
  // (the timer mounts client-side; its slot stays visible at every width).
  assert.match(running, /<span class="ml-auto[^"]*"><span class="contents">/);
  assert.doesNotMatch(running, />[\d.~k]+ <span[^>]*>tok</);
});
