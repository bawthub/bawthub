import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import ToolCardBodyFrame from "./ToolCardBodyFrame";
import ActiveToolPreview from "./ActiveToolPreview";
import type { ToolActivityCall } from "./activity/agentActivity";

for (const expanded of [false, true]) {
  test(`active ${expanded ? "expanded" : "preview"} frame has no padding outside the dark content`, () => {
    const html = renderToStaticMarkup(<ToolCardBodyFrame expanded={expanded} autoPreview={!expanded} activePreview onExpand={() => {}}>content</ToolCardBodyFrame>);
    const classes = html.match(/class="([^"]+)"/)![1];
    assert.doesNotMatch(classes, /\bp[xytrbl]?-\S+/);
    assert.match(classes, /border-t/);
  });
  test(`non-active ${expanded ? "expanded" : "preview"} frame uses compact content padding`, () => {
    const html = renderToStaticMarkup(<ToolCardBodyFrame expanded={expanded} autoPreview={false} onExpand={() => {}}>content</ToolCardBodyFrame>);
    assert.match(html, /tool-card-body p-1 /);
  });
}

test("active dark surface owns content padding without a nested panel", () => {
  const call: ToolActivityCall = { key: "padding", name: "Bash", turnId: "t", messageId: "u", index: 1, iteration: 1, createdAt: "2026-10-18T17:00:00Z", status: "pending", result: null, arguments: { command: "pwd" } };
  const html = renderToStaticMarkup(<ActiveToolPreview call={call} />);
  const classes = html.match(/class="([^"]+)"/)![1];
  assert.match(classes, /bg-slate-950\/60/);
  assert.match(classes, /px-1 py-0\.5/);
  assert.doesNotMatch(classes, /\bpr-/);
  assert.doesNotMatch(classes, /rounded/);
  assert.equal((html.match(/bg-slate-950\/60/g) ?? []).length, 1, "only the outer surface paints a dark panel");
  // TASK-2094: a running shell card is just its command block (status lives in the header).
  assert.match(html, /\$ <\/span><code/);
  assert.doesNotMatch(html, /data-tool-response|data-tool-request/);
});
