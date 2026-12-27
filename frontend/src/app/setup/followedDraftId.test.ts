import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_DRAFT } from "./FirstBotPanel";
import { withFollowedId } from "./followedDraftId";

const typed = { ...EMPTY_DRAFT, name: "Garden Helper" };
const taken = [{ slug: "garden-helper" }];

test("TASK-3861: a followed ID moves on when the bot list arrives after the name", () => {
  const early = withFollowedId(typed, [], null);
  assert.equal(early.slug, "garden-helper");
  assert.equal(withFollowedId(early, taken, null).slug, "garden-helper-2");
});

test("TASK-3861: trying again reaches the bot an unfinished attempt saved", () => {
  assert.equal(withFollowedId(typed, taken, "garden-helper").slug, "garden-helper");
  assert.equal(withFollowedId(typed, taken, "another-bot").slug, "garden-helper-2");
});

test("TASK-3861: an ID the user typed is left alone", () => {
  const own = { ...typed, slug: "garden-helper", slugTouched: true };
  assert.equal(withFollowedId(own, taken, null), own);
});
