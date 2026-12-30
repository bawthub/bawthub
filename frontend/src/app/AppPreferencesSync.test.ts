import assert from "node:assert/strict";
import { test } from "node:test";

import { repairedSelection, serverSelectionPatch } from "./AppPreferencesSync";

test("a stale server-saved user never re-selects after the gate (TASK-1337)", () => {
  const server: Record<string, unknown> = {
    "bawthub-selected-bot": "snark",
    "bawthub-selected-user": "stale-or-deleted-user",
    "avatar-model-path": "/models/a.vrm",
  };
  const get = <T,>(key: string, fallback: T): T => (key in server ? (server[key] as T) : fallback);

  const patch = serverSelectionPatch(get);
  assert.deepEqual(patch, { selectedBot: "snark", selectedAvatarModel: "/models/a.vrm" });
  assert.equal("selectedUser" in patch, false);
});

test("empty server prefs produce an empty patch", () => {
  assert.deepEqual(serverSelectionPatch(<T,>(_key: string, fallback: T) => fallback), {});
});

const listed = [{ slug: "fixture-other", aliases: [] }, { slug: "fixture-new", aliases: ["fixture_old"] }];

test("a saved retired slug follows its bot instead of the first bot (TASK-1900)", () => {
  assert.equal(repairedSelection("fixture_old", listed, listed), "fixture-new");
});

test("a valid saved bot is left alone, an unknown one falls back", () => {
  assert.equal(repairedSelection("fixture-new", listed, listed), null);
  assert.equal(repairedSelection("fixture-gone", listed, listed), "fixture-other");
  assert.equal(repairedSelection("", listed, listed), "fixture-other");
});

test("with no valid saved bot, a coordinator opens before the first bot; a saved choice wins (TASK-4069)", () => {
  const bots = [{ slug: "fixture-reviewer", aliases: [], capabilities: ["review"] },
    { slug: "fixture-desk", aliases: [], capabilities: ["coordinate"] }];
  assert.equal(repairedSelection("", bots, bots), "fixture-desk");
  assert.equal(repairedSelection("fixture-gone", bots, bots), "fixture-desk");
  assert.equal(repairedSelection("fixture-reviewer", bots, bots), null);
  const unread = bots.map((b) => ({ ...b, capabilities: null }));
  assert.equal(repairedSelection("", unread, unread), "fixture-reviewer");
});

test("unreadable aliases leave a saved unmatched slug untouched", () => {
  const unread = listed.map((b) => ({ ...b, aliases: null }));
  assert.equal(repairedSelection("fixture_old", unread, unread), null);
});

test("an alias to an inactive bot keeps that bot, never an unrelated one", () => {
  const all = [...listed, { slug: "fixture-asleep", aliases: ["fixture_nap"] }];
  assert.equal(repairedSelection("fixture_nap", listed, all), "fixture-asleep");
  assert.equal(repairedSelection("fixture-asleep", listed, all), null);
  assert.equal(repairedSelection("fixture_nap", listed, all.map((b) => ({ ...b, aliases: null }))), null);
});
