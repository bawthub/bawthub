import assert from "node:assert/strict";
import test from "node:test";
import { parseRetroView, presetOf, presetRange, retroQueryString, stepRange } from "./retroFilters";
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
test("matcher filters by bot and inferred role; a REVIEW delivery is a reviewer turn", () => {
  const tags = new Map([["al", ["coder"]], ["snark", ["coordinator"]]]);
  const t = (bot_id: string, message_kind: string | null = null) => ({ bot_id, message_kind });
  const coder = retroTurnMatcher({ bots: [], roles: ["coder"] }, tags);
  assert.deepEqual([t("al"), t("snark"), t("al", "REVIEW")].map(coder), [true, false, false]);
  const reviewer = retroTurnMatcher({ bots: ["al"], roles: ["reviewer"] }, tags);
  assert.deepEqual([t("al", "REVIEW"), t("snark", "REVIEW")].map(reviewer), [true, false]);
  assert.equal(summarizeRetro([] as RetroTurn[], 0, 0, tags, null).byRole.length, 0);
});
