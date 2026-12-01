import { test } from "node:test";
import assert from "node:assert/strict";
import { claimEntryMount } from "./devEntryGuard";

function fakeWindow() {
  let reloads = 0;
  const win: Parameters<typeof claimEntryMount>[0] = { location: { reload: () => { reloads += 1; } } };
  return { win, reloads: () => reloads };
}

test("prod build always mounts and never reloads", () => {
  const { win, reloads } = fakeWindow();
  assert.equal(claimEntryMount(win, false), true);
  assert.equal(claimEntryMount(win, false), true);
  assert.equal(reloads(), 0);
});

test("dev: first execution mounts, a re-executed entry reloads once instead", () => {
  const { win, reloads } = fakeWindow();
  assert.equal(claimEntryMount(win, true), true);
  assert.equal(claimEntryMount(win, true), false);
  assert.equal(reloads(), 1);
});

test("dev: a fresh page after the reload mounts normally (no loop)", () => {
  const { win, reloads } = fakeWindow();
  assert.equal(claimEntryMount(win, true), true);
  assert.equal(reloads(), 0);
});
