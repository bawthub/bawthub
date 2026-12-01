import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ContextTrendSnapshot } from "@/app/tools/api";
import { TrendColumns } from "./TrendChart";

// TASK-1595: a lone snapshot must look like one bar, not a full-width box.
const snapshot = (id: string): ContextTrendSnapshot => ({
  turn_id: id, bot_id: "bot", created_at: "2026-10-27T10:00:00Z", session_start: "clean",
  resident_tokens: 100, resident_source: "claude_sdk_context", cli_total_tokens: 100, tool_result_tokens: 0,
  categories: [{ name: "Skills", tokens: 100, is_deferred: false }],
});

function columns(count: number) {
  const series = Array.from({ length: count }, (_, i) => snapshot(`t${i}`));
  const html = renderToStaticMarkup(createElement(TrendColumns, { series, selectedId: "t0", onSelect: () => {} }));
  return [...html.matchAll(/<button[^>]*class="([^"]*)"/g)].map((m) => m[1].split(" "));
}

// TASK-1677: missing older data is a labelled gap, and same-day starts stay distinct.
test("a coverage gap renders as a labelled column before the bars", () => {
  const series = [snapshot("t0")];
  const html = renderToStaticMarkup(createElement(TrendColumns, {
    series, selectedId: "t0", onSelect: () => {}, gap: "Not tracked before Oct 27",
  }));
  assert.ok(html.indexOf("data-trend-gap") < html.indexOf("<button"), html);
  assert.match(html, /Not tracked before Oct 27/);
  const none = renderToStaticMarkup(createElement(TrendColumns, { series, selectedId: "t0", onSelect: () => {} }));
  assert.doesNotMatch(none, /data-trend-gap/);
});

test("several starts on one day show the date once and a time on every bar", () => {
  const at = (id: string, iso: string) => ({ ...snapshot(id), created_at: iso });
  const series = [at("a", "2026-10-27T10:00:00Z"), at("b", "2026-10-27T13:30:00Z"), at("c", "2026-10-28T09:00:00Z")];
  const html = renderToStaticMarkup(createElement(TrendColumns, { series, selectedId: "a", onSelect: () => {} }));
  const labels = [...html.matchAll(/<button[\s\S]*?<\/button>/g)].map((m) => m[0]);
  assert.equal(labels.length, 3);
  assert.doesNotMatch(labels[0], /class="invisible"/);
  assert.match(labels[1], /class="invisible"/); // same day as the previous bar
  assert.doesNotMatch(labels[2], /class="invisible"/);
  const times = labels.map((label) => label.match(/<span>([^<]+)<\/span><\/span><\/button>$/)?.[1]);
  assert.equal(new Set(times).size, 3, JSON.stringify(times));
});

for (const count of [1, 2, 12]) {
  test(`${count} snapshot column(s) keep a fixed width instead of stretching`, () => {
    const classes = columns(count);
    assert.equal(classes.length, count);
    for (const list of classes) {
      assert.ok(list.includes("w-12") && list.includes("shrink-0"), list.join(" "));
      assert.ok(!list.includes("flex-1"), list.join(" "));
    }
  });
}
