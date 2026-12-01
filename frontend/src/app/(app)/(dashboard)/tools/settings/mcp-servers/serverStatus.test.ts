import assert from "node:assert/strict";
import { test } from "node:test";
import { serverStatus } from "./serverStatus";

const oauth = { auth_kind: "oauth" as const, enabled: true, connected: true };

test("a working sign-in is Ready and testable", () => {
  const s = serverStatus(oauth);
  assert.equal(s.label, "Ready");
  assert.equal(s.signIn, null);
  assert.equal(s.usable, true);
});

test("a sign-in that can't renew asks to sign in again and blocks Test", () => {
  const s = serverStatus({ ...oauth, needs_reauth: true });
  assert.equal(s.label, "Sign in again");
  assert.equal(s.signIn, "Sign in again");
  assert.equal(s.usable, false);
});

test("never signed in shows the first sign-in", () => {
  const s = serverStatus({ ...oauth, connected: false });
  assert.equal(s.label, "Needs sign-in");
  assert.equal(s.signIn, "Sign in");
  assert.equal(s.usable, false);
});

test("a turned-off server says Off but still offers sign in again", () => {
  const s = serverStatus({ ...oauth, enabled: false, needs_reauth: true });
  assert.equal(s.label, "Off");
  assert.equal(s.signIn, "Sign in again");
});

test("bearer servers never show a sign-in button", () => {
  const s = serverStatus({ auth_kind: "bearer", enabled: true, connected: true, needs_reauth: true });
  assert.equal(s.label, "Ready");
  assert.equal(s.signIn, null);
  assert.equal(s.usable, true);
});
