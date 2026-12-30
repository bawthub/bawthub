import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { callLight, callPlaceholder } from "./callLight";
import { CallCapsule } from "./CallCapsule";
import type { VoiceCallControls } from "../voiceCallControls";

test("TASK-3046: the light follows the call state", () => {
  const at = (o: Partial<Parameters<typeof callLight>[0]>) => callLight({ starting: false, muted: false, phase: "listening", hearing: false, ...o });
  assert.equal(at({ starting: true }), "connecting");
  assert.equal(at({ muted: true, phase: "speaking_tts" }), "muted");
  assert.equal(at({}), "listening");
  assert.equal(at({ hearing: true }), "talking");
  assert.equal(at({ phase: "captured" }), "talking");
  assert.equal(at({ phase: "review" }), "review");
  assert.equal(at({ phase: "waiting_llm" }), "thinking");
  assert.equal(at({ phase: "streaming_text" }), "thinking");
  assert.equal(at({ phase: "speaking_tts" }), "speaking");
  assert.equal(at({ paused: true }), "paused");
  assert.equal(at({ paused: true, phase: "speaking_tts" }), "speaking", "a reply already under way still shows");
  assert.equal(at({ stalled: true, phase: "waiting_llm" }), "stalled");
  assert.equal(at({ muted: true, stalled: true }), "muted");
  assert.equal(at({ reconnecting: true, muted: true, paused: true }), "reconnecting");
});

test("TASK-3046: the placeholder says the state in words", () => {
  assert.equal(callPlaceholder("listening", "Ada"), "Listening. Talk or type…");
  assert.equal(callPlaceholder("speaking", "Ada"), "Ada is talking…");
  assert.equal(callPlaceholder("thinking", "Ada"), "Ada is thinking…");
  assert.equal(callPlaceholder("paused", "Ada"), "Paused. Ada waits");
  assert.equal(callPlaceholder("muted", "Ada"), "You're muted");
  assert.equal(callPlaceholder("reconnecting", "Ada"), "Reconnecting…");
});

test("TASK-3046: the capsule has Mute, the time that opens the menu, and End", () => {
  const controls = { inCall: true, isMuted: false, callDuration: 75, micLevel: () => 0, setMuted: () => {}, hangUp: () => {} } as unknown as VoiceCallControls;
  const html = renderToStaticMarkup(createElement(CallCapsule, { controls }));
  assert.match(html, /aria-pressed="false"[^>]*data-testid="call-mute"/);
  // TASK-3130: the time shows from 40rem; narrower the chevron alone opens the menu.
  // TASK-3798: the mic meter sits before the time.
  assert.match(html, /data-testid="call-time"[^>]*><span[^>]*data-testid="call-mini-meter".*?<\/span><span class="hidden @\[40rem\]\/composer:inline">1:15</);
  // TASK-4543: thumb-sized wherever it shows only its icon.
  assert.match(html, /data-testid="call-end" class="[^"]*@max-\[35rem\]\/composer:h-10 @max-\[35rem\]\/composer:w-14/);
  assert.doesNotMatch(html, /call-speaker/, "Speaker only in the phone app");
  const muted = renderToStaticMarkup(createElement(CallCapsule, { controls: { ...controls, isMuted: true } }));
  assert.match(muted, /aria-label="Unmute"/);
  const paused = renderToStaticMarkup(createElement(CallCapsule, { controls: { ...controls, isPaused: true } }));
  assert.match(paused, /aria-label="Auto-reply paused"/);
});

test("TASK-4094: words held for the keyword never read as about to send", () => {
  assert.equal(callPlaceholder("review", "Ada"), "Sending in a moment…");
  assert.equal(callPlaceholder("review", "Ada", "over and out"), "Not sent. Say “over and out”");
  assert.equal(callPlaceholder("review", "Ada", "over and out", true), "Not sent. Press Send now", "paused, the keyword doesn't send");
});
