import assert from "node:assert/strict";
import test, { after } from "node:test";
import React from "react";
import { renderToStaticMarkup as renderStatic } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
after(() => queryClient.clear());
const renderToStaticMarkup = (element: React.ReactNode) => renderStatic(
  <QueryClientProvider client={queryClient}>{element}</QueryClientProvider>,
);
import { ReasoningBody, LIVE_REASONING_MAX_CHARS, liveReasoningTail } from "./ReasoningBody";
import { ReasoningLane, ReasoningSurface } from "../ReasoningLane";
import { ReasoningPane } from "./ReasoningPane";
import ReasoningActivityContent from "../ReasoningActivityContent";

const longReasoning = `EARLIER_ONLY\n${"Checking **options** with `code`.\n\n".repeat(6000)}`.slice(0, 175_980) + "\nLATEST_ONLY";
const renderBody = (reasoning: string, streaming: boolean, reasoningBursts?: string[]) =>
  renderToStaticMarkup(<ReasoningBody reasoning={reasoning} streaming={streaming} reasoningBursts={reasoningBursts} className="test-body" />);

function assertBounded(html: string) {
  assert.match(html, /LATEST_ONLY/);
  assert.doesNotMatch(html, /EARLIER_ONLY/);
  assert.doesNotMatch(html, /Showing the latest part/);
  assert.ok(html.length < LIVE_REASONING_MAX_CHARS * 2);
  assert.doesNotMatch(html, /<strong>|<code/);
}

test("176k live reasoning renders only an escaped plain-text tail", () => {
  assertBounded(renderBody(longReasoning, true));
  const html = renderBody("<script>alert(1)</script> **literal**", true);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /literal/);
  assert.doesNotMatch(html, /\*\*literal\*\*/);
  assert.doesNotMatch(html, /<script|<strong>/);
});

test("live reasoning divides status lines and dims all but the newest (TASK-3129)", () => {
  const html = renderBody("First line.\nSecond line.\n\nThird line.", true);
  assert.equal(html.match(/data-reasoning-segment="prior"/g)?.length, 2);
  assert.equal(html.match(/data-reasoning-segment="current"/g)?.length, 1);
  assert.match(html, /opacity-55[^>]*>.*Second line/);
  assert.match(html, /"current"[^>]*>.*Third line/);
});

test("tail budget holds across chunk updates without changing canonical input", () => {
  const original = longReasoning;
  for (let end = 1000; end < original.length; end += 1000) {
    const snapshot = original.slice(0, end);
    assert.ok(liveReasoningTail(snapshot).length <= LIVE_REASONING_MAX_CHARS);
    assert.ok(snapshot.endsWith(liveReasoningTail(snapshot)));
  }
  assert.equal(longReasoning, original);
});

test("tail avoids a split surrogate pair and covers exact limit/empty input", () => {
  assert.equal(liveReasoningTail(""), "");
  const exact = "a".repeat(LIVE_REASONING_MAX_CHARS);
  assert.equal(liveReasoningTail(exact), exact);
  assert.equal(liveReasoningTail(`😀${"x".repeat(LIVE_REASONING_MAX_CHARS - 1)}`), "x".repeat(LIVE_REASONING_MAX_CHARS - 1));
  assert.doesNotMatch(renderBody(exact, true), /Showing the latest/);
});

test("live burst rendering has one aggregate budget, not one budget per burst", () => {
  assertBounded(renderBody(longReasoning, true, Array.from({ length: 50 }, () => longReasoning)));
});

