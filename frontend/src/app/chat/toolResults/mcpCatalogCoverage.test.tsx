import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import React from "react";
import ClaudeToolCallCard from "../ClaudeToolCallCard";
import { ChatStreamActionsContext, type ChatStreamActions } from "../stream/chatStreamActions";
import { TOOL_RESULT_BODIES, toolResultRendererId } from "./registry";
import { call, markup } from "./testRender";

// TASK-3551: every tool the BawtHub MCP server exposes gets a readable card.
// `mcpCatalogNames.json` is the server's full catalog (llm-bawt
// `mcp_server/catalog_contracts.py` TOOL_SUMMARIES, which llm-bawt's own
// catalog test keeps equal to the registered tools). Refresh it whenever a tool
// is added: a new name then fails here until it has a renderer or an entry below.
const catalog: { names: string[] } = JSON.parse(readFileSync(new URL("./mcpCatalogNames.json", import.meta.url), "utf8"));

// Tools that deliberately use the generic labelled-fields view (every density
// shows keys as labels, lists as rows; the exact JSON stays under Raw). Each
// entry needs a reason; a bespoke renderer later replaces the entry.
const genericFields: Readonly<Record<string, string>> = {
  admin_change: "Whether it worked, and BawtHub's own answer, read as labels.",
  avatar_animation: "Whether the move played, or the moves to pick from, read as labels.",
  avatar_preset: "The avatar, preset name and choices read fine as labels.",
  bots_grant_set: "Audit acknowledgement; the requested patch matters more than a before/after.",
  bots_profile_patch: "Audit acknowledgement; the requested patch matters more than a before/after.",
  browser_check_session: "Session state stays as returned without inferring connectivity.",
  bug_report: "A draft has its own row; a list of reports, or why none was written, reads as labels.",
  call_action: "What was done, or why not, reads as labels.",
  call_settings: "The setting, its value and what it was read as labels.",
  call_switch: "Whether the call moved, and to whom, reads as labels.",
  companion_memory_search: "Memory rows read as labelled fields.",
  companion_remember: "Short write acknowledgement.",
  computer_access_request: "Request acknowledgement; the card below it asks the user.",
  computer_use: "Status, computer and size read as labels.",
  context_get_recent: "Labelled message fields; rarely used.",
  dreams: "Dream rows, and one dream's text, read as labelled fields.",
  email_draft: "Draft id/subject acknowledgement.",
  email_read: "Message headers and body read as labelled fields.",
  email_search: "Result rows read as labelled fields.",
  email_send: "Send acknowledgement.",
  host_access_list: "Diagnostic: exact access fields for inspection.",
  inspect_bawthub_tasks: "Optional diagnostic tool.",
  messages_ignore_by_id: "Bare true/false acknowledgement (Yes/No).",
  messages_ignore_recent: "Count acknowledgement.",
  messages_ignore_since_minutes: "Count acknowledgement.",
  messages_preview_ignored: "Preview rows read as labelled fields.",
  messages_preview_since_minutes: "Preview rows read as labelled fields.",
  messages_restore_ignored: "Count acknowledgement.",
  ops_catalog_edit: "Catalog edit acknowledgement.",
  pdf_convert: "Conversion receipt fields.",
  playground_read: "Artifact rows, and one artifact's text, read as labelled fields.",
  playground_send: "Rendered natively as the Playground chat card.",
  provider_key: "Receipt: provider, key name, last 4 and what was done read as labels.",
  secret_request: "Request acknowledgement; never carries the secret.",
  system_stats: "Diagnostic: exact counters for inspection.",
  topic_report: "The daily report's settings and state read as labels.",
  ui_navigate: "Navigation acknowledgement.",
  usage_utility_rollup: "Diagnostic: exact usage counters.",
  youtube_analytics: "Metric fields read as labels.",
  youtube_channel: "Channel fields read as labels.",
  youtube_comments: "Comment rows read as labelled fields.",
  youtube_delete_video: "Delete acknowledgement.",
  youtube_update_video: "Update acknowledgement.",
  youtube_upload: "Upload receipt fields.",
  youtube_videos: "Video rows read as labelled fields.",
};

const full = (name: string) => `mcp__bawthub__${name}`;
const names = new Set(catalog.names);

test("the MCP catalog fixture is sorted, unique and covers every exemption", () => {
  assert.ok(names.size > 50, "catalog fixture looks truncated");
  assert.deepEqual(catalog.names, [...names].sort());
  for (const [name, reason] of Object.entries(genericFields)) {
    assert.ok(names.has(name), `Remove exemption for a tool no longer in the catalog: ${name}`);
    assert.ok(reason.trim(), `Give a reason for ${name}`);
  }
});

test("every MCP tool has a readable renderer or a reasoned generic-fields entry", () => {
  const problems: string[] = [];
  for (const name of catalog.names) {
    const id = toolResultRendererId(full(name));
    if (id !== undefined) {
      if (typeof TOOL_RESULT_BODIES[id] !== "function") problems.push(`${name}: ${id} has no body`);
      if (genericFields[name]) problems.push(`${name}: has renderer ${id}; remove its generic-fields entry`);
    } else if (!genericFields[name]) {
      problems.push(`${name}: add a renderer in toolResults/registry.tsx, or a reasoned entry in genericFields`);
    }
  }
  assert.equal(problems.length, 0, problems.join("\n"));
});

const noStream = () => { throw new Error("Unexpected stream action in static render"); };
const streamActions: ChatStreamActions = { getStreamsForBot: () => [], startStream: noStream, cancelStream: noStream, clearStream: noStream };

// The generic path must stay readable at Full too (the original home_look_at bug).
for (const name of Object.keys(genericFields).filter((n) => n !== "playground_send")) {
  test(`${name} opens in Full as labelled fields, not a JSON tree`, () => {
    const fixture = { ...call(full(name), { status: "ok", items: [{ title: "Example" }] }, { bot_id: "example" }), name: full(name) };
    const html = markup(
      <ChatStreamActionsContext.Provider value={streamActions}>
        <ClaudeToolCallCard call={fixture} defaultExpanded groupViewLevel="expanded" />
      </ChatStreamActionsContext.Provider>,
    );
    assert.match(html, /data-readable-fields="1"[\s\S]*Items[\s\S]*Example/, `${name} fell back to the JSON tree`);
  });
}
