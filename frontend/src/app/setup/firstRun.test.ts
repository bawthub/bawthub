import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { getFirstRunStatus, hasInitialAdmin, keptCopy, shouldLeaveSetup, userProfileCount } from "./firstRun";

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

test("setup clears a stale seed error when a retried seed succeeds", () => {
  const source = readFileSync(new URL("./useSetupConnections.ts", import.meta.url), "utf8");
  const effect = source.slice(source.indexOf("void applyTenantSeed()") - 200, source.indexOf("void applyTenantSeed()") + 300);
  assert.match(effect, /setSeedError\(null\);\s*setSeeded\(true\)/);
});

test("the kept-choices line names one bot only for a custom bot", () => {
  assert.equal(keptCopy(true), "Your bot selection and other choices are kept.");
  assert.equal(keptCopy(false), "Your bot name, icon, prompt and other choices are kept.");
});