test("completion restores all plain text and preserves separate burst whitespace", () => {
  const html = renderBody(longReasoning, false);
  assert.match(html, /EARLIER_ONLY/);
  assert.match(html, /LATEST_ONLY/);
  assert.match(html, /Checking options with code/);
  assert.doesNotMatch(html, /\*\*options\*\*/);
  assert.doesNotMatch(html, /Showing the latest|<strong|<code/);
  const earlier = "**earlier**\n\n    keep  spaces";
  const latest = "**latest**\n\tkeep tabs";
  const bursts = renderBody(`${earlier}\n${latest}`, false, [earlier, latest]);
  // TASK-3172: settled reasoning keeps the streamed per-line rows and hairlines.
  assert.ok(bursts.includes("    keep  spaces"));
  assert.ok(bursts.includes("\tkeep tabs"));
  // TASK-3167: settled reasoning is uniformly dim; nothing re-brightens.
  assert.doesNotMatch(bursts, /opacity-100|opacity-45/);
  assert.equal(bursts.match(/opacity-55/g)?.length, 4);
  assert.equal(bursts.match(/border-b border-white\/10/g)?.length, 3);
  const live = renderBody(`${earlier}\n${latest}`, true);
  assert.equal(live.match(/data-reasoning-segment/g)?.length, bursts.match(/data-reasoning-segment/g)?.length);
  assert.match(html, /opacity-55/);
  assert.doesNotMatch(bursts, /<strong|<pre|<code/);
});

test("inline remains bounded after answer content starts and collapses at completion", () => {
  assertBounded(renderToStaticMarkup(<ReasoningLane reasoning={longReasoning} streaming hasContent />));
  const completed = renderToStaticMarkup(<ReasoningLane reasoning={longReasoning} streaming={false} hasContent />);
  assert.doesNotMatch(completed, /EARLIER_ONLY|LATEST_ONLY/);
});

test("floating surface bounds canonical reasoning plus all bursts", () => {
  assertBounded(renderToStaticMarkup(<ReasoningSurface reasoning={longReasoning}
    reasoningBursts={[longReasoning, longReasoning]} live open variant="floating" />));
  const collapsed = renderToStaticMarkup(<ReasoningSurface reasoning={longReasoning} live open={false} variant="floating" />);
  assert.ok(collapsed.length < 5000);
});

test("reading pane in the reply uses the same display budget", () => {
  assertBounded(renderToStaticMarkup(<ReasoningPane reasoning={longReasoning} botId="sample-bot" turnStreaming runStreaming />));
});

test("a thought folds to a two-line preview as soon as its run ends", () => {
  const live = renderToStaticMarkup(<ReasoningPane reasoning={"First line\nSecond line\nThird"} botId="sample-bot-2" runStreaming />);
  assert.match(live, /data-reasoning-pane="live"/);
  const done = renderToStaticMarkup(<ReasoningPane reasoning={"First line\nSecond line\nThird"} botId="sample-bot-3" turnStreaming runStreaming={false} />);
  assert.match(done, /data-reasoning-pane="closed"/);
  assert.match(done, /Thought/);
  assert.match(done, /First line Second line</);
  assert.doesNotMatch(done, /words/);
});

test("completed inline, floating and activity reasoning strip syntax into escaped text", () => {
  const reasoning = "**literal**\n\n    spaces\n[link](https://example.com) ![image](https://example.com/image) TASK-1919 <b>tag</b>";
  const activity = { parts: [{ key: "r", kind: "reasoning" as const, text: reasoning, offset: null }], calls: [], ordered: false };
  const surfaces = [
    <ReasoningSurface key="inline" reasoning={reasoning} live={false} open />,
    <ReasoningSurface key="floating" reasoning={reasoning} live={false} open variant="floating" />,
    <ReasoningActivityContent key="activity" activity={activity} />,
  ];
  for (const surface of surfaces) {
    const html = renderToStaticMarkup(surface);
    // TASK-3172: settled text keeps its streamed one-row-per-line layout.
    // The activity panel renders its own single block.
    if (surface.key === "activity") assert.match(html, /literal\n\n {4}spaces\nlink image TASK-1919/);
    else {
      assert.match(html, />literal</);
      assert.match(html, /> {4}spaces</);
      assert.match(html, />link image TASK-1919/);
    }
    // The invisible docked width probe is intentionally outside this display-only scope.
    const display = html.match(/<div class="[^"]*whitespace-pre-wrap[^"]*">([\s\S]*?)<\/div>/)?.[1];
    assert.ok(display);
    assert.doesNotMatch(display, /\*\*literal\*\*|\[link\]|!\[image\]/);
    assert.match(html, /&lt;b&gt;tag&lt;\/b&gt;/);
    assert.doesNotMatch(html, /<strong|<a[ >]|<img|<b[ >]|<code|<pre|href=|src=/);
  }
});
