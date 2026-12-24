import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import ActiveToolPreview, { ToolDraftPane, ToolDraftPreview } from "./ActiveToolPreview";
import ClaudeToolCallCard from "./ClaudeToolCallCard";
import { ToolResultWrapContext } from "./toolResultWrapContext";
import { BashBody } from "./toolBodies/BashBody";
import type { ToolActivityCall } from "./activity/agentActivity";
import { staticMarkup as renderToStaticMarkup } from "./toolResults/testRender";

const call: ToolActivityCall = {
  key: "active-preview", name: "Bash", turnId: "t", messageId: "u",
  createdAt: "2026-10-18T17:00:00Z", index: 1, iteration: 1,
  status: "pending", result: null,
  arguments: { description: "Create and independently verify the archive before preparing the approval list", command: "ssh -o BatchMode=yes backup-host 'verify-archive --all'" },
};

for (const name of ["Bash", "shell", "mcp__example__inspect"]) {
  test(`${name}: pending card uses input-first body without redundant running footer`, () => {
    const html = renderToStaticMarkup(<ClaudeToolCallCard call={{ ...call, name }} defaultExpanded />);
    assert.match(html, /data-active-tool-preview/);
    assert.doesNotMatch(html, /running…|>command<|max-h-\[1\.6em\]/);
    assert.match(html, /data-testid="tool-card-copy"/);
  });
}

test("header description is preserved while complete arguments are available on request disclosure", () => {
  const html = renderToStaticMarkup(<ClaudeToolCallCard call={call} defaultExpanded />);
  const description = (call.arguments as { description: string }).description;
  assert.match(html, new RegExp(`title="${description}\\n\\$ verify-archive --all"`));
  assert.ok(html.indexOf(description) < html.indexOf("data-active-tool-preview"));
  const body = renderToStaticMarkup(<ActiveToolPreview call={{ ...call, name: "mcp__example__inspect" }} expanded />);
  assert.doesNotMatch(body, /data-tool-request-full="1"/);
  assert.match(body, /data-tool-request="1"/);
  assert.match(body, /data-tool-response="1"[\s\S]*No response yet/);
});

// TASK-2094: the header carries status and timer; Request/Raw repeat the command.
for (const name of ["Bash", "shell"]) {
  test(`${name}: running card is its command block, output joins when it arrives`, () => {
    const running = renderToStaticMarkup(<ActiveToolPreview call={{ ...call, name }} expanded />);
    assert.match(running, /verify-archive/);
    assert.doesNotMatch(running, /data-tool-response|No response yet|Running|data-tool-request|>Raw</);
    const streaming = renderToStaticMarkup(<ActiveToolPreview call={{ ...call, name, result: "checked 3 of 9" }} />);
    assert.match(streaming, /verify-archive[\s\S]*Output[\s\S]*checked 3 of 9/);
    assert.doesNotMatch(streaming, /No response yet|data-tool-request|>Raw</);
  });
}

test("queued delivery stays a header row until it starts; then the usual body", () => {
  const send: ToolActivityCall = { ...call, name: "mcp__bawthub__bots_send_message", execTracked: true,
    arguments: { target_bot_id: "codex", message: "review please", task_id: "TASK-1" } };
  for (const level of ["minimal", "preview", null] as const) {
    const html = renderToStaticMarkup(<ClaudeToolCallCard call={send} defaultExpanded groupViewLevel={level} />);
    assert.match(html, />queued<\/span>/);
    assert.doesNotMatch(html, /tool-card-body|No response yet|data-tool-request/, `${level} stays collapsed`);
  }
  // A reader who chose Full still sees everything.
  assert.match(renderToStaticMarkup(<ClaudeToolCallCard call={send} defaultExpanded groupViewLevel="expanded" />), /data-tool-request/);
  const started = renderToStaticMarkup(<ClaudeToolCallCard call={{ ...send, executingAt: "2026-10-18T17:00:05Z" }} defaultExpanded groupViewLevel="preview" />);
  assert.match(started, /data-tool-request/);
});

