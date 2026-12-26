import assert from "node:assert/strict";
import { test } from "node:test";
import { signInSummary, voiceSummary } from "./SelectionPanels";

test("the voice line names what speaks, in plain words", () => {
  assert.equal(voiceSummary({ mode: "pocket", degraded: false, microphone: true, moshi: "ready" }), "on (Pocket and Moshi GPU voices)");
  assert.equal(voiceSummary({ mode: "pocket", degraded: false }), "on (Pocket voices)");
  assert.equal(voiceSummary({ mode: "pocket", degraded: true }), "on (Pocket voices), not healthy yet");
  for (const mode of ["pocket", "external", "unknown", "off"] as const) {
    assert.doesNotMatch(voiceSummary({ mode, degraded: false }), /tenant|bootstrap|backend|VOICE=/i);
  }
});

test("the sign-in line says who has to sign in", () => {
  const posture = { signInOrigin: "http://tenant.example.test:3000", passkeyDomain: "tenant.example.test", passwordEnabled: true };
  assert.equal(signInSummary({ ...posture, sessionMode: "on" }), "everyone signs in");
  assert.equal(signInSummary({ ...posture, sessionMode: "off" }), "off (trusted network)");
  assert.equal(signInSummary(undefined), "checking");
});
