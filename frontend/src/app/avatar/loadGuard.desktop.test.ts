import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/avatar?desktop=1" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  localStorage: { configurable: true, value: window.localStorage },
  sessionStorage: { configurable: true, value: window.sessionStorage },
});

test("quitting the desktop app mid-load is no crash; a page killed in its window still is", async () => {
  // Desktop mode is read from the address once, at import.
  const { beginLoad, diedLoading } = await import("./loadGuard");
  beginLoad("/models/A.vrm", 1_000, "one");
  assert.equal(diedLoading(2_000, "reloaded"), "/models/A.vrm");
  window.sessionStorage.clear(); // a new launch starts with none
  assert.equal(diedLoading(2_000, "relaunched"), null);
});
