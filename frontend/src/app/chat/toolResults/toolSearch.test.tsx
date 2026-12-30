import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import type { ToolActivityCall } from "../activity/agentActivity";
import ClaudeToolCallCard from "../ClaudeToolCallCard";
import { toolDetail } from "../toolMeta";
import { staticMarkup } from "./testRender";
import { parseToolSearch, toolSearchSummary } from "./toolSearchResults";

const ref = (tool_name: string) => ({ type: "tool_reference", tool_name });
const call = (args: unknown, result: unknown, extra: Partial<ToolActivityCall> = {}): ToolActivityCall => ({
  key: "ts", name: "ToolSearch", turnId: "t", messageId: "m", index: 1, iteration: 1,
  createdAt: "2026-11-02T00:00:00Z", status: "completed", arguments: args, result, ...extra,
});

test("parses tool_reference lists (also as JSON text) and the no-match string", () => {
  assert.deepEqual(parseToolSearch([ref("mcp__srv__media_add")])?.tools,
    [{ id: "mcp__srv__media_add", label: "Media add", namespace: "srv MCP" }]);
  assert.equal(parseToolSearch(JSON.stringify([ref("mcp__srv__a"), ref("mcp__srv__b")]))?.tools.length, 2);
  assert.deepEqual(parseToolSearch("No matching deferred tools found"), { tools: [] });
  assert.equal(parseToolSearch("something else"), null);
  assert.equal(parseToolSearch([{ type: "text", text: "x" }]), null);
});

test("header summary names every loaded tool, keeps keyword context", () => {
  assert.equal(toolSearchSummary(call({ query: "select:mcp__srv__media_add,mcp__srv__media_queue" },
    [ref("mcp__srv__media_add"), ref("mcp__srv__media_queue")])), "Loaded Media add, Media queue");
  assert.equal(toolSearchSummary(call({ query: "select:mcp__srv__media_add" }, [ref("mcp__srv__media_add")])), "Loaded Media add");
  assert.equal(toolSearchSummary(call({ query: "slack send" }, [ref("mcp__s__a"), ref("mcp__s__b")])), "Loaded A, B for “slack send”");
  assert.equal(toolSearchSummary(call({ query: "nope" }, "No matching deferred tools found")), "No matching tools");
  assert.equal(toolDetail(call({ query: "select:mcp__srv__media_add" }, [ref("mcp__srv__media_add")])), "Loaded Media add");
});

test("body is compact chips with exact ids, notes misses, keeps Raw; errors fall back", () => {
  const html = staticMarkup(<ClaudeToolCallCard defaultExpanded groupViewLevel="expanded"
    call={call({ query: "select:mcp__srv__media_add,mcp__srv__gone" }, [ref("mcp__srv__media_add")])} />);
  assert.match(html, /data-tool-search="1"/);
  assert.match(html, /title="mcp__srv__media_add"/);
  assert.match(html, /loaded, not run/);
  assert.match(html, /Not found: mcp__srv__gone/);
  assert.match(html, />Raw</);
  const empty = staticMarkup(<ClaudeToolCallCard defaultExpanded groupViewLevel="expanded" call={call({ query: "zzz" }, "No matching deferred tools found")} />);
  assert.match(empty, /data-tool-search-empty="1"/);
  const failed = staticMarkup(<ClaudeToolCallCard defaultExpanded groupViewLevel="expanded" call={call({ query: "x" }, "boom", { error: true } as Partial<ToolActivityCall>)} />);
  assert.doesNotMatch(failed, /data-tool-search/);
});
