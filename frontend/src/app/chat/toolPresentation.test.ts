import assert from "node:assert/strict";
import test from "node:test";

import {
  displayToolName,
  isMcpStyleToolName,
  isMcpToolName,
  normalizeToolName,
  parseNamespacedToolName,
  summarizeScalarArgs,
  toolNamespaceDescriptor,
} from "./toolPresentation";
import { DEFAULT_TOOL_META, getToolMeta } from "./toolRegistry";

test("parseNamespacedToolName parses MCP tool names", () => {
  const parsed = parseNamespacedToolName("mcp__bawthub__messages_get");
  assert.deepEqual(parsed, {
    prefix: "mcp",
    namespace: "bawthub",
    tool: "messages_get",
  });
});

test("displayToolName strips namespace prefixes", () => {
  assert.equal(displayToolName("mcp__bawthub__messages_get"), "messages_get");
  assert.equal(displayToolName("Read"), "Read");
});

test("toolNamespaceDescriptor labels MCP servers clearly", () => {
  assert.equal(toolNamespaceDescriptor("mcp__bawthub__messages_get"), "bawthub MCP");
  assert.equal(toolNamespaceDescriptor("Read"), "");
});

test("isMcpToolName detects MCP namespaced tools", () => {
  assert.equal(isMcpToolName("mcp__bawthub__messages_get"), true);
  assert.equal(isMcpToolName("Read"), false);
});

test("summarizeScalarArgs prioritizes the most useful scalar fields", () => {
  const summary = summarizeScalarArgs({
    limit: 2,
    bot_id: "codex",
    unused: { nested: true },
    query: "tool cards",
  });

  // TASK-3605: subjects read alone; paging knobs and internal IDs stay in the request.
  assert.equal(summary, "tool cards · codex");
  assert.equal(summarizeScalarArgs({ task_id: "cmxv8bpjo00440muqarpjx7pt", path: "/reviews", max_chars: 8000 }), "/reviews");
  assert.equal(summarizeScalarArgs({ bot_id: "botA", status: "IN_PROGRESS", agent_bot_id: "botB" }), "botA · IN_PROGRESS · agent bot id botB");
});

test("normalizeToolName gives Claude and Codex one routing name (TASK-1984)", () => {
  assert.equal(normalizeToolName("mcp__bawthub__tasks_get"), "tasks_get");
  assert.equal(normalizeToolName("tasks_get"), "tasks_get");
  assert.equal(normalizeToolName("shell"), "Bash");
  assert.equal(normalizeToolName("exec_command"), "Bash");
  assert.equal(normalizeToolName("image_view"), "Read");
  assert.equal(normalizeToolName("web_search"), "WebSearch");
  assert.equal(normalizeToolName("Read"), "Read");
  // Aliases are Codex natives only: a prefixed MCP tool keeps its own name.
  assert.equal(normalizeToolName("mcp__bawthub__web_search"), "web_search");
});

test("isMcpStyleToolName accepts both MCP forms, never built-ins or Codex natives", () => {
  for (const name of ["mcp__bawthub__tasks_get", "mcp__fixture__unknown", "tasks_get", "bots_send_message", "browser_snapshot"]) {
    assert.equal(isMcpStyleToolName(name), true, name);
  }
  for (const name of ["Read", "Bash", "ToolSearch", "Skill", "shell", "exec_command", "file_change", "web_search", "image_view", "fixture"]) {
    assert.equal(isMcpStyleToolName(name), false, name);
  }
});

test("getToolMeta resolves Codex aliases and both MCP forms to one registry entry", () => {
  assert.equal(getToolMeta("shell"), getToolMeta("Bash"));
  assert.equal(getToolMeta("image_view"), getToolMeta("Read"));
  assert.equal(getToolMeta("tasks_get"), getToolMeta("mcp__bawthub__tasks_get"));
  assert.equal(getToolMeta("tasks_get").inputFirst, true);
  assert.equal(getToolMeta("SomeUnknownTool"), DEFAULT_TOOL_META);
  assert.equal(getToolMeta("ToolSearch").family, "harness");
  assert.equal(getToolMeta("file_change").noWrap, true);
  assert.equal(getToolMeta("Agent").container, true);
});

test("tool families: prefixes, MCP servers and legacy names pick the family color", () => {
  const cases: Array<[string, string]> = [
    ["Bash", "shell"], ["exec", "shell"], ["bash", "shell"],
    ["Write", "file"], ["Edit", "file"], ["Glob", "search"],
    ["WebSearch", "web"], ["mcp__bawthub__web_search", "web"], ["mcp__crawl4ai__md", "web"],
    ["mcp__playwright__browser_click", "browser"], ["browser_snapshot", "browser"],
    ["mcp__bawthub__tasks_update", "tasks"], ["steps_add", "tasks"], ["TodoWrite", "tasks"],
    ["mcp__bawthub__bots_send_message", "messaging"], ["SendMessage", "messaging"],
    ["mcp__bawthub__working_memory_update", "memory"], ["messages_find", "memory"], ["context_recall", "memory"],
    ["mcp__bawthub__ops_run", "ops"], ["Skill", "harness"], ["mcp__bawthub__self_tail", "harness"],
    ["Agent", "agents"], ["mcp__bawthub__generate_image", "other"],
  ];
  for (const [name, family] of cases) assert.equal(getToolMeta(name).family, family, name);
  assert.equal(getToolMeta("tasks_get").inputFirst, true);
  assert.equal(getToolMeta("Bash").defaultWrap, undefined); // TASK-2009: shell output follows the global wrap setting
  assert.equal(getToolMeta("Write").pathDetail, true);
});
