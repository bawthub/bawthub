import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup, renderToReadableStream } from "react-dom/server";
import ToolDiffViewer from "./ToolDiffViewer";
import ActiveToolPreview from "./ActiveToolPreview";
import ClaudeToolCallCard from "./ClaudeToolCallCard";
import { ToolResultWrapContext } from "./toolResultWrapContext";
import { DEFAULT_TOOL_WRAP } from "./toolWrap";
import type { ToolActivityCall } from "./activity/agentActivity";

for (const fullscreen of [false, true]) {
  for (const wrap of [false, true]) {
    test(`diff ${fullscreen ? "fullscreen" : "inline"} follows wrap=${wrap}`, () => {
      const html = renderToStaticMarkup(<ToolResultWrapContext.Provider value={wrap}>
        <ToolDiffViewer oldValue="old line" newValue="new line" fullscreen={fullscreen} />
      </ToolResultWrapContext.Provider>);
      assert.match(html, wrap ? /whitespace-pre-wrap/ : /whitespace-pre/);
      assert.match(html, wrap ? /overflow-x-hidden/ : /overflow-x-auto/);
      if (!wrap) assert.doesNotMatch(html, /whitespace-pre-wrap|overflow-wrap:anywhere/);
    });
  }
}

const call: ToolActivityCall = {
  key: "wrap", name: "Bash", turnId: "t", messageId: "u", index: 1, iteration: 1,
  createdAt: "2026-10-18T17:00:00Z", status: "pending", result: null,
  arguments: { command: "a very long command that is longer than a phone is wide" },
};
for (const name of ["Bash", "shell"]) {
  test(`${name} command preview with wrap off scrolls sideways on phones and still wraps from md up`, () => {
    const html = renderToStaticMarkup(<ToolResultWrapContext.Provider value={false}>
      <ActiveToolPreview call={{ ...call, name }} />
    </ToolResultWrapContext.Provider>);
    assert.match(html, /[" ]whitespace-pre md:whitespace-pre-wrap/);
    assert.match(html, / overflow-x-auto [^"]*md:line-clamp-4/);
  });
}
for (const name of ["Edit", "MultiEdit"]) {
  test(`${name} exposes its per-card wrap control`, async () => {
    const stream = await renderToReadableStream(<ClaudeToolCallCard call={{ ...call, name, arguments: { file_path: "test.ts", old_string: "a", new_string: "b", edits: [] } }} defaultExpanded />);
    await stream.allReady;
    const html = await new Response(stream).text();
    // Wrap is on by default, so the control offers to switch back to scrolling.
    assert.match(html, DEFAULT_TOOL_WRAP ? /title="Scroll horizontally"/ : /title="Wrap lines"/);
  });
}
