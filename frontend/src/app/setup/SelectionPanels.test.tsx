import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AccessPanel, voiceDetail, voiceSummary } from "./SelectionPanels";
import type { SignInPosture } from "./api";

function render(posture: SignInPosture) {
  return renderToStaticMarkup(createElement(AccessPanel, { posture, voice: null }));
}

const remoteHttp: SignInPosture = {
  sessionMode: "on",
  signInOrigin: "http://tenant.example.test:3000",
  passkeyDomain: "tenant.example.test",
  passwordEnabled: true,
};

test("remote HTTP with password sign-in points people at the password", () => {
  const html = render(remoteHttp);
  assert.ok(html.includes("sign in with a password"));
  assert.ok(!html.includes("kept for account recovery"));
});

test("password sign-in off is shown as kept for recovery, never as a password to use", () => {
  const html = render({ ...remoteHttp, passwordEnabled: false });
  assert.ok(html.includes("off (kept for account recovery)"));
  assert.ok(html.includes("only password account recovery works here"));
  assert.ok(!html.includes("sign in with a password"));
});

test("trusted network shows no sign-in details", () => {
  const html = render({ ...remoteHttp, sessionMode: "off" });
  assert.ok(html.includes("off (trusted network)"));
  assert.ok(!html.includes("Password sign-in"));
});

test("Pocket voice says whether the microphone is on", () => {
  assert.match(voiceDetail({ mode: "pocket", degraded: false, microphone: true }), /Microphone transcription is on/);
  assert.match(voiceDetail({ mode: "pocket", degraded: false, microphone: false }), /isn't included/);
  assert.doesNotMatch(voiceDetail({ mode: "pocket", degraded: false, microphone: null }), /Microphone/);
});

test("a GPU install names its Moshi voices instead of calling itself CPU-only", () => {
  const gpu = { mode: "pocket", degraded: false, microphone: true, moshi: "ready" } as const;
  assert.equal(voiceSummary(gpu), "Pocket and Moshi GPU voices");
  assert.match(voiceDetail(gpu), /Moshi voices on the GPU\. Microphone transcription is on\.$/);
  assert.doesNotMatch(voiceDetail(gpu), /CPU-only/);
  assert.match(voiceDetail({ ...gpu, moshi: "starting" }), /still starting/);
  assert.equal(voiceSummary({ mode: "pocket", degraded: false }), "Pocket (text in, voice out)");
  assert.match(voiceDetail({ mode: "pocket", degraded: false }), /CPU-only/);
});
