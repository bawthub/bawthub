import assert from "node:assert/strict";
import test from "node:test";

import { libraryRowMode, reconcileTab, voiceBrowserTabs } from "./voiceBrowserAccess";

const libraries = ["vctk", "expresso", "kyutai", "ears"];

test("no Moshi and no Pocket cloning: the browser offers only Azure", () => {
  const access = { moshi: false, pocketClone: false, azure: true };
  assert.deepEqual(voiceBrowserTabs(access), ["azure"]);
  // A browser open on VCTK when Moshi turns out down moves off it.
  assert.equal(reconcileTab("vctk", access), "azure");
  assert.equal(reconcileTab("vctk", { ...access, azure: false }), null);
});

test("no Moshi but Pocket cloning keeps the libraries as clone sources", () => {
  const access = { moshi: false, pocketClone: true, azure: false };
  assert.deepEqual(voiceBrowserTabs(access), [...libraries, "local"]);
  assert.equal(reconcileTab("expresso", access), "expresso");
  assert.equal(libraryRowMode(true, false, false), "clone");
});

test("a running Moshi adds embedded recordings; un-embedded ones stay clone-only", () => {
  assert.deepEqual(voiceBrowserTabs({ moshi: true, pocketClone: false, azure: true }), [...libraries, "azure"]);
  assert.equal(libraryRowMode(true, false, true), "moshi");
  assert.equal(libraryRowMode(false, false, true), "clone");
  assert.equal(libraryRowMode(true, true, false), "added");
});
