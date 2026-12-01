import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ToolCardHeaderMeta } from "./ToolCardHeaderInfo";
import type { ToolActivityCall } from "./activity/agentActivity";

test("running headers never stringify results; completed headers still show result size", () => {
  let serializations = 0;
  const call = {
    key: "cleanup-header", name: "Bash", status: "pending", createdAt: "2026-11-14T12:00:00Z",
    result: { toJSON: () => { serializations++; return { output: "hello" }; } },
  } as ToolActivityCall;
  renderToStaticMarkup(<ToolCardHeaderMeta call={call} />);
  assert.equal(serializations, 0);
  const html = renderToStaticMarkup(<ToolCardHeaderMeta call={{ ...call, status: "completed" }} />);
  assert.equal(serializations, 1);
  assert.match(html, /tokens?/);
});
