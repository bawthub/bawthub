import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { retroProcess, summarizeRetro, type TaskRetro } from "@/lib/taskRetro";
import { TaskRetroBody } from "./TaskRetroSection";

const retro = (): TaskRetro => ({
  ...summarizeRetro([], 0, 0, new Map(), null),
  task: { shortId: "TASK-1", title: "t", status: "COMPLETED" },
  process: retroProcess("2026-11-01T00:00:00Z", "COMPLETED", [], [], [], null),
  warnings: ["Historical data is partial."],
});

test("compact summary keeps honesty cues and renders only the active tab", () => {
  const html = renderToStaticMarkup(<TaskRetroBody retro={retro()} />);
  assert.match(html, /Unmeasured/);
  assert.match(html, /Missing ≠ \$0/);
  assert.equal(html.match(/not actual cost through subscription/g)?.length, 1);
  assert.match(html, /1 measurement note/);
  assert.equal((html.match(/role="tabpanel"/g) ?? []).length, 1);
  assert.match(html, /aria-selected="true"[^>]*>Overview/);
  assert.match(html, /Gate attempts/);
  assert.match(html, /Created → completed/);
  assert.doesNotMatch(html, /No attributed turns/);
  assert.doesNotMatch(html, /\$0\.00/);
});
test("priced breakdown visibly discloses the GPT base-rate limitation", () => {
  const priced = retro();
  priced.totals.spend.subscription = 0.02;
  priced.totals.metrics.cost_usd = { value: 0.02, measured: 1, coverage: 100 };
  const html = renderToStaticMarkup(<TaskRetroBody retro={priced} initialTab="Breakdown" />);
  assert.match(html, /\$0\.02/);
  assert.match(html, /GPT subscription estimates using base rates exclude the cache-write premium/);
});

test("breakdown and notes tabs keep unavailable measurements and limitations", () => {
  const bd = renderToStaticMarkup(<TaskRetroBody retro={retro()} initialTab="Breakdown" />);
  assert.match(bd, /No attributed turns/);
  const notes = renderToStaticMarkup(<TaskRetroBody retro={retro()} initialTab="Notes" />);
  assert.match(notes, /Historical data is partial/);
  assert.match(notes, /no recorded quota-week snapshot/);
  assert.match(notes, /Missing usage is not \$0/);
});
