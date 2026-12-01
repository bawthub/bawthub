import assert from "node:assert/strict";
import test from "node:test";
import {
  changedTags,
  hasBotTag,
  isInactiveBot,
  isListedBot,
  isPrivateBot,
  isSearchableBot,
  isWorkEligibleBot,
  knownTags,
  withTag,
} from "./botTags";

const plain = { tags: [] };
const priv = { tags: ["private"] };
const legacyPrivate = { tags: [], include_in_global_search: false };
const noSearch = { tags: ["no_global_search"] };
const inactive = { tags: ["inactive"] };
const unreadable = { tags: null };
const role = { tags: ["coder"] };

test("unknown bots and unreadable tags fail restrictive for enforcement", () => {
  for (const bot of [null, undefined, {}, unreadable]) {
    assert.equal(knownTags(bot), null);
    assert.equal(isPrivateBot(bot), true);
    assert.equal(isInactiveBot(bot), true);
    assert.equal(isSearchableBot(bot), false);
    assert.equal(isWorkEligibleBot(bot), false);
    assert.equal(hasBotTag(bot, "inactive"), false);
  }
});

test("private comes from the tag or the legacy flag, and implies no global search", () => {
  assert.equal(isPrivateBot(plain), false);
  assert.equal(isPrivateBot(priv), true);
  assert.equal(isPrivateBot(legacyPrivate), true);
  assert.equal(isPrivateBot({ tags: [], include_in_global_search: true }), false);
  assert.equal(isSearchableBot(priv), false);
  assert.equal(isSearchableBot(legacyPrivate), false);
  assert.equal(isWorkEligibleBot(priv), false);
});

test("no_global_search hides from search only; inactive blocks work only", () => {
  assert.equal(isSearchableBot(noSearch), false);
  assert.equal(isWorkEligibleBot(noSearch), true);
  assert.equal(isSearchableBot(inactive), true);
  assert.equal(isWorkEligibleBot(inactive), false);
  assert.equal(isSearchableBot(plain), true);
  assert.equal(isWorkEligibleBot(plain), true);
  assert.equal(isWorkEligibleBot(role), true);
});

test("listing hides only bots known to be inactive", () => {
  assert.equal(isListedBot(inactive), false);
  assert.equal(isListedBot({ tags: ["coder", "inactive"] }), false);
  assert.equal(isListedBot(plain), true);
  assert.equal(isListedBot(priv), true);
  assert.equal(isListedBot(unreadable), true);
  assert.equal(isListedBot(null), true);
});

test("withTag toggles one slug and returns a sorted copy", () => {
  const tags = ["reviewer", "coder"];
  assert.deepEqual(withTag(tags, "inactive", true), ["coder", "inactive", "reviewer"]);
  assert.deepEqual(withTag(tags, "coder", true), ["coder", "reviewer"]);
  assert.deepEqual(withTag(tags, "coder", false), ["reviewer"]);
  assert.deepEqual(withTag(tags, "private", false), ["coder", "reviewer"]);
  assert.deepEqual(tags, ["reviewer", "coder"]);
});

test("changedTags sends a full set only when both sides are readable and differ", () => {
  assert.equal(changedTags(["a", "b"], ["b", "a"]), undefined);
  assert.equal(changedTags(null, ["a"]), undefined);
  assert.equal(changedTags(["a"], null), undefined);
  assert.equal(changedTags([], []), undefined);
  assert.deepEqual(changedTags(["b", "a"], ["a"]), ["a", "b"]);
  assert.deepEqual(changedTags([], ["private"]), []);
  assert.deepEqual(changedTags(["a", "c"], ["a", "b"]), ["a", "c"]);
});
