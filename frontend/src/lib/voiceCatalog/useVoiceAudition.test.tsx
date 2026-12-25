import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import type { VoiceAudition } from "./useVoiceAudition";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const players: FakeAudio[] = [];
class FakeAudio extends EventTarget {
  paused = true;
  constructor(readonly src: string) { super(); players.push(this); }
  play() { this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
}
(globalThis as unknown as { Audio: unknown }).Audio = FakeAudio;
let urls = 0;
const revoked: string[] = [];
URL.createObjectURL = () => `blob:${++urls}`;
URL.revokeObjectURL = (url) => { revoked.push(url); };
const bodies: unknown[] = [];
globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
  bodies.push(JSON.parse(String(init?.body)));
  return new Response(new Blob(["wav"]));
}) as typeof fetch;

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });

async function mount(count: number) {
  const { useVoiceAudition } = await import("./useVoiceAudition");
  const { createRoot } = await import("react-dom/client");
  const hooks: VoiceAudition[] = [];
  function Player({ at }: { at: number }) { hooks[at] = useVoiceAudition("http://voice.test"); return null; }
  const root = createRoot(document.createElement("div"));
  await act(async () => { root.render(<>{Array.from({ length: count }, (_, at) => <Player key={at} at={at} />)}</>); });
  return { hooks, unmount: () => act(async () => root.unmount()) };
}

test("a starting call and Stop playback both silence a sample, whichever page plays it", async () => {
  const { stopPlaybackForCall } = await import("@/app/chat/voice/stopPlaybackForCall");
  const { stopAllPlayback } = await import("@/app/chat/voice/stopAllPlayback");
  const { hooks, unmount } = await mount(2);
  for (const stopIt of [stopPlaybackForCall, stopAllPlayback]) {
    let outcome = "";
    await act(async () => { void hooks[1].play({ kind: "listed", voice: "kim" }, "").then((end) => { outcome = end; }); });
    await settle();
    assert.equal(hooks[1].playingKey, "listed:kim");
    await act(async () => stopIt());
    await settle();
    assert.equal(players.at(-1)!.paused, true);
    assert.equal(outcome, "stopped");
    assert.equal(hooks[1].playingKey, null);
  }
  await unmount();
});

test("no sample starts while a call is starting or running", async () => {
  const { useVoiceCallControls } = await import("@/app/voiceCallControls");
  const { hooks, unmount } = await mount(1);
  const before = players.length;
  for (const call of [{ isStarting: true, inCall: false }, { isStarting: false, inCall: true }]) {
    useVoiceCallControls.setState({ controls: call as never });
    let outcome = "";
    await act(async () => { outcome = await hooks[0].play({ kind: "listed", voice: "kim" }, ""); });
    await settle();
    assert.equal(outcome, "stopped");
    assert.equal(hooks[0].error?.key, "listed:kim");
    assert.match(hooks[0].error!.message, /on a call/);
  }
  assert.equal(players.length, before);
  useVoiceCallControls.setState({ controls: null });
  await act(async () => { void hooks[0].play({ kind: "listed", voice: "kim" }, ""); });
  await settle();
  assert.equal(hooks[0].playingKey, "listed:kim");
  await unmount();
});

test("starting a sample stops the one playing elsewhere", async () => {
  const { hooks, unmount } = await mount(2);
  await act(async () => { void hooks[0].play({ kind: "alba" }, "").catch(() => {}); });
  await act(async () => { void hooks[0].play({ kind: "listed", voice: "ann" }, ""); });
  await settle();
  await act(async () => { void hooks[1].play({ kind: "listed", voice: "ben" }, ""); });
  await settle();
  assert.equal(hooks[0].playingKey, null);
  assert.equal(hooks[1].playingKey, "listed:ben");
  await unmount();
});

test("a mix clip is kept for replay; a saved voice's preview is always fresh", async () => {
  const { hooks, unmount } = await mount(1);
  const play = async (keep: boolean) => {
    await act(async () => { void hooks[0].play({ kind: "preview", key: "v", body: { voice: "v", text: "Hi" }, keep }, ""); });
    await settle();
    await act(async () => hooks[0].stop());
  };
  bodies.length = 0;
  await play(true);
  await play(true);
  assert.deepEqual(bodies, [{ voice: "v", text: "Hi" }]);
  revoked.length = 0;
  await play(false);
  await play(false);
  assert.equal(bodies.length, 3);
  assert.equal(revoked.length, 2, "a clip that isn't kept is released when it stops");
  await unmount();
});
