import assert from "node:assert/strict";
import test from "node:test";

import type { BotSkillsView, HarnessCapabilities, ResolvedSkill, SkillAssignment, SkillCatalogEntry } from "./api";
import {
  addableSkills,
  botCountLabel,
  modeLabel,
  originLabel,
  botSkillsHref,
  budgetLabel,
  emptyUsageLabel,
  budgetSegments,
  formatTokens,
  harnessCaveats,
  isNearCap,
  matchesFilter,
  matchesQuery,
  rowState,
  segmentHue,
  SEGMENT_HUES,
  skillUsage,
  skipReasonLabel,
} from "./model";

const entry = (over: Partial<ResolvedSkill>): ResolvedSkill => ({
  ref: "one",
  mode: "enable",
  origin: "bot",
  position: 0,
  source: "ambient",
  applied: true,
  reason: null,
  tokens: null,
  content_sha: null,
  ...over,
});

const skill = (ref: string): SkillCatalogEntry => ({
  ref, name: ref, description: "", source: "ambient", token_estimate: 1, content_sha: null,
  file_count: 1, assignments: { bot: 0, tag: 0 }, global_mode: null,
});

const tagRule = (scope_id: string, mode: SkillAssignment["mode"] = "disable"): SkillAssignment => ({
  scope_type: "tag",
  scope_id,
  skill_ref: "one",
  mode,
  position: 0,
  updated_by: null,
});

const caps = (over: Partial<HarnessCapabilities>): HarnessCapabilities => ({
  harness: "fixture",
  supported: true,
  injection: "persistent",
  listing: "allow_list",
  reinject_on_resume: "yes",
  ...over,
});

test("token figures keep one decimal in thousands; caps read round", () => {
  assert.equal(formatTokens(850), "850");
  assert.equal(formatTokens(3300), "3.3k");
  assert.equal(formatTokens(16000), "16.0k");
  assert.equal(budgetLabel(16000, 25000), "16.0k / 25k");
  assert.equal(budgetLabel(500, 12500), "500 / 12.5k");
});

test("the list budget bar appears only near the cap", () => {
  assert.equal(isNearCap(19_999, 25_000), false);
  assert.equal(isNearCap(20_000, 25_000), true);
  assert.equal(isNearCap(10, 0), false);
});

test("caveat chips come from capability data, not the harness name", () => {
  assert.deepEqual(harnessCaveats(caps({})), []);
  assert.deepEqual(
    harnessCaveats(caps({ harness: "h2", injection: "until_first_compaction", reinject_on_resume: "unverified" })).map((c) => c.key),
    ["injection", "resume"],
  );
  const lossy = caps({ harness: "h2", injection: "until_first_compaction", reinject_on_resume: "unverified" });
  assert.deepEqual(harnessCaveats(lossy, "enable"), []);
  assert.deepEqual(harnessCaveats(lossy, "disable"), []);
  assert.equal(harnessCaveats(lossy, "inject").length, 2);
  const dead = caps({ harness: "h3", supported: false, injection: "not_applied" });
  const unsupported = harnessCaveats(dead);
  assert.equal(harnessCaveats(dead, "disable").length, 1, "an unsupported harness says so whatever the mode");
  assert.equal(unsupported.length, 1);
  assert.match(unsupported[0].text, /^h3 · skills not applied$/);
});

test("a skill with no entry is on by default", () => {
  const state = rowState(undefined, ["coder"], []);
  assert.deepEqual(state, { mode: "enable", kind: "unassigned", tag: null, tagRuleExists: false, clearLabel: null });
});

test("an entry from a tag is inherited and names the tag", () => {
  const state = rowState(entry({ origin: "tag:reviewer", mode: "inject" }), ["reviewer"], [tagRule("reviewer", "inject")]);
  assert.equal(state.kind, "inherited");
  assert.equal(state.tag, "reviewer");
  assert.equal(state.mode, "inject");
  assert.equal(state.clearLabel, null);
});

test("a bot row is an override; resetting it names the tag only when one of the bot's tags has a rule", () => {
  assert.equal(rowState(entry({ mode: "disable" }), ["coder"], [tagRule("coder")]).clearLabel, "Reset to tag");
  // A rule on a tag the bot doesn't carry does not reach it.
  assert.equal(rowState(entry({ mode: "disable" }), ["coder"], [tagRule("reviewer")]).clearLabel, "Clear");
  assert.equal(rowState(entry({}), [], []).kind, "override");
});

test("an entry from the all-bots rule is its own kind, and a bot row over it resets to it", () => {
  const state = rowState(entry({ origin: "global", mode: "disable" }), ["coder"], [], "disable");
  assert.equal(state.kind, "global");
  assert.equal(state.clearLabel, null);
  assert.equal(rowState(entry({ mode: "enable" }), [], [], "disable").clearLabel, "Reset to all bots");
  // A tag rule sits between them, so resetting lands on the tag.
  assert.equal(rowState(entry({ mode: "enable" }), ["coder"], [tagRule("coder")], "disable").clearLabel, "Reset to tag");
});

