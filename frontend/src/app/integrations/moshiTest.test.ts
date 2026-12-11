import assert from "node:assert/strict";
import test from "node:test";
import { describeMoshiTest } from "./api";

test("A working remote Moshi server names the server it uses", () => {
  assert.deepEqual(describeMoshiTest({ ok: true, remote: true, endpoint: "http://gpu.example:8089", detail: null }),
    { ok: true, message: "Working: Moshi voices use http://gpu.example:8089." });
});

test("Without a saved server the test says it checked the local one", () => {
  const r = describeMoshiTest({ ok: false, remote: false, endpoint: "http://tts:8080", detail: "No answer from the server." });
  assert.equal(r.ok, false);
  assert.equal(r.message, "Not working: this install's own Moshi server. No answer from the server.");
});
