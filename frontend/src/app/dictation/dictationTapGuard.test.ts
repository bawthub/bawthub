import assert from "node:assert/strict";
import { test } from "node:test";
import { callTapBlockedBy, noteMicTap, setDictating } from "./dictationTapGuard";

test("a call tap while dictation hears you counts as a missed mic tap", () => {
  noteMicTap(10_000);
  setDictating("connecting", 10_000);
  assert.equal(callTapBlockedBy(20_000), "dictating");
  setDictating("listening", 20_000);
  assert.equal(callTapBlockedBy(60_000), "dictating");
});

test("the call button works again shortly after dictation stops, while the last words finish", () => {
  setDictating("listening", 100_000);
  setDictating("stopping", 110_000);
  assert.equal(callTapBlockedBy(111_000), "mic-tap");
  assert.equal(callTapBlockedBy(111_500), null);
  setDictating("idle", 116_000);
  assert.equal(callTapBlockedBy(116_001), null);
});

test("a page that never dictated does not block a call", () => {
  setDictating("idle", 200_000);
  assert.equal(callTapBlockedBy(200_001), null);
});
