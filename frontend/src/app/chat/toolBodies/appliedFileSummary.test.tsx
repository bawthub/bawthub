import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import type { ToolActivityCall } from "../activity/agentActivity";
import ClaudeToolCallCard from "../ClaudeToolCallCard";
import { markup } from "../toolResults/testRender";
import { appliedFileSummary, fileBasename } from "./appliedFileSummary";

const PATH = "/home/example/dev/agent-skills/bawthub-mcp/references/sessions-delivery.md";

function native(name: string, args: unknown, extra: Partial<ToolActivityCall> = {}): ToolActivityCall {
  return { key: name, name, turnId: "t", messageId: "m", index: 1, iteration: 1,
    createdAt: "2026-11-05T00:00:00Z", status: "completed", arguments: args, result: "updated successfully", ...extra };
}

const edit = { file_path: PATH, old_string: "a\nb", new_string: "a\nc\nd\ne\nf\ng" };

test("appliedFileSummary counts applied Edit/MultiEdit/Write and returns null otherwise", () => {
  assert.deepEqual(appliedFileSummary(native("Edit", edit)), { filePath: PATH, added: 5, removed: 1 });
  assert.deepEqual(appliedFileSummary(native("MultiEdit", { file_path: PATH, edits: [edit, edit] })), { filePath: PATH, added: 10, removed: 2 });
  assert.deepEqual(appliedFileSummary(native("Write", { file_path: PATH, content: "x\ny\nz" })), { filePath: PATH, added: 3, removed: 0 });
  assert.equal(appliedFileSummary(native("Edit", edit, { status: "pending", result: undefined })), null);
  assert.equal(appliedFileSummary(native("Edit", edit, { error: true })), null);
  assert.equal(appliedFileSummary(native("Edit", edit, { status: "interrupted" })), null);
  assert.equal(appliedFileSummary(native("Edit", edit, { result: "" })), null);
  assert.equal(appliedFileSummary(native("Read", { file_path: PATH })), null);
  assert.equal(fileBasename(PATH), "sessions-delivery.md");
  assert.equal(fileBasename("C:\\repo\\a.ts"), "a.ts");
  assert.equal(fileBasename("plain.md"), "plain.md");
});

// TASK-2907 supersedes TASK-2051: the header shows the full path (directory
// truncates first, filename stays whole); counts follow and never shrink.
test("applied Edit header shows the full path and counts; copy and title keep the full path", () => {
  for (const density of ["minimal", "preview", "expanded"] as const) {
    const html = markup(<ClaudeToolCallCard call={native("Edit", edit)} defaultExpanded={false} groupViewLevel={density} />);
    const head = html.slice(html.indexOf("tool-card-head"), html.indexOf("tool-card-body") === -1 ? undefined : html.indexOf("tool-card-body"));
    assert.match(head, /data-tool-file-summary="1"/);
    assert.match(head, />\/home\/example\/dev\/agent-skills\/bawthub-mcp\/references\/</, "directory displayed");
    assert.match(head, />sessions-delivery\.md</);
    assert.match(head, />\+5</);
    assert.match(head, />−1</);
    assert.ok(head.indexOf("sessions-delivery.md<") < head.indexOf(">+5<"), "counts follow the filename");
    assert.match(head, new RegExp(`title="${PATH}"`));
    assert.match(head, new RegExp(`aria-label="Copy path ${PATH}"`));
  }
});

// TASK-3737: a header is one line at every width. The path truncates in the row
// with one copy button on narrow cards; only an open card adds the full path line.
test("collapsed cards keep the path in the row; open narrow cards add the full path", () => {
  for (const density of ["minimal", "preview"] as const) {
    const html = markup(<ClaudeToolCallCard call={native("Edit", edit)} defaultExpanded={false} groupViewLevel={density} />);
    assert.doesNotMatch(html, /data-tool-path-line/);
    assert.match(html, /data-tool-inline-path="1" class="flex min-w-0"/);
    assert.doesNotMatch(html.match(/class="tool-card-head[^"]*"/)![0], /flex-wrap/);
    assert.match(html, /aria-label="Copy path [^"]*"[^>]*@max-\[32rem\]\/tool-card:hidden/);
  }
  const open = markup(<ClaudeToolCallCard call={native("Edit", edit)} defaultExpanded groupViewLevel="expanded" />);
  const line = open.slice(open.indexOf('data-tool-path-line="1"'));
  assert.match(line, /^data-tool-path-line="1" class="[^"]*@\[32rem\]\/tool-card:hidden/);
  assert.match(line, new RegExp(`break-all[^>]*>${PATH}<`));
});

test("failed and running Edit headers are unchanged (no file summary)", () => {
  for (const c of [native("Edit", edit, { error: true }), native("Edit", edit, { status: "pending", result: undefined })]) {
    const html = markup(<ClaudeToolCallCard call={c} defaultExpanded={false} groupViewLevel="preview" />);
    assert.doesNotMatch(html, /data-tool-file-summary/);
    assert.doesNotMatch(html, /data-tool-path-line/);
  }
});
