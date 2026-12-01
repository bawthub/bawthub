import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { BotRecord } from "@/lib/useBots";
import { pinnedFirst, readHomePins, sortBotsByRecentActivity, toggleHomePin, visibleHomeBots } from "./homeBotGroups";

const bot = (slug: string, agent_backend?: string): BotRecord => ({ slug, agent_backend }) as BotRecord;

test("Home excludes hidden bots even when recently active, preserving roster and order", () => {
  const bots = [bot("al"), bot("snark"), bot("caid")];
  const visible = visibleHomeBots(bots, ["snark", "deleted-bot"]);
  const sorted = sortBotsByRecentActivity(visible, new Map([["snark", "2026-10-14T12:00:00Z"]]));
  assert.deepEqual(sorted.map((entry) => entry.slug), ["al", "caid"]);
  assert.deepEqual(bots.map((entry) => entry.slug), ["al", "snark", "caid"]);
  assert.deepEqual(visibleHomeBots(bots, ["al", "snark", "caid"]), []);
  assert.deepEqual(visibleHomeBots(bots, []), bots);
});

test("Home tolerates missing or malformed hidden-bot preferences", () => {
  const bots = [bot("snark")];
  for (const preference of [undefined, null, "snark", {}, 42]) {
    assert.deepEqual(visibleHomeBots(bots, preference), bots);
  }
});

test("Home sorts by latest activity without mutating saved-order fallbacks", () => {
  const saved = [bot("al"), bot("snark", "claude-code"), bot("caid"), bot("unseen")];
  const activity = new Map([
    ["snark", "2026-10-08T12:00:00Z"],
    ["caid", "2026-10-08T13:00:00Z"],
    ["unseen", "not-a-date"],
  ]);
  const sorted = sortBotsByRecentActivity(saved, activity);
  assert.deepEqual(sorted.map((entry) => entry.slug), ["caid", "snark", "al", "unseen"]);
  assert.deepEqual(saved.map((entry) => entry.slug), ["al", "snark", "caid", "unseen"]);
  assert.deepEqual(sortBotsByRecentActivity(saved, new Map()).map((entry) => entry.slug),
    saved.map((entry) => entry.slug));
});

test("Home puts working bots ahead of newer finished turns", () => {
  const saved = [bot("nova"), bot("codex"), bot("caid"), bot("snark"), bot("loopy")];
  const activity = new Map([
    ["nova", "2026-10-22T20:05:00Z"],
    ["codex", "2026-10-22T20:04:00Z"],
    ["caid", "2026-10-22T20:03:00Z"],
    ["snark", "2026-10-22T19:00:00Z"],
    ["loopy", "2026-10-22T18:00:00Z"],
  ]);
  const sorted = sortBotsByRecentActivity(saved, activity, new Set(["nova", "snark", "loopy"]));
  assert.deepEqual(sorted.map((entry) => entry.slug), ["nova", "snark", "loopy", "codex", "caid"]);
});

// TASK-1668: Home pins.
test("pinned bots lead Home, each partition keeps its activity order", () => {
  const bots = [bot("bot_a"), bot("bot_b"), bot("bot_c"), bot("bot_d")];
  const activity = new Map([["bot_a", "2026-10-14T12:00:00Z"], ["bot_c", "2026-10-14T11:00:00Z"]]);
  const sorted = sortBotsByRecentActivity(bots, activity, new Set(["bot_b"]));
  assert.deepEqual(sorted.map((b) => b.slug), ["bot_b", "bot_a", "bot_c", "bot_d"]);
  // A pinned idle bot is ahead of an unpinned working bot.
  assert.deepEqual(pinnedFirst(sorted, ["bot_d", "bot_c"]).map((b) => b.slug), ["bot_c", "bot_d", "bot_b", "bot_a"]);
  // Unpin restores plain activity order; no pins is the identity.
  assert.deepEqual(pinnedFirst(sorted, []).map((b) => b.slug), ["bot_b", "bot_a", "bot_c", "bot_d"]);
  // Pins for removed or hidden bots are ignored.
  assert.deepEqual(pinnedFirst(sorted, ["gone"]).map((b) => b.slug), ["bot_b", "bot_a", "bot_c", "bot_d"]);
});

test("saved Home pins tolerate malformed values and toggle cleanly", () => {
  for (const raw of [undefined, null, "bot_a", {}, 42]) assert.deepEqual(readHomePins(raw), []);
  assert.deepEqual(readHomePins(["bot_a", 3, "", "bot_a", null, "bot_b"]), ["bot_a", "bot_b"]);
  assert.deepEqual(toggleHomePin(["bot_a"], "bot_b"), ["bot_a", "bot_b"]);
  assert.deepEqual(toggleHomePin(["bot_a", "bot_b"], "bot_a"), ["bot_b"]);
  assert.deepEqual(toggleHomePin("junk", "bot_a"), ["bot_a"]);
});