for (const expanded of [false, true]) {
  test(`active ${expanded ? "expanded" : "preview"} copy stays in header, outside full-width input`, () => {
    const html = renderToStaticMarkup(<ClaudeToolCallCard call={call} defaultExpanded={expanded} groupViewLevel={expanded ? "expanded" : "preview"} />);
    const copyIndex = html.indexOf('data-testid="tool-card-copy"');
    assert.ok(copyIndex >= 0);
    assert.ok(copyIndex < html.indexOf("data-active-tool-preview"));
    assert.equal((html.match(/aria-label="Copy/g) ?? []).length, 1);
    const copyButton = html.match(/<button[^>]*data-testid="tool-card-copy"[^>]*>/)?.[0] ?? "";
    assert.match(copyButton, /\bp-0\.5\b/);
    assert.doesNotMatch(copyButton, /\b[hw]-11\b/);
    const body = renderToStaticMarkup(<ActiveToolPreview call={call} expanded={expanded} />);
    assert.doesNotMatch(body, /aria-label="Copy|\bpr-12\b/);
    assert.match(renderToStaticMarkup(<ActiveToolPreview call={{ ...call, name: "mcp__example__inspect" }} expanded={expanded} />), />Raw<\/button>/);
    assert.match(body, /px-1 py-0\.5/);
  });
}

test("preview wraps four input lines; full view removes the clamp", () => {
  const preview = renderToStaticMarkup(<ActiveToolPreview call={call} />);
  assert.match(preview, /line-clamp-4/);
  assert.match(preview, /whitespace-pre-wrap/);
  assert.match(preview, /overflow-wrap:anywhere/);
  assert.doesNotMatch(renderToStaticMarkup(<ActiveToolPreview call={call} expanded />), /line-clamp/);
});

test("shell array wrappers are canonicalized and structured arguments are preserved", () => {
  const shell = renderToStaticMarkup(<ActiveToolPreview call={{ ...call, name: "shell", arguments: { command: ["bash", "-lc", "pwd"] } }} />);
  assert.match(shell, /pwd/);
  assert.doesNotMatch(shell, /-lc/);
  const generic = renderToStaticMarkup(<ActiveToolPreview call={{ ...call, name: "mcp__example__inspect", arguments: { path: "/long/path", options: { deep: true }, count: 0, enabled: false } }} />);
  assert.match(generic, /path: \/long\/path/);
  assert.doesNotMatch(generic, /"deep"/, "nested values stay behind request disclosure in Med");
  const full = renderToStaticMarkup(<ActiveToolPreview call={{ ...call, name: "mcp__example__inspect", arguments: { path: "/long/path", options: { deep: true }, count: 0, enabled: false } }} expanded />).replace(/&quot;/g, '"');
  assert.doesNotMatch(full, /"deep": true|data-tool-request-full/);
  assert.match(full, /count: 0/);
  assert.doesNotMatch(full, /"enabled": false/);
});

test("queued calls keep header queue status without duplicating it below", () => {
  const html = renderToStaticMarkup(<ClaudeToolCallCard call={{ ...call, execTracked: true }} defaultExpanded />);
  assert.match(html, /data-active-tool-preview/);
  assert.match(html, />queued<\/span>/);
  assert.doesNotMatch(html, /queued…/);
});

for (const status of ["completed", "interrupted"] as const) {
  test(`${status} cards retain their existing result rendering`, () => {
    const html = renderToStaticMarkup(<ClaudeToolCallCard call={{ ...call, status, result: "archive verified" }} defaultExpanded />);
    assert.doesNotMatch(html, /data-active-tool-preview/);
    assert.match(html, /command/);
    if (status === "completed") assert.match(html, /archive verified/);
  });
}

test("agent containers retain their dedicated body", () => {
  const html = renderToStaticMarkup(<ClaudeToolCallCard call={{ ...call, name: "Agent" }} defaultExpanded />);
  assert.doesNotMatch(html, /data-active-tool-preview/);
});

test("while a command is written, Med follows its newest line; Full shows the taller pane", () => {
  const draft = { ...call, argsSeq: 3 };
  const med = renderToStaticMarkup(<ClaudeToolCallCard call={draft} defaultExpanded={false} groupViewLevel="preview" />);
  assert.match(med, /data-tool-draft-preview[\s\S]*justify-end[\s\S]*verify-archive/);
  assert.doesNotMatch(med, /line-clamp-4/);
  const full = renderToStaticMarkup(<ClaudeToolCallCard call={draft} defaultExpanded groupViewLevel="expanded" />);
  assert.match(full, /data-tool-draft-pane[\s\S]*verify-archive/);
  assert.doesNotMatch(full, /data-tool-draft-preview/);
});

// TASK-3965: every view of a command follows the wrap value on phones, and wraps from md up.
for (const [view, element] of Object.entries({
  "draft preview": <ToolDraftPreview call={call} />,
  "draft pane": <ToolDraftPane call={call} />,
  "running preview": <ActiveToolPreview call={call} />,
  "running full": <ActiveToolPreview call={call} expanded />,
  finished: <BashBody call={{ ...call, status: "completed", result: "ok" }} />,
})) {
  test(`${view}: a command follows the wrap value on phones only`, () => {
    const render = (wrap: boolean) => renderToStaticMarkup(
      <ToolResultWrapContext.Provider value={wrap}>{element}</ToolResultWrapContext.Provider>);
    assert.match(render(false), /[" ]whitespace-pre md:whitespace-pre-wrap md:\[overflow-wrap:anywhere\]/);
    assert.match(render(true), /[" ]whitespace-pre-wrap \[overflow-wrap:anywhere\]/);
    assert.doesNotMatch(render(true), /[" ]whitespace-pre[ "]/);
  });
}

test("the draft view shows any tool's text as it is written", () => {
  const html = renderToStaticMarkup(<ToolDraftPreview call={{ ...call, name: "Write", argsSeq: 3, arguments: { file_path: "/tmp/a.txt", content: "one\ntwo" } }} />);
  assert.match(html, /content: one\ntwo/);
});
