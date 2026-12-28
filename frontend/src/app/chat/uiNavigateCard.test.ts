import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ToolActivityCall } from "./activity/agentActivity";
import { isUiNavigateName, uiNavigateLink } from "./uiNavigateCard";

function call(over: Partial<ToolActivityCall>): ToolActivityCall {
  return {
    id: "t1", index: 0, iteration: 0, name: "mcp__bawthub__ui_navigate",
    arguments: { bot_id: "Helper", path: "/tasks?view=board", reason: "your board" },
    result: JSON.stringify({ outcome: "navigated", path: "/tasks?view=board", reason: "your board", message: "m" }),
    status: "completed", ...over,
  } as ToolActivityCall;
}

describe("ui_navigate chat link", () => {
  it("recognizes Claude and Codex tool names only", () => {
    assert.equal(isUiNavigateName("mcp__bawthub__ui_navigate"), true);
    assert.equal(isUiNavigateName("ui_navigate"), true);
    assert.equal(isUiNavigateName("mcp__bawthub__ui_other"), false);
  });

  it("reads the outcome and labels the page from the navigation catalog", () => {
    const link = uiNavigateLink(call({}));
    assert.equal(link?.outcome, "navigated");
    assert.equal(link?.path, "/tasks?view=board");
    assert.equal(link?.botId, "helper");
    assert.equal(link?.reason, "your board");
    assert.notEqual(link?.label, "/tasks");
  });

  it("reads an MCP content envelope", () => {
    const wrapped = call({ result: { content: [{ type: "text", text: JSON.stringify({ outcome: "offered", path: "/repos" }) }] } });
    assert.equal(uiNavigateLink(wrapped)?.outcome, "offered");
    assert.equal(uiNavigateLink(wrapped)?.path, "/repos");
  });

  it("keeps a link when the move wasn't confirmed, and none to a page that doesn't exist", () => {
    const answer = (outcome: string) => call({ result: JSON.stringify({ outcome, path: "/tasks" }) });
    assert.equal(uiNavigateLink(answer("unconfirmed"))?.outcome, "unconfirmed");
    assert.equal(uiNavigateLink(answer("no_page")), null);
  });

  it("links from the arguments while the call is running", () => {
    const link = uiNavigateLink(call({ status: "pending", result: undefined }));
    assert.equal(link?.outcome, null);
    assert.equal(link?.path, "/tasks?view=board");
  });

  it("shows nothing for refused calls or external paths", () => {
    assert.equal(uiNavigateLink(call({ error: true })), null);
    assert.equal(uiNavigateLink(call({ result: JSON.stringify({ error: "caller_unverified" }) })), null);
    assert.equal(uiNavigateLink(call({ status: "pending", result: undefined, arguments: { path: "https://example.com/" } })), null);
  });

  it("reads a task popup request without a path (TASK-3705)", () => {
    const link = uiNavigateLink(call({
      arguments: { bot_id: "helper", task: "task-7" },
      result: JSON.stringify({ outcome: "offered", task: "TASK-7", path: null }),
    }));
    assert.equal(link?.task, "TASK-7");
    assert.equal(link?.path, "");
    assert.equal(link?.label, "TASK-7");
  });
});
