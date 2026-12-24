import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { ClaudeToolBodyFullscreen } from "../ClaudeToolCallCard";
import { readableResultRequest } from "./readableResultRequest";
import { LONG_REQUEST, READABLE_REQUEST_EXAMPLES } from "./readableRequestFixtures";
import { TOOL_RESULT_BODIES, toolResultRendererId } from "./registry";
import { ToolReadableRequest } from "./ToolRequestResponse";
import { markup } from "./testRender";

const requestMarker = 'data-tool-readable-request="1"';
const responseMarker = 'data-tool-response="1"';
const footerMarker = 'data-tool-request="1"';

for (const { name, call, label, value } of READABLE_REQUEST_EXAMPLES) {
  test(`${name} shows the full allowlisted request once, before its custom response, with Raw last`, () => {
    const html = markup(<ClaudeToolBodyFullscreen call={call} />);
    const start = html.indexOf(requestMarker);
    const response = html.indexOf(responseMarker);
    assert.ok(start >= 0 && start < response && response < html.indexOf('>Raw<'));
    // TASK-2645: no second Request disclosure in the footer.
    assert.equal(html.indexOf(footerMarker), -1);
    assert.equal(html.match(/aria-label="Request"/g)?.length, 1);
    const section = html.slice(start, response);
    // TASK-3199: the card header's one button copies the request.
    assert.doesNotMatch(section, /aria-label="Copy/);
    assert.ok(section.includes(label));
    assert.ok(section.includes(value));
    assert.doesNotMatch(section, /line-clamp|truncate|font-mono/);
    assert.match(section, /overflow-wrap:anywhere/);
  });
}

test("each result renderer has a readable request fixture or an explicit request exception", () => {
  // These bodies customize the response only. Their request remains in the
  // existing disclosure; do not promote arbitrary write or project inputs.
  const requestExceptions = [
    ["bots_send_message", "bots_send_message"],
    ["projects", "projects_update"],
    ["secret_show", "secret_show"], // Its card already shows the label and username.
    ["steps_write", "steps_update"],
    ["tasks_reviews", "tasks_reviews_add"],
    ["tasks_write", "tasks_update"],
  ] as const satisfies ReadonlyArray<readonly [keyof typeof TOOL_RESULT_BODIES, string]>;
  const covered = new Set(READABLE_REQUEST_EXAMPLES.map(({ call }) => toolResultRendererId(call.name)));
  for (const [renderer, name] of requestExceptions) {
    assert.equal(toolResultRendererId(name), renderer);
    assert.equal(readableResultRequest({ name, arguments: {} }), null);
    assert.ok(!covered.has(renderer), `${renderer} should not have both a fixture and an exception`);
    covered.add(renderer);
  }
  assert.deepEqual(covered, new Set(Object.keys(TOOL_RESULT_BODIES)));
});

test("recall supports flat, wrapped and historical JSON arguments, with no token or unknown field in the readable request", () => {
  const args = { query: LONG_REQUEST, sources: ["memories", "tool_args"], task_ids: ["TASK-42"],
    output_tokens: 1000, handle: "CONTINUATION-MUST-STAY-RAW", api_key: "MUST-STAY-RAW" };
  for (const input of [args, { request: args }, JSON.stringify({ request: args })]) {
    const request = readableResultRequest({ name: "context_recall", arguments: input });
    assert.deepEqual(request?.fields, [
      { label: "Question", value: LONG_REQUEST },
      { label: "Sources", value: "Memories, Attempted commands" },
      { label: "Tasks", value: "TASK-42" }, { label: "Output token limit", value: "1000" },
      { label: "Page", value: "Expand earlier recall" },
    ]);
  }
});

test("the action caption shows only when a request has no field to read", () => {
  const section = (name: string, args: unknown) => markup(
    <ToolReadableRequest {...readableResultRequest({ name, arguments: args })!} />);
  assert.doesNotMatch(section("context_recall", { query: LONG_REQUEST }), /Recall earlier context|<p/);
  assert.doesNotMatch(section("tasks_get_context", { task_id: "TASK-42" }), /Read a task briefing|<p/);
  assert.match(section("tasks_get_context", { task_id: "TASK-42" }), /<dt class="shrink-0[^>]*>Task</);
  assert.match(section("home_audio_devices", {}), />List speakers<\/p>/);
  assert.match(section("browser_close", {}), />Close the browser page<\/p>/);
  assert.match(section("context_recall", { query: "" }), />Recall earlier context<\/p>/);
});

test("recorded redaction is preserved and arbitrary operation arguments are not promoted", () => {
  assert.deepEqual(readableResultRequest({ name: "mcp__bawthub__ops_run", arguments: {
    operation: "fixture.inspect", args: { password: "do-not-promote-legacy-value", key: "[REDACTED]" },
    idempotency_key: "opaque-id",
  } })?.fields, [{ label: "Operation", value: "fixture.inspect" }]);
  assert.deepEqual(readableResultRequest({ name: "messages_find", arguments: { query: "before [REDACTED] after" } })?.fields,
    [{ label: "Search", value: "before [REDACTED] after" }]);
});

test("explicit false and zero scope survive; absent inputs do not manufacture a scope", () => {
  assert.deepEqual(readableResultRequest({ name: "tasks_list", arguments: {} })?.fields, []);
  assert.deepEqual(readableResultRequest({ name: "working_memory_list", arguments: { include_archived: false } })?.fields,
    [{ label: "Include archived items", value: "No" }]);
  assert.deepEqual(readableResultRequest({ name: "messages_context", arguments: { before: 0, after: 2 } })?.fields,
    [{ label: "Messages before", value: "0" }, { label: "Messages after", value: "2" }]);
});
