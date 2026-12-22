import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ToolCardHeaderSummary } from "./ToolCardHeaderInfo";
import type { ToolActivityCall } from "./activity/agentActivity";

// TASK-2614: a bare tool name has no namespace descriptor, so the header must
// not render the same argument summary as both descriptor and detail.
test("a bare tool's header shows its arguments once", () => {
  const call = {
    key: "tool-search-header", name: "tool_search", status: "pending",
    createdAt: "2026-11-24T12:00:00Z",
    arguments: { query: "select:companion_memory_search", max_results: 3 },
  } as unknown as ToolActivityCall;
  const html = renderToStaticMarkup(<ToolCardHeaderSummary call={call} />);
  const text = html.replace(/<[^>]+>/g, "\u0000");
  const visible = text.split("\u0000").filter((chunk) => chunk.includes("select:companion_memory_search"));
  assert.equal(visible.length, 1, html);
});

// TASK-3764: while the args are being written the title holds one fixed line,
// swapped once for the whole description; growing text never shows there.
const header = (args: unknown, over: Partial<ToolActivityCall> = {}) => renderToStaticMarkup(
  <ToolCardHeaderSummary call={{
    key: "draft-header", name: "Bash", status: "pending", createdAt: "2026-12-21T12:00:00Z", arguments: args, ...over,
  } as unknown as ToolActivityCall} />).replace(/<[^>]+>/g, "").trim();

test("a described-first draft goes from placeholder to the whole description", () => {
  const seen = [
    {}, { description: "Wri" }, { description: "Write notes" },
    { description: "Write notes", command: "cat" },
    { description: "Write notes", command: "cat > notes.txt" },
  ].map((args, argsSeq) => header(args, { argsSeq }));
  assert.deepEqual(seen, ["Writing command…", "Writing command…", "Writing command…", "Write notes", "Write notes"]);
});

test("a command-first draft holds the placeholder until the args are final", () => {
  const args = { command: "cat > notes.txt", description: "Write no" };
  assert.equal(header({ command: "cat" }, { argsSeq: 1 }), "Writing command…");
  assert.equal(header(args, { argsSeq: 2 }), "Writing command…");
  assert.match(header({ ...args, description: "Write notes" }), /Write notes/);
});

test("other tools hold a placeholder too, and an MCP description is not a label", () => {
  assert.equal(header({ file_path: "/tmp/a.txt", content: "one" }, { name: "Write", argsSeq: 1 }), "Writing…");
  assert.equal(header({ description: "Card body", title: "T" }, { name: "mcp__bawthub__tasks_create", argsSeq: 1 }), "Writing…");
  assert.equal(header({ description: "Find the bug", prompt: "Look" }, { name: "Agent", argsSeq: 1 }), "Find the bug");
});

test("a call stopped mid-draft shows what it had, not Writing", () => {
  const text = header({ command: "cat > notes.txt" }, { argsSeq: 3, status: "interrupted" });
  assert.doesNotMatch(text, /Writing/);
  assert.match(text, /notes\.txt/);
});
