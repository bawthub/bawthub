import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import JsonTree from "../tools/JsonTree";
import ClaudeToolCallCard from "./ClaudeToolCallCard";
import { ToolResponse } from "./toolResults/ToolRequestResponse";
import { call, markup } from "./toolResults/testRender";

const json = { query: "fixture", providers: ["fixture-provider"], count: 1,
  results: [{ title: "EXACT_NESTED_LEAF", snippet: "  literal indentation" }] };
const fixture = { ...call("fixture", json, { query: "fixture" }), name: "fixture_lookup" };

test("expanded generic JSON tool shares one Response/Expand-all row only on mobile", () => {
  const html = markup(<ClaudeToolCallCard call={fixture} defaultExpanded groupViewLevel="expanded" />);
  assert.equal(html.split('data-tool-response-label="1"').length - 1, 1);
  assert.match(html, /grid grid-cols-1 max-sm:grid-cols-\[minmax\(0,1fr\)_auto\]/);
  assert.match(html, /data-json-expand-controls/);
  assert.match(html, /max-sm:min-h-8/);
  // TASK-2057: no boxed Request pane; the Request footer row follows the response box.
  assert.match(html, /border-white\/\[0\.06\][^"]*\bpx-1 py-0\.5\b/);
  assert.ok(html.indexOf('data-tool-response="1"') < html.indexOf('data-tool-request="1"'));
  assert.doesNotMatch(html, /max-sm:p[xy]-/);
  assert.match(html, /results/);
  assert.match(html, />Raw</);
});

test("generic preview/plain/null responses retain exactly one label and their content", () => {
  for (const result of [json, "EXACT_TEXT", null, 42]) {
    const html = markup(<ClaudeToolCallCard call={{ ...fixture, result }} defaultExpanded={false} groupViewLevel="preview" />);
    assert.equal(html.split('data-tool-response-label="1"').length - 1, 1);
    assert.doesNotMatch(html, /grid grid-cols-1 max-sm:grid-cols-\[minmax/);
  }
});

test("plain and scalar expanded responses do not lose the Response label", () => {
  for (const result of ["EXACT_TEXT", null, "42", "null", "true", '"a string"']) {
    const html = markup(<ClaudeToolCallCard call={{ ...fixture, result }} defaultExpanded />);
    assert.equal(html.split('data-tool-response-label="1"').length - 1, 1);
  }
});

test("unrelated JSON inspectors retain default control spacing and tree state", () => {
  const html = markup(<JsonTree value={json} showExpandControls collapsed={1} />);
  assert.match(html, /mb-1\.5 flex/);
  assert.doesNotMatch(html, /max-sm:mb-|max-sm:min-h-|grid-cols-/);
  assert.match(html, /Expand all/);
});

test("default ToolResponse label remains unchanged; supplied-header path opts out", () => {
  assert.match(markup(<ToolResponse call={fixture}>EXACT</ToolResponse>), /data-tool-response-label="1"/);
  const html = markup(<ToolResponse call={fixture} label={false}>EXACT</ToolResponse>);
  assert.doesNotMatch(html, /data-tool-response-label/);
  assert.match(html, /EXACT/);
});
