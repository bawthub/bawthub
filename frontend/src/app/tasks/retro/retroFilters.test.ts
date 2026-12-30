import assert from "node:assert/strict";
import test from "node:test";
import { parseRetroView, presetOf, presetRange, retroQueryString, stepRange, withPreset, withRetroView } from "./retroFilters";
import { retroTurnMatcher, summarizeRetro, type RetroTurn } from "@/lib/taskRetro";

const now = new Date("2026-12-03T12:00:00Z"); // a Thursday

test("default is this Monday–Sunday week; legacy ?week= still opens", () => {
  assert.deepEqual(parseRetroView(new URLSearchParams(), now), { from: "2026-11-30", to: "2026-12-06", bots: [], roles: [] });
  assert.deepEqual(parseRetroView(new URLSearchParams("week=2026-11-23"), now).from, "2026-11-23");
  assert.equal(parseRetroView(new URLSearchParams("from=2026-12-02&to=2026-12-01"), now).from, "2026-11-30");
});
test("presets round-trip, URL keeps bots and known roles only", () => {
  const view = { ...presetRange("7d", now), bots: ["al"], roles: ["coder"] };
  assert.equal(presetOf(view, now), "7d");
  const parsed = parseRetroView(new URLSearchParams(retroQueryString(view) + "&roles=coder,boss"), now);
  assert.deepEqual(parsed, view);
  assert.deepEqual(stepRange(view, -1), { ...view, from: "2026-11-20", to: "2026-11-26" });
});
test("choosing Custom range from any preset keeps its dates, stays custom through a reload, and a preset ends it", () => {
  for (const preset of ["week", "7d", "30d"] as const) {
    const before = { ...presetRange(preset, now), bots: ["al"], roles: [] };
    const chosen = withPreset(before, "custom", now);
    assert.deepEqual([presetOf(chosen, now), chosen.from, chosen.to], ["custom", before.from, before.to]);
    const url = withRetroView(new URLSearchParams("taskModal=TASK-1&by=models"), chosen);
    assert.deepEqual(parseRetroView(url, now), chosen);
    assert.equal(url.get("taskModal"), "TASK-1");
    assert.equal(retroQueryString(chosen), retroQueryString(before)); // the same figures: nothing to load again
    assert.equal(presetOf(stepRange(chosen, -1), now), "custom");
    const back = withPreset(chosen, preset, now);
    assert.deepEqual(back, before);
    assert.equal(withRetroView(url, back).get("range"), null);
  }
});
test("matcher filters by bot and inferred role; a REVIEW delivery is a reviewer turn", () => {
  const tags = new Map([["al", ["coder"]], ["snark", ["coordinator"]]]);
  const t = (bot_id: string, message_kind: string | null = null) => ({ bot_id, message_kind });
  const coder = retroTurnMatcher({ bots: [], roles: ["coder"] }, tags);
  assert.deepEqual([t("al"), t("snark"), t("al", "REVIEW")].map(coder), [true, false, false]);
  const reviewer = retroTurnMatcher({ bots: ["al"], roles: ["reviewer"] }, tags);
  assert.deepEqual([t("al", "REVIEW"), t("snark", "REVIEW")].map(reviewer), [true, false]);
  assert.equal(summarizeRetro([] as RetroTurn[], 0, 0, tags, null).byRole.length, 0);
});
