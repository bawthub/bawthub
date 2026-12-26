import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { ClaudeToolBodyFullscreen } from "../ClaudeToolCallCard";
import ToolResultDisclosure, { disclosureStatus } from "../ToolResultDisclosure";
import { prettyJson } from "../ToolResultInspector";
import { useAppStore } from "@/lib/useAppStore";
import { botsAvailableSummary, parseBotsAvailable } from "./botsResults";
import { TOOL_RESULT_BODIES, toolResultRendererId } from "./registry";
import { call, markup } from "./testRender";
import { TOOL_RESULT_PAGE_CHARS } from "../activity/toolResultApi";
import { shouldFetchComplete, toolResultFullKey } from "./useCompleteToolResult";
import { useSensedToolResult } from "./useSensedToolResult";

const user = useAppStore.getInitialState().selectedUser;
const key = (id: number) => toolResultFullKey(id, "bot-x", user);
const FALLBACK = <div data-generic-fallback="1">generic body</div>;

/** The real bots_list_available shape (synthetic values). */
const BOTS = {
  result: [
    { slug: "alpha", name: "Alpha", tags: ["coder"], capabilities: ["implement"], model: "m1@p1", provider: "p1", quota: "available",
      same_provider_as_caller: false,
      state: { turn: { kind: "idle", turn_id: null, started_at: null }, last_turn: { ended_at: "2026-10-20T09:00:00Z", status: "completed" },
        queued_deliveries: { count: 0, oldest_at: null }, gated: false, gate: null, pending_approvals: 0, session: { id: "s1" } } },
    { slug: "beta", name: "Beta", tags: ["reviewer"], capabilities: ["review"], model: "m2@p2", provider: "p2", quota: "unknown",
      same_provider_as_caller: true,
      state: { turn: { kind: "executing", turn_id: "t9", started_at: "2026-10-20T09:55:00Z" }, last_turn: null,
        queued_deliveries: { count: 2, oldest_at: "2026-10-20T09:56:00Z" }, gated: true, gate: {}, pending_approvals: 1, session: null } },
  ],
};

test("a cut JSON preview in a generic card renders from the complete record, formatted", () => {
  const full = JSON.stringify({ items: Array.from({ length: 40 }, (_, i) => ({ id: i, label: `row ${i}` })) });
  const preview = full.slice(0, 200);
  const meta = { recordId: 31, previewChars: 200, totalChars: full.length, complete: false, available: true };
  const c = { ...call("unrendered_tool", preview), resultMeta: meta };
  const cut = markup(<ClaudeToolBodyFullscreen call={c} />);
  assert.doesNotMatch(cut, /20 more under Raw/, "only the preview before the fetch lands");
  const whole = markup(<ClaudeToolBodyFullscreen call={c} />, [[key(31), full]]);
  // TASK-3605: the first rows, then one "Show N more" for the rest.
  assert.match(whole, /row 5[\s\S]*Show 34 more/, "the whole list, as labelled fields (TASK-3551)");
  assert.ok(!whole.includes(full), "not the one-line raw wall");
});

function SensedRawSource({ toolCall }: { toolCall: ReturnType<typeof call> }) {
  const sensed = useSensedToolResult(toolCall);
  return <pre>{typeof sensed.raw === "string" ? sensed.raw : JSON.stringify(sensed.raw)}</pre>;
}

test("generic Raw uses the exact bounded complete source already sensed for Response", () => {
  const full = '{"items":  [' + Array.from({ length: 40 }, (_, i) => `{"id": ${i}}`).join(",  ") + '], "tail": "FULLRAWTAIL"}';
  const preview = full.slice(0, 200);
  const c = { ...call("unrendered_tool", preview), resultMeta: {
    recordId: 31, previewChars: 200, totalChars: full.length, complete: false, available: true,
  } };
  assert.equal(markup(<SensedRawSource toolCall={c} />, [[key(31), full]]), `<pre>${full}</pre>`);
  assert.equal(markup(<SensedRawSource toolCall={c} />), `<pre>${preview}</pre>`);
  const huge = "x".repeat(70000);
  const bounded = { ...c, resultMeta: { ...c.resultMeta, totalChars: huge.length } };
  assert.equal(markup(<SensedRawSource toolCall={bounded} />, [[key(31), huge]]), `<pre>${preview}</pre>`, "an oversized cached result still belongs to the inspector");
});

test("only a cut result with a record, within the bound, is fetched inline", () => {
  const meta = { recordId: 32, previewChars: 10, totalChars: 1_000_000, complete: false, available: true };
  assert.equal(shouldFetchComplete(meta, TOOL_RESULT_PAGE_CHARS), false, "too large: the inspector pages it");
  assert.equal(shouldFetchComplete(meta), true, "readable renderers are unbounded");
  assert.equal(shouldFetchComplete({ ...meta, totalChars: 5000 }, TOOL_RESULT_PAGE_CHARS), true);
  assert.equal(shouldFetchComplete({ ...meta, totalChars: undefined }, TOOL_RESULT_PAGE_CHARS), false, "unknown size");
  assert.equal(shouldFetchComplete({ ...meta, recordId: undefined }), false);
  assert.equal(shouldFetchComplete({ ...meta, totalChars: 10 }), false, "not cut");
});

test("the disclosure says whether the full output is shown, cut, or failed to load", () => {
  const meta = { recordId: 33, previewChars: 2000, totalChars: 5400, complete: false, available: true };
  assert.equal(disclosureStatus(meta, true, false), "Full output shown · 5,400 chars");
  assert.equal(disclosureStatus(meta, false, false), "Showing first 2,000 of 5,400 chars");
  assert.equal(disclosureStatus(meta, false, true), "Showing first 2,000 of 5,400 chars · full output could not be loaded");
  assert.match(markup(<ToolResultDisclosure meta={meta} title="t" />, [[key(33), "x"]]), /Full output shown/);
  assert.match(markup(<ToolResultDisclosure meta={meta} title="t" />, [[key(33), new Error("boom")]]), /could not be loaded/);
});

