import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { retroProcess, summarizeRetro } from "@/lib/taskRetro";
import { ProcessLedger, RetroSummaryView, retroCoverageNote, retroMoney } from "./RetroView";

test("empty retro states unmeasured rather than inventing dollars or quota", () => {
  const retro = summarizeRetro([], 0, 0, new Map(), null);
  const html = renderToStaticMarkup(<RetroSummaryView retro={retro} warnings={["Historical data is partial."]} />);
  assert.match(html, /Unmeasured/);
  assert.match(html, /known-attribution coverage/);
  assert.match(html, /Each metric shows its own coverage/);
  assert.match(html, /no recorded quota-week snapshot/);
  assert.match(html, /Historical data is partial/);
  assert.doesNotMatch(html, /\$0\.00/);
});
test("priced summary visibly discloses the GPT base-rate limitation", () => {
  const retro = summarizeRetro([], 0, 0, new Map(), null);
  retro.totals.metrics.cost_usd = { value: 0.02, measured: 1, coverage: 100 };
  const html = renderToStaticMarkup(<RetroSummaryView retro={retro} warnings={[]} />);
  assert.match(html, /\$0\.02/);
  assert.match(html, /GPT subscription estimates using base rates exclude the cache-write premium/);
});

test("unknown completion and unindexed gates render unavailable", () => {
  const process = retroProcess("2026-11-01T00:00:00Z", "COMPLETED", [], [], [], null);
  const html = renderToStaticMarkup(<ProcessLedger process={process} />);
  assert.match(html, /Created → completed/);
  assert.match(html, /Unavailable/);
  assert.match(html, /Gate attempts/);
  assert.match(html, /Initial reviews \/ rechecks/);
});

test("money shows cents, tiny amounts as <$0.01, and coverage only when partial", () => {
  assert.equal(retroMoney(7.5039), "$7.50");
  assert.equal(retroMoney(0.004), "<$0.01");
  assert.equal(retroMoney(0), "$0.00");
  assert.equal(retroMoney(null), "Unmeasured");
  assert.equal(retroCoverageNote(27, 32), "27/32 turns measured");
  assert.equal(retroCoverageNote(32, 32), null);
});
