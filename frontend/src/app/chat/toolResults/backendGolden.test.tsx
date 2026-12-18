/**
 * TASK-3398: every readable card reads what the backend really returns.
 *
 * `backendGolden.json` is llm-bawt's `tests/fixtures/tool_result_golden.json`:
 * each tool run through the real MCP server conversion on seeded data, in both
 * stored forms (`chat`: the chat-completions text, `agent`: the agent bridge's
 * structured content or text blocks). llm-bawt fails its own test when a shape
 * changes; the regenerated file is copied here, and this test then fails until
 * the parser reads the new shape. Never hand-edit the JSON.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import React from "react";
import { TOOL_RESULT_BODIES, toolResultRendererId } from "./registry";
import type { ToolResultRendererId } from "./summaries";
import { call, markup } from "./testRender";

type Golden = { cases: { tool: string; args: Record<string, unknown>; chat: string; agent: unknown }[] };
const read = (file: string): Golden => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
/** `backendGoldenPg.json` is `tests/fixtures/tool_result_golden_pg.json`: tools that read PostgreSQL. */
const golden: Golden = { cases: [...read("./backendGolden.json").cases, ...read("./backendGoldenPg.json").cases] };

/** Results llm-bawt does not produce (native SDK tools, external MCP servers). */
const NOT_LLM_BAWT: Partial<Record<ToolResultRendererId, string>> = {
  tool_search: "Claude SDK's native ToolSearch",
  browser: "Playwright MCP server",
  crawl_page: "crawl4ai MCP server",
};

/** Cards whose golden case is still to be written on TASK-3398. Only shrinks:
 * an entry that gains a golden fails the test until it is removed here. */
const PENDING: readonly ToolResultRendererId[] = [];

const FALLBACK = <div data-generic-fallback="1">generic body</div>;

test("every golden backend result renders its readable card on both stored paths", () => {
  for (const entry of golden.cases) {
    const id = toolResultRendererId(`mcp__bawthub__${entry.tool}`);
    assert.ok(id, `${entry.tool} has a golden but no registered card`);
    const Body = TOOL_RESULT_BODIES[id];
    for (const [path, result] of [["chat", entry.chat], ["agent", entry.agent]] as const) {
      const html = markup(<Body call={call(entry.tool, result, entry.args)} expanded fallback={FALLBACK} />);
      assert.doesNotMatch(html, /data-generic-fallback/, `${entry.tool} (${path} path) fell back to the raw view`);
    }
  }
});

test("every llm-bawt card has a golden result, and pending entries only shrink", () => {
  const covered = new Set(golden.cases.map((entry) => toolResultRendererId(`mcp__bawthub__${entry.tool}`)));
  for (const id of Object.keys(TOOL_RESULT_BODIES) as ToolResultRendererId[]) {
    if (NOT_LLM_BAWT[id]) continue;
    if (PENDING.includes(id)) {
      assert.ok(!covered.has(id), `${id} now has a golden; remove it from PENDING`);
    } else {
      assert.ok(covered.has(id), `${id} has a readable card but no backend golden result`);
    }
  }
});
