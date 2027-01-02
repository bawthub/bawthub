import assert from "node:assert/strict";
import test from "node:test";
import { detectFirstRun, getFirstRunStatus, hasInitialAdmin, keptCopy, shouldLeaveSetup, userProfileCount } from "./firstRun";

test("requires setup when no bots exist", () => {
  assert.equal(getFirstRunStatus({ botCount: 0, userCount: 1 }).state, "setup-required");
});

for (const { who, bots, users, isAdmin, signIn, state } of [
  { who: "a signed-in member with no profile", bots: 1, users: 0, isAdmin: false, signIn: "user", state: "configured" },
  { who: "a signed-in member with no profile and no bots", bots: 0, users: 0, isAdmin: false, signIn: "user", state: "configured" },
  { who: "a member who sees no bots", bots: 0, users: 1, isAdmin: false, signIn: "user", state: "configured" },
  { who: "an admin with no profile", bots: 1, users: 0, isAdmin: true, signIn: "user", state: "setup-required" },
  { who: "an admin with no bots", bots: 0, users: 1, isAdmin: true, signIn: "user", state: "setup-required" },
  { who: "a new install's first visitor", bots: 0, users: 0, isAdmin: false, signIn: "none", state: "setup-required" },
  { who: "a new install's first visitor, sign-in off", bots: 0, users: 0, isAdmin: false, signIn: "off", state: "setup-required" },
]) test(`${who}: ${state}`, async (t) => {
  t.mock.method(globalThis, "fetch", async (path: string) => {
    if (path === "/api/chat/bots") return Response.json({ data: Array(bots).fill({}) });
    if (path === "/api/chat/proxy/v1/profiles?entity_type=user") return Response.json({ profiles: Array(users).fill({ entity_id: "owner" }) });
    if (path === "/api/admin-access") return Response.json({ isAdmin });
    assert.equal(path, "/api/chat/auth");
    return Response.json({ sign_in: signIn });
  });
  assert.equal((await detectFirstRun()).state, state);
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

test("the kept-choices line names one bot only for a custom bot", () => {
  assert.equal(keptCopy(true), "Your bot selection and other choices are kept.");
  assert.equal(keptCopy(false), "Your bot name, icon, prompt and other choices are kept.");
});
