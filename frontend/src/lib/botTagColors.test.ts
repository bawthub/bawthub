import assert from "node:assert/strict";
import test from "node:test";
import { autoTagColor, isTagColor, TAG_COLORS, tagBorderClassName, tagChipClassName, tagTone } from "./botTagColors";
import { GRANT_TAGS } from "./botGrants";

// TASK-1971: every tag is colored; grants stay the only gold.

test("the automatic color is stable and gives today's role tags distinct hues", () => {
  assert.equal(autoTagColor("coder"), autoTagColor("coder"));
  const roles = ["coder", "reviewer", "arbiter", "coordinator"].map(autoTagColor);
  assert.equal(new Set(roles).size, roles.length);
  for (const key of roles) assert.ok(isTagColor(key));
});

test("a catalog color wins; an unknown or missing one falls back to automatic", () => {
  assert.match(tagChipClassName("coder", { kind: "role", color: "rose" }) ?? "", /rose/);
  const auto = autoTagColor("coder");
  assert.match(tagChipClassName("coder", { kind: "role", color: "gold" }) ?? "", new RegExp(auto));
  assert.match(tagChipClassName("coder") ?? "", new RegExp(auto));
});

test("grants are gold only, behaviour tags fixed and muted, and no palette entry is gold", () => {
  assert.deepEqual(tagTone("approve_ops"), { grant: true });
  assert.equal(tagChipClassName("approve_ops", { kind: "behavior", color: "sky" }), undefined);
  for (const slug of ["private", "no_global_search", "inactive"]) {
    const cls = tagChipClassName(slug, { kind: "behavior", color: "sky" }) ?? "";
    assert.doesNotMatch(cls, /sky/);
    assert.equal(cls, tagChipClassName(slug));  // same with or without the catalog
  }
  assert.match(tagChipClassName("external", { kind: "behavior" }) ?? "", /white/);
  for (const key of TAG_COLORS) assert.doesNotMatch(key, /amber|yellow|gold/);
});

test("the rule colour is the tone's own border colour; grants keep gold", () => {
  assert.equal(tagBorderClassName("coder", { kind: "role", color: "rose" }), "border-rose-400/35");
  assert.match(tagBorderClassName("inactive", { kind: "behavior" }), /^border-zinc-/);
  assert.match(tagBorderClassName(GRANT_TAGS[0]), /amber/);
});
