import assert from "node:assert/strict";
import { test } from "node:test";
import { avatarPins, avatarWearers, nameList, pinnedAvatar } from "./avatarPins";

test("an unreadable pin is no pin", () => {
  assert.deepEqual(avatarPins({ ada: "/a.vrm", bob: "", cyd: 3 }), { ada: "/a.vrm" });
  for (const value of [null, "x", ["/a.vrm"], undefined]) assert.deepEqual(avatarPins(value), {});
  assert.equal(pinnedAvatar({}, "constructor"), null);
});

test("a bot wears its pin, or the default; two bots can share one", () => {
  const bots = ["ada", "bob", "cyd", "dee"].map((slug) => ({ slug }));
  const pins = { ada: "/b.vrm", cyd: "/b.vrm" };
  const wearing = (path: string, first?: string) => avatarWearers(path, bots, pins, "/a.vrm", first).map((b) => b.slug);
  assert.deepEqual(wearing("/a.vrm"), ["bob", "dee"]);
  assert.deepEqual(wearing("/b.vrm", "cyd"), ["cyd", "ada"]);
  assert.deepEqual(wearing("/c.vrm", "ada"), []);
});

test("names are listed, then counted", () => {
  assert.equal(nameList(["A"]), "A");
  assert.equal(nameList(["A", "B", "C", "D"]), "A, B, C and D");
  assert.equal(nameList(["A", "B", "C", "D", "E"]), "A, B, C and 2 more");
});