test("origin and mode labels for read-only rule lines", () => {
  assert.equal(originLabel("global"), "all bots rule");
  assert.equal(originLabel("tag:coder"), "tag coder");
  assert.deepEqual(["disable", "enable", "inject"].map((m) => modeLabel(m as "disable")), ["Off", "On", "Injected"]);
});

test("the Add skill picker offers catalog skills without an own row, filtered by search", () => {
  const catalog = ["one", "two", "three"].map((ref) => skill(ref));
  const entries = [entry({ ref: "one" }), entry({ ref: "two", origin: "tag:coder" })];
  assert.deepEqual(addableSkills(catalog, entries, "").map((s) => s.ref), ["two", "three"]);
  assert.deepEqual(addableSkills(catalog, entries, "thr").map((s) => s.ref), ["three"]);
});

const view = (slug: string, entries: ResolvedSkill[]): BotSkillsView => ({
  slug,
  locked: false,
  harness: "fixture",
  bundle: null,
  capabilities: caps({}),
  caps: { per_skill: 12000, total: 25000 },
  tags: [],
  entries,
  catalog_unreadable: false,
  manifest: null,
});

test("usage counts applied injects and disables; an enable is not an exception", () => {
  const usage = skillUsage([
    view("a", [entry({ ref: "x", mode: "inject", tokens: 10 }), entry({ ref: "y", mode: "disable" })]),
    view("b", [
      entry({ ref: "x", mode: "disable" }),
      entry({ ref: "y" }),
      entry({ ref: "z", mode: "inject", applied: false, reason: "over_cap" }),
      entry({ ref: "w", mode: "disable", applied: false, reason: "catalog_unreadable" }),
    ]),
  ]);
  assert.deepEqual(usage.get("x"), { injected: ["a"], disabled: ["b"] });
  assert.deepEqual(usage.get("y"), { injected: [], disabled: ["a"] });
  assert.equal(usage.get("z"), undefined);
  assert.equal(usage.get("w"), undefined);

  assert.equal(matchesFilter(usage.get("x"), "injected"), true);
  assert.equal(matchesFilter(usage.get("y"), "injected"), false);
  assert.equal(matchesFilter(usage.get("y"), "disabled"), true);
  assert.equal(matchesFilter(usage.get("z"), "default"), true);
  assert.equal(matchesFilter(usage.get("z"), "all"), true);
});

test("counts over partial data read as a lower bound, never as none", () => {
  assert.equal(botCountLabel(1, 0), "1 bot");
  assert.equal(botCountLabel(0, 0), "0 bots");
  assert.equal(botCountLabel(0, 1), "0+ bots");
  assert.equal(botCountLabel(2, 3), "2+ bots");
  assert.equal(emptyUsageLabel(0), "On for every bot");
  assert.equal(emptyUsageLabel(1), "No exceptions on any readable bot");
});

test("search matches ref, name and description", () => {
  const skill: SkillCatalogEntry = {
    ref: "peer-review", name: "Peer review", description: "Risk tiers and verdicts", source: "ambient",
    token_estimate: 1, content_sha: null, file_count: 1, assignments: { bot: 0, tag: 0 }, global_mode: null,
  };
  assert.equal(matchesQuery(skill, "VERDICT"), true);
  assert.equal(matchesQuery(skill, "  "), true);
  assert.equal(matchesQuery(skill, "deploy"), false);
});

test("budget segments are the admitted injected entries, with distinct cycling hues", () => {
  const segments = budgetSegments([
    entry({ ref: "a", mode: "inject", tokens: 5 }),
    entry({ ref: "b", mode: "inject", tokens: 9, applied: false, reason: "over_cap" }),
    entry({ ref: "c" }),
  ]);
  assert.deepEqual(segments, [{ ref: "a", tokens: 5 }]);
  assert.notEqual(segmentHue(0), segmentHue(1));
  assert.equal(segmentHue(SEGMENT_HUES.length), segmentHue(0));
});

test("skip reasons read as copy and unknown ones degrade to words", () => {
  assert.equal(skipReasonLabel(null), null);
  assert.match(skipReasonLabel("over_cap") ?? "", /cap/);
  assert.match(skipReasonLabel("no_effect") ?? "", /no effect/);
  assert.match(skipReasonLabel("catalog_unreadable") ?? "", /catalog unreadable/);
  assert.equal(skipReasonLabel("brand_new_reason"), "brand new reason");
});

test("the Skills panel link opens the bot editor's Skills tab", () => {
  assert.equal(botSkillsHref("a b"), "/bots?bot=a%20b&tab=skills#skills");
});
