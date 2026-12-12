/** TASK-3047: the follower card keeps the call bar's recovery: Replay of the last reply and dropped words with Send anyway. */
import "./RecallEvidence.mounted.dom";
import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BOTS_QUERY_KEY } from "@/lib/useBots";
import { useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";
import { useCallReplay } from "./callReplay";
import { CallFollowerCard } from "./CallFollowerCard";

// The capsule's meter runs on animation frames; frames never fire here.
Object.assign(globalThis, { requestAnimationFrame: () => 0, cancelAnimationFrame: () => {} });

const BOT = "sample-bot";
const sent: string[] = [];
const controls = (over: Partial<VoiceCallControls> = {}): VoiceCallControls => ({
  inCall: true, isStarting: false, botLabel: "Sample", callDuration: 0, isMuted: false, isPaused: false,
  conversationPhase: "listening", toggleCall() {}, setMuted() {}, setPaused() {},
  sendNow: () => true, callBot: BOT, sendText: (t: string) => { sent.push(t); return true; },
  cancelPending: () => true, stopTalking: () => true, micLevel: () => 0, voices: [], voiceId: null, setVoice() {},
  ...over,
});

test("off-chat card: Replay toggles the replay row; a dropped utterance shows with Send anyway", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  qc.setQueryData(BOTS_QUERY_KEY, []);
  useVoiceCallControls.setState({ controls: controls(), liveUserText: "", pendingSubmit: null, droppedUtterance: "um so yeah" });
  useCallReplay.setState({ availableSec: 0, open: false });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(<QueryClientProvider client={qc}><MemoryRouter><CallFollowerCard /></MemoryRouter></QueryClientProvider>));
  const card = document.querySelector("[data-testid=call-follower]")!;
  assert.ok(card && !card.hasAttribute("hidden"));
  const toggle = card.querySelector<HTMLButtonElement>("[data-testid=call-replay-toggle]")!;
  assert.equal(toggle.disabled, true, "nothing held to replay yet");
  await act(async () => useCallReplay.setState({ availableSec: 3 }));
  assert.equal(toggle.disabled, false);
  await act(async () => useVoiceCallControls.setState({ controls: controls({ conversationPhase: "speaking_tts" }) }));
  assert.equal(toggle.disabled, true, "not while the bot is talking");
  await act(async () => useVoiceCallControls.setState({ controls: controls() }));
  await act(async () => useCallReplay.setState({ open: true }));
  assert.ok(card.querySelector("[data-testid=call-replay]"), "replay row shows");
  assert.ok(card.querySelector("[data-testid=call-dropped]"));
  await act(async () => card.querySelector<HTMLButtonElement>("[title='Send anyway']")!.click());
  assert.deepEqual(sent, ["um so yeah"]);
  assert.ok(card.querySelector("[data-testid=call-dropped]") === null);
  // A newer live utterance takes precedence over the dropped one.
  await act(async () => useVoiceCallControls.setState({ droppedUtterance: "older", liveUserText: "now talking" }));
  assert.ok(card.querySelector("[data-testid=call-dropped]") === null);
  await act(async () => root.unmount());
  host.remove();
  qc.clear();
});

test("the card's stage is portaled to <body> on a layer above dialogs", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  qc.setQueryData(BOTS_QUERY_KEY, []);
  useVoiceCallControls.setState({ controls: controls(), liveUserText: "", pendingSubmit: null, droppedUtterance: null });
  // The app container is position:fixed (its own stacking context); the card must escape it.
  const app = document.createElement("div");
  app.style.position = "fixed";
  document.body.appendChild(app);
  const root = createRoot(app);
  await act(async () => root.render(<QueryClientProvider client={qc}><MemoryRouter><CallFollowerCard /></MemoryRouter></QueryClientProvider>));
  const stage = document.querySelector("[data-testid=call-follower-stage]")!;
  assert.ok(stage, "card renders");
  assert.ok(stage.parentElement === document.body, "stage is a direct child of <body>");
  assert.ok(!app.contains(stage), "not inside the app's stacking context");
  const css = readFileSync(fileURLToPath(new URL("./CallFollowerCard.css", import.meta.url)), "utf8");
  const z = Number(/\.call-fol-stage\s*\{[^}]*z-index:\s*(\d+)/.exec(css)?.[1]);
  // Dialog layers: ViewportOverlay z-[1000], Voice PopupShell z-[1010], search z-[2000],
  // tool inspector z-[10000], lightbox z-[10100], full-screen HTML card z-[10200].
  for (const layer of [1000, 1010, 2000, 10000, 10100, 10200]) assert.ok(z > layer, `stage z ${z} above ${layer}`);
  assert.ok(z < 10300, "under the call layer");
  await act(async () => root.unmount());
  app.remove();
  qc.clear();
});

test("while the bot speaks, the card shows its reply with the spoken word lit, and Stop", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  qc.setQueryData(BOTS_QUERY_KEY, []);
  useVoiceCallControls.setState({ controls: controls({ conversationPhase: "speaking_tts" }), liveUserText: "", pendingSubmit: null, droppedUtterance: null, botReply: "" });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(<QueryClientProvider client={qc}><MemoryRouter><CallFollowerCard /></MemoryRouter></QueryClientProvider>));
  const card = document.querySelector("[data-testid=call-follower]")!;
  assert.ok(card.querySelector("[title=Stop]"), "Stop while the reply starts");
  assert.ok(card.querySelector("[data-testid=call-follower-reply]") === null, "no empty bubble before the first word");
  await act(async () => useVoiceCallControls.setState({ botReply: "Sure, the weather" }));
  assert.equal(card.querySelector("[data-testid=call-follower-reply]")!.textContent, "Sure, the weather");
  assert.equal(card.querySelector("[data-testid=call-follower-spoken-word]")!.textContent, "weather");
  await act(async () => useVoiceCallControls.setState({ botReply: "Sure, the weather is mild" }));
  assert.equal(card.querySelector("[data-testid=call-follower-spoken-word]")!.textContent, "mild");
  assert.ok(card.querySelector("[title=Stop]"));
  await act(async () => useVoiceCallControls.setState({ controls: controls(), botReply: "" }));
  assert.ok(card.querySelector("[data-testid=call-follower-reply]") === null, "gone once the bot stops");
  await act(async () => root.unmount());
  host.remove();
  qc.clear();
});
