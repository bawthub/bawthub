import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Window } from "happy-dom";
import { beginLoad, diedLoading } from "./loadGuard";

const window = new Window({ url: "http://localhost/avatar" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  localStorage: { configurable: true, value: window.localStorage },
});
const A = "/models/A.vrm", B = "/models/B.vrm";

function show(visible: boolean) {
  Object.defineProperty(window.document, "hidden", { configurable: true, value: !visible });
  window.document.dispatchEvent(new window.Event("visibilitychange"));
}

beforeEach(() => {
  window.dispatchEvent(new window.Event("pagehide")); // ends the last test's loads
  show(true);
  window.localStorage.clear();
});

test("a page killed mid-load is remembered by the next page, not by itself", () => {
  beginLoad(A, 1_000, "killed");
  assert.equal(diedLoading(2_000, "killed"), null, "its own load is still running");
  assert.equal(diedLoading(2_000, "next"), A);
  assert.equal(diedLoading(2_000, "next"), A, "a reload while the message shows keeps it");
});

test("a finished load and a normal exit leave nothing behind", () => {
  beginLoad(A, 1_000, "one")();
  assert.equal(diedLoading(2_000, "two"), null);
  beginLoad(A, 1_000, "one");
  window.dispatchEvent(new window.Event("pagehide"));
  assert.equal(diedLoading(2_000, "two"), null);
});

test("ending an old load keeps a newer one's mark, and old marks expire", () => {
  const endA = beginLoad(A, 1_000, "one");
  beginLoad(B, 2_000, "one");
  endA();
  assert.equal(diedLoading(3_000, "two"), B);
  assert.equal(diedLoading(2_000 + 61 * 60_000, "two"), null);
});

test("a damaged mark is ignored", () => {
  window.localStorage.setItem("bawthub-avatar-loading", "{not json");
  assert.equal(diedLoading(), null);
});

test("a page dropped while the user was in another app is no crash; back on screen it is guarded again", () => {
  const end = beginLoad(A, Date.now(), "one");
  show(false);
  assert.equal(diedLoading(undefined, "two"), null);
  show(true);
  assert.equal(diedLoading(undefined, "two"), A);
  end();
  show(false);
  show(true);
  assert.equal(diedLoading(undefined, "two"), null, "a finished load is never marked again");
});
