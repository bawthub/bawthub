import assert from "node:assert/strict";
import { test } from "node:test";
import { hasTechnicalDetails, plainBuiltinSummary, splitRetired } from "./builtinTagCopy";

test("built-in tags read in plain words, with no internal names", () => {
  for (const slug of ["approve_ops", "external", "private", "no_global_search", "inactive"]) {
    const text = plainBuiltinSummary({ slug, description: "tech" });
    assert.ok(text.length > 20, slug);
    assert.doesNotMatch(text, /[a-z]+_[a-z]+/, `${slug} leaks an internal name`);
  }
});

test("an unknown built-in falls back to its catalog description, without a Details toggle", () => {
  assert.equal(plainBuiltinSummary({ slug: "new_one", description: "From the catalog." }), "From the catalog.");
  assert.equal(hasTechnicalDetails({ slug: "new_one", description: "From the catalog." }), false);
  assert.equal(hasTechnicalDetails({ slug: "private", description: "Invisible on every bot-facing surface." }), true);
  assert.equal(hasTechnicalDetails({ slug: "private", description: "" }), false);
});

test("retired bots (no profile) split from live ones, order kept", () => {
  const uses = [{ bot: "mira", has_profile: true }, { bot: "probe595", has_profile: false }, { bot: "nova", has_profile: true }];
  const { live, retired } = splitRetired(uses);
  assert.deepEqual(live.map((u) => u.bot), ["mira", "nova"]);
  assert.deepEqual(retired.map((u) => u.bot), ["probe595"]);
});