test("the inspector indents complete JSON and leaves other text alone", () => {
  assert.equal(prettyJson('{"a":[1]}'), '{\n  "a": [\n    1\n  ]\n}');
  assert.equal(prettyJson('{"a": cut'), '{"a": cut');
  assert.equal(prettyJson("plain"), "plain");
});

test("an empty argument record reads as No arguments", () => {
  assert.match(markup(<ClaudeToolBodyFullscreen call={call("unrendered_tool", "ok", {})} />), /No arguments/);
});

test("bots_list_available renders one row per bot with turn, queue, approvals and gate", () => {
  const bots = parseBotsAvailable({ result: JSON.stringify([{ type: "text", text: JSON.stringify(BOTS) }]) })?.bots;
  assert.equal(bots?.length, 2);
  assert.deepEqual(bots?.map((b) => [b.slug, b.turn, b.queued, b.pendingApprovals, b.gated]),
    [["alpha", "idle", 0, 0, false], ["beta", "executing", 2, 1, true]]);
  const c = call("bots_list_available", BOTS);
  assert.equal(botsAvailableSummary(c), "2 bots · 1 working");
  const id = toolResultRendererId(c.name);
  assert.equal(id, "bots_list_available");
  const Body = TOOL_RESULT_BODIES[id!];
  const html = markup(<Body call={c} expanded={false} fallback={FALLBACK} />);
  assert.match(html, /data-tool-request="1"[\s\S]*No arguments/);
  assert.match(html, /data-tool-response="1"/);
  assert.ok(html.indexOf('data-bot-row="alpha"') < html.indexOf('data-tool-request="1"'), "response leads (TASK-2057)");
  assert.match(html, /data-bot-row="alpha"/);
  // TASK-2071: entries share a container-width auto-fill grid, both bots inside it.
  const grid = html.match(/<ul class="([^"]*)" data-bots-grid="[^"]*">([\s\S]*?)<\/ul>/);
  assert.ok(grid, "bots render inside the grid list");
  assert.match(grid![1], /grid-cols-\[repeat\(auto-fill,minmax\(min\(100%,14rem\),1fr\)\)\]/);
  assert.equal(grid![2].match(/data-bot-row=/g)?.length, 2);
  assert.match(html, />Idle</);
  assert.match(html, />Executing</);
  assert.match(html, /2 queued deliveries/);
  assert.match(html, /1 pending approval/);
  assert.match(html, />Gated</);
  assert.match(html, /title="m1@p1"[^>]*>· m1</);
  assert.match(html, /title="m2@p2"[^>]*>· m2</);
  assert.doesNotMatch(html, /quota unknown|quota available/);
  assert.match(markup(<Body call={call("bots_list_available", { nope: 1 })} expanded={false} fallback={FALLBACK} />), /data-generic-fallback/);
});

test("bots_list_available without state shows model and real quota, not fabricated availability", () => {
  const withoutState = { result: [
    { slug: "alpha", model: "m1@p1", provider: "p1", quota: "unknown" },
    { slug: "beta", model: "m2@p2", provider: "p2", quota: "exhausted" },
  ] };
  const bots = parseBotsAvailable(withoutState)?.bots;
  assert.equal(bots?.[0].turn, undefined);
  assert.equal(botsAvailableSummary(call("bots_list_available", withoutState)), "2 bots");
  const Body = TOOL_RESULT_BODIES.bots_list_available;
  const html = markup(<Body call={call("bots_list_available", withoutState)} expanded={false} fallback={FALLBACK} />);
  assert.doesNotMatch(html, />Unknown</);
  assert.doesNotMatch(html, /quota unknown/);
  assert.match(html, /title="m1@p1"[^>]*>· m1</);
  assert.match(html, /title="m2@p2"[^>]*>· m2</);
  assert.match(html, /quota exhausted/);
});

test("a cached full result over the inline bound never renders inline, even via a renderer's fallback", () => {
  // Malformed for the bots parser, so the dedicated body falls back to the generic one.
  const full = JSON.stringify({ unexpected: "x".repeat(70_000) });
  const preview = full.slice(0, 2000);
  const meta = { recordId: 34, previewChars: 2000, totalChars: full.length, complete: false, available: true };
  const c = { ...call("bots_list_available", preview), resultMeta: meta };
  const html = markup(<ClaudeToolBodyFullscreen call={c} />, [[key(34), full]]);
  assert.ok(html.length < 20_000, `rendered ${html.length} chars inline`);
  assert.ok(!html.includes("x".repeat(5000)), "the 70k text stays with the inspector");
});

test("missing turn state is not working or idle; a real ambiguous turn remains visible", () => {
  const unknown = { result: [{ ...BOTS.result[0], slug: "gamma", state: {} }, BOTS.result[1]] };
  assert.equal(parseBotsAvailable(unknown)?.bots[0].turn, undefined);
  assert.equal(botsAvailableSummary(call("bots_list_available", unknown)), "2 bots · 1 working");
  const idleAndMissing = { result: [BOTS.result[0], { ...BOTS.result[1], state: undefined }] };
  assert.equal(botsAvailableSummary(call("bots_list_available", idleAndMissing)), "2 bots");
  const ambiguous = { result: [{ ...BOTS.result[0], state: { turn: { kind: "ambiguous" } } }] };
  const Body = TOOL_RESULT_BODIES.bots_list_available;
  assert.match(markup(<Body call={call("bots_list_available", ambiguous)} expanded={false} fallback={FALLBACK} />), />Ambiguous</);
});
