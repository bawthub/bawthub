import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { finalizeCopy, getFirstRunStatus, hasInitialAdmin, shouldLeaveSetup, userProfileCount, welcomeKind } from "./firstRun";

test("requires setup when no bots exist", () => {
  assert.equal(getFirstRunStatus({ botCount: 0, userCount: 1 }).state, "setup-required");
});

test("requires setup when no non-default user profile exists", () => {
  assert.equal(getFirstRunStatus({ botCount: 1, userCount: 0 }).state, "setup-required");
  assert.equal(userProfileCount([{ entity_id: "default" }]), 0);
});

test("allows the app when bots and a user profile exist", () => {
  assert.equal(getFirstRunStatus({ botCount: 1, userCount: 1 }).state, "configured");
});

test("does not mistake an unavailable backend for an empty tenant", () => {
  assert.equal(getFirstRunStatus({ botCount: null, userCount: null }).state, "unavailable");
});

test("fresh setup requires a saved administrator, but an existing user may revisit setup", () => {
  assert.equal(hasInitialAdmin(false, 0), false);
  assert.equal(hasInitialAdmin(false, null), false);
  assert.equal(hasInitialAdmin(true, 0), true);
  assert.equal(hasInitialAdmin(false, 1), true);
});

test("after creating the first bot, an unavailable probe still leaves setup", () => {
  assert.equal(shouldLeaveSetup(getFirstRunStatus({ botCount: 1, userCount: null })), true);
  assert.equal(shouldLeaveSetup(getFirstRunStatus({ botCount: 1, userCount: 1 })), true);
  assert.equal(shouldLeaveSetup(getFirstRunStatus({ botCount: 0, userCount: 1 })), false);
});

test("setup page clears a stale seed error when a retried seed succeeds", () => {
  const source = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
  const effect = source.slice(source.indexOf("void applyTenantSeed()") - 200, source.indexOf("void applyTenantSeed()") + 300);
  assert.match(effect, /setSeedError\(null\);\s*setSeeded\(true\)/);
});

test("an install whose only state is its administrator is still a first run on Welcome", () => {
  assert.equal(welcomeKind(1, 0), "admin-ready");
  assert.equal(welcomeKind(0, 0), "clean");
  assert.equal(welcomeKind(1, 2), "existing");
  assert.equal(welcomeKind(0, 1), "existing");
  assert.equal(welcomeKind(null, null), "checking");
  assert.equal(welcomeKind(null, 0), "checking");
  assert.equal(welcomeKind(1, null), "existing");
});

test("Finalize copy names one bot only for a custom bot", () => {
  const lineup = finalizeCopy(true);
  assert.match(lineup.guide, /^One of your new bots will start/);
  assert.equal(lineup.kept, "Your bot selection and other choices are kept.");
  assert.doesNotMatch(`${lineup.guide} ${lineup.kept}`, /\bYour bot (will|name)\b/);
  const custom = finalizeCopy(false);
  assert.match(custom.guide, /^Your bot will start/);
  assert.equal(custom.kept, "Your bot name, icon, prompt and other choices are kept.");
});
