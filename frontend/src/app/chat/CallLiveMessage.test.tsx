import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";
import { useOpenMic } from "../micSignal";
import { resetCallComposer, useCallComposerHeld } from "../callComposer";
import { useChatUiStore } from "./useChatUiStore";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { BOTS_QUERY_KEY } from "@/lib/useBots";
import { derivePalette } from "./botColors";
import { normalizeMessageAuthor } from "./messageAuthor";
import { UserMessage } from "./UserMessage";
import { isCallLiveHandoff } from "./callLiveHandoff";
import type { Message } from "./useChatStore";

const win = new Window({ url: "http://localhost/" });
const g = globalThis as Record<string, unknown>;
for (const k of ["window", "document", "HTMLElement", "Node", "Text", "requestAnimationFrame", "cancelAnimationFrame"]) {
  g[k] = k === "window" ? win : (win as unknown as Record<string, unknown>)[k];
}
g.localStorage = win.localStorage;
g.IS_REACT_ACT_ENVIRONMENT = true;

let CallLiveMessage: typeof import("./CallLiveMessage").CallLiveMessage;
let nextLiveSlot: typeof import("./CallLiveMessage").nextLiveSlot;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ({ CallLiveMessage, nextLiveSlot } = await import("./CallLiveMessage"));
  ({ createRoot } = await import("react-dom/client"));
});
after(() => win.close());

const BOT = "sample-bot";
const calls: string[] = [];
function controls(over: Partial<VoiceCallControls> = {}): VoiceCallControls {
  return {
    inCall: true, isStarting: false, botLabel: "Sample", callDuration: 0, isMuted: false, isPaused: false,
    conversationPhase: "listening", hangUp() {}, setMuted() {}, setPaused() {},
    sendNow: () => { calls.push("sendNow"); return true; },
    callBot: BOT, sendText: () => true,
    cancelPending: () => { calls.push("cancel"); setPhase("listening", { pendingSubmit: null }); return true; },
    startOver: () => { calls.push("startOver"); setPhase("listening", { liveUserText: "" }); return true; },
    stopTalking: () => { calls.push("stop"); return true; },
    micLevel: () => 0.5, voices: [], voiceId: null, setVoice() {}, speed: null, setSpeed() {}, switchBot() {}, async setSpeaker() { return true; },
    ...over,
  };
}
function setPhase(conversationPhase: VoiceCallControls["conversationPhase"], extra: Record<string, unknown> = {}) {
  const c = useVoiceCallControls.getState().controls!;
  useVoiceCallControls.setState({ controls: { ...c, conversationPhase }, ...extra });
}

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
queryClient.setQueryData(BOTS_QUERY_KEY, []);
after(() => queryClient.clear());
const palette = derivePalette("#38bdf8");
const author = normalizeMessageAuthor({ entityType: "user", entityId: "viewer", status: "canonical", displayName: "Viewer", color: "#38bdf8" });

async function mount(lastUser: { id: string; content: string; self?: boolean } | null) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  const render = (lu: typeof lastUser) => act(async () => root.render(
    <QueryClientProvider client={queryClient}>
      <CallLiveMessage botId={BOT} lastUser={lu} author={author} palette={palette} isOutgoing />
    </QueryClientProvider>,
  ));
  await render(lastUser);
  return { host, render, unmount: () => act(async () => root.unmount()) };
}
const q = (host: Element, sel: string) => host.querySelectorAll(sel);
const click = (host: Element, title: string) => act(async () => { (host.querySelector(`[title="${title}"]`) as unknown as HTMLElement).click(); });

function reset() {
  calls.length = 0;
  resetCallComposer();
  useChatUiStore.getState().setDraft(BOT, "");
  useVoiceCallControls.setState({ controls: controls(), liveUserText: "", pendingSubmit: null, botReply: "", sendOnKeyword: false });
}

test("live words show as the last item while speaking, with Send now and the equaliser", async () => {
  reset();
  const prior = { id: "m1", content: "Earlier" };
  const { host, unmount } = await mount(prior);
  assert.equal(q(host, "[data-testid=call-live-message]").length, 0);
  await act(async () => useVoiceCallControls.setState({ liveUserText: "is there a new" }));
  const msg = host.querySelector("[data-testid=call-live-message]")!;
  assert.equal(msg.getAttribute("data-kind"), "speaking");
  assert.equal(host.querySelector("[data-testid=call-live-text]")!.textContent, "is there a new");
  assert.equal(q(host, ".call-live-eq").length, 1);
  // Ghost: the user fill sits on a ~35% layer under the text.
  assert.equal(host.querySelector("[data-bubble-fill]")!.getAttribute("data-bubble-fill"), "ghost");
  assert.equal(q(host, "[data-bubble-fill] > .opacity-35").length, 1);
  assert.ok(host.querySelector('[title="Send now"]'));
  assert.equal(q(host, '[title="Cancel"]').length, 0);
  await unmount();
});

test("TASK-4199: while the call reconnects the words say so, and Send now waits for the connection", async () => {
  reset();
  const { host, unmount } = await mount({ id: "m1", content: "Earlier" });
  await act(async () => useVoiceCallControls.setState({ liveUserText: "is there a", controls: controls({ reconnecting: true }) }));
  const sendNow = () => host.querySelector('[title="Send now"]') as unknown as HTMLButtonElement;
  assert.equal(host.querySelector("[data-testid=call-live-reconnecting]")!.textContent, "Connection lost. Reconnecting…");
  assert.equal(host.querySelector("[data-testid=call-live-text]")!.textContent, "is there a");
  assert.equal(q(host, ".call-live-eq").length, 0, "nothing is being heard");
  assert.equal(sendNow().disabled, true);
  await act(async () => useVoiceCallControls.setState({ controls: controls() }));
  assert.equal(q(host, "[data-testid=call-live-reconnecting]").length, 0);
  assert.equal(sendNow().disabled, false);
  await unmount();
});

test("Start over drops the words while speaking and while they settle, and the next words start fresh", async () => {
  for (const phase of ["listening", "captured"] as const) {
    reset();
    const { host, unmount } = await mount({ id: "m1", content: "Earlier" });
    await act(async () => useVoiceCallControls.setState({ liveUserText: "wrong words" }));
    // Settling: the live line cleared while the server works on the words.
    if (phase === "captured") await act(async () => setPhase("captured", { liveUserText: "" }));
    assert.equal(host.querySelector("[data-testid=call-live-message]")!.getAttribute("data-kind"), phase === "captured" ? "settling" : "speaking");
    await click(host, "Start over");
    assert.deepEqual(calls, ["startOver"]);
    assert.equal(q(host, "[data-testid=call-live-message]").length, 0);
    await act(async () => useVoiceCallControls.setState({ liveUserText: "right words" }));
    assert.equal(host.querySelector("[data-testid=call-live-text]")!.textContent, "right words");
    await unmount();
  }
});

test("Start over stays out of the countdown and of speech going to the draft", async () => {
  reset();
  const { host, unmount } = await mount(null);
  await act(async () => setPhase("review", { pendingSubmit: { text: "Ship it.", seconds: 5, deadline: Date.now() + 5000 } }));
  assert.equal(q(host, '[title="Start over"]').length, 0);
  await act(async () => { setPhase("listening", { pendingSubmit: null, liveUserText: "more" }); useCallComposerHeld.setState({ bot: BOT }); });
  assert.equal(q(host, '[title="Start over"]').length, 0);
  assert.match(host.textContent ?? "", /Adding to your draft/);
  await act(async () => resetCallComposer());
  await unmount();
});

test("review then send becomes the real user message exactly once", async () => {
  reset();
  const prior = { id: "m1", content: "Earlier" };
  const { host, render, unmount } = await mount(prior);
  await act(async () => useVoiceCallControls.setState({ liveUserText: "ship it" }));
  // Real event order: the server captures, then holds it for review. The
  // engine keeps the live line until response.created.
  await act(async () => setPhase("captured"));
  await act(async () => { setPhase("review"); useVoiceCallControls.setState({ pendingSubmit: { text: "Ship it.", seconds: 5, deadline: Date.now() + 5000 } }); });
  const msg = host.querySelector("[data-testid=call-live-message]")!;
  assert.equal(msg.getAttribute("data-kind"), "review");
  assert.equal(host.querySelector("[data-testid=call-live-text]")!.textContent, "Ship it.", "the reviewed transcript, once");
  assert.match(msg.getAttribute("style") ?? "", /--call-live-secs: 5/);
  for (const t of ["Cancel", "Edit", "Send now"]) assert.ok(host.querySelector(`[title="${t}"]`), t);
  // Countdown ends: the review clears, then the phase moves on.
  await act(async () => useVoiceCallControls.setState({ pendingSubmit: null }));
  assert.equal(q(host, "[data-testid=call-live-message]").length, 1);
  await act(async () => setPhase("waiting_llm"));
  assert.equal(host.querySelector("[data-testid=call-live-message]")!.getAttribute("data-kind"), "sent");
  // Words never reach the chat store's draft or messages from here.
  assert.equal(useChatUiStore.getState().byBot[BOT]?.draft ?? "", "");
  // The sent bubble is the real message's frame, byte for byte: same row width,
  // bubble classes and fill, so the swap changes no colour, position or wrap.
  const live = host.querySelector("[data-bubble-fill]")!;
  assert.equal(live.getAttribute("data-bubble-fill"), "full");
  const real = document.createElement("div");
  real.innerHTML = renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <UserMessage message={{ id: "m2", role: "user", content: "Ship it.", timestamp: Date.now() } as unknown as Message}
        author={author} palette={palette} isSelf isOutgoing stopBotId={BOT} streamState={{ isStreaming: false, startedAt: null }} />
    </QueryClientProvider>,
  );
  const realBub = real.querySelector("[data-bubble-fill]")!;
  assert.equal(live.getAttribute("class"), realBub.getAttribute("class"), "same bubble classes (no slide-in on hand-off)");
  const css = (el: Element) => (el as unknown as HTMLElement).style.cssText;
  assert.equal(css(live), css(realBub), "same fill");
  assert.equal(live.parentElement!.parentElement!.parentElement!.getAttribute("class"), realBub.parentElement!.parentElement!.parentElement!.getAttribute("class"), "same row width source");
  assert.ok(isCallLiveHandoff(BOT, "Ship it."), "marked for this chat");
  assert.ok(!isCallLiveHandoff("other-bot", "Ship it."), "not for another chat");
  // The real message lands: the live item goes in the same render.
  await render({ id: "m2", content: "Ship it.", self: true });
  assert.equal(q(host, "[data-testid=call-live-message]").length, 0);
  // The mark clears with the bubble: a later "Ship it." animates as usual.
  assert.ok(!isCallLiveHandoff(BOT, "Ship it."), "mark consumed");
  // The live line (still "ship it") clears only at response.created; it never comes back.
  await act(async () => setPhase("streaming_text"));
  assert.equal(q(host, "[data-testid=call-live-message]").length, 0);
  await act(async () => useVoiceCallControls.setState({ liveUserText: "" }));
  assert.equal(q(host, "[data-testid=call-live-message]").length, 0);
  await unmount();
});

const P = { text: "Ship it.", seconds: 3, deadline: 0 };
const earlier = { id: "m1", content: "Earlier", self: true };
const canonical = { id: "m2", content: "Ship it.", self: true };

test("nextLiveSlot: an unrelated newer user row during a countdown keeps the countdown", () => {
  let s = nextLiveSlot(null, { here: true, live: "ship it", pending: P, phase: "review", lastUser: earlier });
  for (const row of [
    { id: "r1", content: "Relayed from another bot", self: false }, // bot relay or delivery
    { id: "r2", content: "Typed in another window", self: true }, // the viewer, other words
    { id: "r3", content: "Ship it.", self: false }, // same words, not the viewer's
  ]) {
    s = nextLiveSlot(s, { here: true, live: "ship it", pending: P, phase: "review", lastUser: row });
    assert.equal(s?.kind, "review", row.id);
    assert.equal(s?.pending, P);
  }
  s = nextLiveSlot(s, { here: true, live: "ship it", pending: P, phase: "waiting_llm", lastUser: { id: "m9", content: "ship it!", self: true } });
  assert.equal(s?.kind, "done", "once submitted, the viewer's row with the submitted words is the hand-off");
});

test("nextLiveSlot: an unrelated newer user row while speaking keeps the bubble", () => {
  let s = nextLiveSlot(null, { here: true, live: "turn on the", pending: null, phase: "listening", lastUser: earlier });
  s = nextLiveSlot(s, { here: true, live: "turn on the lights", pending: null, phase: "listening", lastUser: { id: "r1", content: "Relay", self: false } });
  assert.equal(s?.kind, "speaking");
  assert.equal(s?.text, "turn on the lights");
  s = nextLiveSlot(s, { here: true, live: "turn on the lights", pending: null, phase: "listening", lastUser: { id: "r2", content: "Something else", self: true } });
  assert.equal(s?.kind, "speaking");
});

test("nextLiveSlot: a matching row during an unsent countdown (another tab) keeps the review", () => {
  let s = nextLiveSlot(null, { here: true, live: "ship it", pending: P, phase: "review", lastUser: earlier });
  const other = { id: "m5", content: "Ship it.", self: true };
  s = nextLiveSlot(s, { here: true, live: "ship it", pending: P, phase: "review", lastUser: other });
  assert.equal(s?.kind, "review");
  assert.equal(s?.pending, P);
  s = nextLiveSlot(s, { here: true, live: "ship it", pending: P, phase: "waiting_llm", lastUser: other });
  assert.equal(s?.kind, "done");
});

test("nextLiveSlot: canonical message lands while the review payload is still set", () => {
  let s = nextLiveSlot(null, { here: true, live: "ship it", pending: P, phase: "review", lastUser: earlier });
  assert.equal(s?.kind, "review");
  // Submitted (phase moved on) while pendingSubmit is still set: hands off.
  s = nextLiveSlot(s, { here: true, live: "ship it", pending: P, phase: "waiting_llm", lastUser: canonical });
  assert.equal(s?.kind, "done");
  // The same payload never rebuilds the old countdown, whatever the phase.
  for (const phase of ["review", "waiting_llm"]) {
    s = nextLiveSlot(s, { here: true, live: "ship it", pending: P, phase, lastUser: canonical });
    assert.equal(s?.kind, "done", phase);
  }
  s = nextLiveSlot(s, { here: true, live: "ship it", pending: null, phase: "waiting_llm", lastUser: canonical });
  assert.equal(s?.kind, "done");
  // A new utterance's review shows.
  const P2 = { text: "Next one.", seconds: 3, deadline: 0 };
  s = nextLiveSlot(s, { here: true, live: "", pending: P2, phase: "review", lastUser: canonical });
  assert.equal(s?.kind, "review");
  assert.equal(s?.text, "Next one.");
});

test("nextLiveSlot: canonical message lands while the socket still holds live text", () => {
  // (a) Speaking, sent; the SSE user message arrives before response.created.
  let s = nextLiveSlot(null, { here: true, live: "ship it", pending: null, phase: "listening", lastUser: earlier});
  assert.equal(s?.kind, "speaking");
  s = nextLiveSlot(s, { here: true, live: "ship it", pending: null, phase: "waiting_llm", lastUser: earlier});
  assert.equal(s?.kind, "sent");
  s = nextLiveSlot(s, { here: true, live: "ship it", pending: null, phase: "waiting_llm", lastUser: canonical });
  assert.equal(s?.kind, "done", "hidden in the same render as the real message");
  // The stale live words don't rebuild a bubble, in any phase, until new speech.
  for (const phase of ["waiting_llm", "streaming_text", "listening"]) {
    s = nextLiveSlot(s, { here: true, live: "ship it", pending: null, phase, lastUser: canonical });
    assert.equal(s?.kind, "done", phase);
  }
  s = nextLiveSlot(s, { here: true, live: "and another", pending: null, phase: "listening", lastUser: canonical });
  assert.equal(s?.kind, "speaking");
  // Mounted mid-turn with the canonical message already newest: nothing shows.
  const late = nextLiveSlot(null, { here: true, live: "ship it", pending: null, phase: "streaming_text", lastUser: canonical });
  assert.ok(!late || late.kind === "done");
});

test("nextLiveSlot: Send now during the countdown leaves one bubble, not a second copy", () => {
  // Review shows the cleaned text while the live line still holds the raw words.
  let s = nextLiveSlot(null, { here: true, live: "uh ship it", pending: P, phase: "review", lastUser: earlier });
  assert.equal(s?.kind, "review");
  // Send now: the slot is marked sent, pending clears, engine goes to "captured".
  s = { kind: "sent", text: s!.text, after: s!.after };
  s = nextLiveSlot(s, { here: true, live: "uh ship it", pending: null, phase: "captured", lastUser: earlier });
  assert.equal(s?.kind, "sent", "never back to a speaking bubble of the raw words");
  assert.equal(s?.text, "Ship it.");
  s = nextLiveSlot(s, { here: true, live: "uh ship it", pending: null, phase: "waiting_llm", lastUser: canonical });
  assert.equal(s?.kind, "done");
});

test("nextLiveSlot: a spoken Send now hands off to the cleaned canonical row", () => {
  let s = nextLiveSlot(null, { here: true, live: "uh turn on lights", pending: null, phase: "listening", lastUser: earlier });
  s = { kind: "sent", text: s!.text, after: s!.after };
  s = nextLiveSlot(s, { here: true, live: "uh turn on lights", pending: null, phase: "captured", lastUser: earlier });
  assert.equal(s?.kind, "sent");
  s = nextLiveSlot(s, { here: true, live: "uh turn on lights", pending: null, phase: "streaming_text", lastUser: { id: "m3", content: "Turn on the lights.", self: true } });
  assert.equal(s?.kind, "done");
});

test("nextLiveSlot: review moves to waiting_llm after the canonical message landed", () => {
  // (b) Live already empty; the review slot sees lastUser advance before the phase.
  let s = nextLiveSlot(null, { here: true, live: "", pending: P, phase: "review", lastUser: earlier});
  assert.equal(s?.kind, "review");
  assert.equal(s?.text, "Ship it.");
  s = nextLiveSlot(s, { here: true, live: "", pending: null, phase: "waiting_llm", lastUser: canonical });
  assert.equal(s?.kind, "done", "never a second sent bubble");
  // Review text is the server's transcript only, even with the live line still set.
  const r = nextLiveSlot(null, { here: true, live: "ship it", pending: P, phase: "review", lastUser: earlier});
  assert.equal(r?.text, "Ship it.");
});

/** Feeds [live, phase, lastUser] steps through the slot, as renders do (each settles before the next). */
function slots(start: Parameters<typeof nextLiveSlot>[0], ...steps: [string, string, Parameters<typeof nextLiveSlot>[1]["lastUser"]][]) {
  let s = start;
  return steps.map(([live, phase, lastUser]) => {
    const now = { here: true, live, pending: null, phase, lastUser };
    s = nextLiveSlot(nextLiveSlot(s, now), now);
    assert.deepEqual(nextLiveSlot(s, now), s, `${live} / ${phase} settles`);
    return s;
  });
}

test("TASK-4338: words said over the bot grow as they are heard", () => {
  const sent = { id: "m2", content: "Tell me a story", self: true };
  const seen = slots(null,
    ["tell me a story", "listening", earlier], ["tell me a story", "speaking_tts", earlier],
    ["tell me a story", "speaking_tts", sent], ["", "speaking_tts", sent],
    ["at", "speaking_tts", sent], ["at least two hundred words", "speaking_tts", sent],
    ["at least two hundred words please", "listening", sent], ["at least two hundred words please run", "speaking_tts", sent],
    ["at least two hundred words please run it", "waiting_llm", sent],
  );
  assert.deepEqual(seen.map((s) => s?.kind), ["speaking", "sent", "done", "done", "speaking", "speaking", "speaking", "speaking", "speaking"]);
  assert.equal(seen[5]?.text, "at least two hundred words");
});

test("TASK-4338: words said over the bot leave once their message lands", () => {
  const mine = { id: "m2", content: "Stop there.", self: true };
  const seen = slots(null, ["", "speaking_tts", earlier], ["stop", "speaking_tts", earlier], ["stop there", "speaking_tts", earlier], ["", "speaking_tts", earlier], ["", "speaking_tts", mine]);
  assert.deepEqual(seen.map((s) => s?.kind), [undefined, "speaking", "speaking", "sent", "done"]);
  assert.equal(seen[3]?.text, "stop there");
});

test("TASK-4338: the words that were sent are never taken for new speech", () => {
  const seen = slots(null, ["ship it", "listening", earlier], ["ship it", "waiting_llm", earlier], ["ship it", "streaming_text", earlier], ["", "streaming_text", earlier], ["", "speaking_tts", earlier]);
  assert.deepEqual(seen.map((s) => s?.kind), ["speaking", "sent", "sent", "sent", "sent"]);
  // Still being transcribed as the turn goes out.
  assert.equal(slots(null, ["ship", "listening", earlier], ["ship it", "waiting_llm", earlier], ["ship it", "waiting_llm", earlier]).at(-1)?.kind, "sent");
});

test("Cancel removes the live message and sends nothing", async () => {
  reset();
  const { host, unmount } = await mount(null);
  await act(async () => { setPhase("review"); useVoiceCallControls.setState({ pendingSubmit: { text: "never mind", seconds: 3, deadline: Date.now() + 3000 } }); });
  await click(host, "Cancel");
  assert.deepEqual(calls, ["cancel"]);
  assert.equal(q(host, "[data-testid=call-live-message]").length, 0);
  await unmount();
});

test("Edit moves the words into this bot's composer and later speech joins the draft", async () => {
  reset();
  const { host, unmount } = await mount(null);
  await act(async () => { setPhase("review"); useVoiceCallControls.setState({ pendingSubmit: { text: "draft this", seconds: 3, deadline: Date.now() + 3000 } }); });
  await click(host, "Edit");
  assert.equal(useChatUiStore.getState().byBot[BOT]?.draft, "draft this");
  assert.equal(useCallComposerHeld.getState().bot, BOT);
  assert.equal(q(host, "[data-testid=call-live-message]").length, 0);
  await act(async () => useVoiceCallControls.setState({ liveUserText: "and more" }));
  assert.match(host.textContent ?? "", /Adding to your draft/);
  await unmount();
});

test("Stop sits under the reply while the bot speaks", async () => {
  reset();
  const { host, unmount } = await mount(null);
  await act(async () => setPhase("speaking_tts"));
  assert.ok(host.querySelector("[data-testid=call-live-reply]"));
  await click(host, "Stop");
  assert.deepEqual(calls, ["stop"]);
  await unmount();
});

test("TASK-3130: no reply Stop while this bot's composer is on screen; it returns when the composer leaves", async () => {
  reset();
  const { useComposerPresenceReport } = await import("./callComposerPresence");
  const { host, unmount } = await mount(null);
  await act(async () => setPhase("speaking_tts"));
  assert.ok(host.querySelector('[title="Stop"]'), "no composer: Stop shows");
  // A composer of this bot reports itself (no IntersectionObserver here, so it counts as visible).
  const cHost = document.createElement("div");
  document.body.appendChild(cHost);
  const cRoot = createRoot(cHost as unknown as Element);
  function FakeComposer({ bot }: { bot: string }) {
    const ref = React.useRef<HTMLDivElement>(null);
    useComposerPresenceReport(bot, ref);
    return <div ref={ref} />;
  }
  await act(async () => cRoot.render(<FakeComposer bot="other-bot" />));
  assert.ok(host.querySelector('[title="Stop"]'), "another bot's composer does not hide it");
  await act(async () => cRoot.render(<FakeComposer bot={BOT} />));
  assert.equal(q(host, '[title="Stop"]').length, 0, "composer on screen: the row Stop covers it");
  assert.equal(q(host, "[data-testid=call-live-reply]").length, 0);
  await act(async () => cRoot.unmount());
  assert.ok(host.querySelector('[title="Stop"]'), "composer gone (e.g. avatar page): Stop is back");
  await unmount();
});

test("TASK-3130: the per-message 'Stop this turn' hides while this bot's composer is on screen (streaming, no call)", async () => {
  reset();
  const { useComposerPresenceReport } = await import("./callComposerPresence");
  const { MessageStopButton } = await import("./turns/MessageStopButton");
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  await act(async () => root.render(<MessageStopButton botId={BOT} onAbort={() => {}} className="x" />));
  const stopBtn = () => host.querySelector('button[title="Stop this turn"]');
  assert.ok(stopBtn(), "no composer: Stop this turn shows");
  const cHost = document.createElement("div");
  document.body.appendChild(cHost);
  const cRoot = createRoot(cHost as unknown as Element);
  function FakeComposer({ bot }: { bot: string }) {
    const ref = React.useRef<HTMLDivElement>(null);
    useComposerPresenceReport(bot, ref);
    return <div ref={ref} />;
  }
  await act(async () => cRoot.render(<FakeComposer bot="other-bot" />));
  assert.ok(stopBtn(), "another bot's composer does not hide it");
  await act(async () => cRoot.render(<FakeComposer bot={BOT} />));
  assert.ok(stopBtn() === null, "composer on screen: the row Stop covers it");
  assert.ok(host.querySelector("span.invisible[aria-hidden=true]"), "slot kept so the row does not shift");
  await act(async () => cRoot.unmount());
  assert.ok(stopBtn(), "composer gone: Stop this turn is back");
  await act(async () => root.unmount());
});

test("TASK-3081: an utterance saved as a mid-reply interrupt hands off, so it shows once", async () => {
  const { newestUserMessage } = await import("./CallLiveMessage");
  const { projectInterruptTimeline } = await import("./interruptTimeline");
  const raw = [
    { id: "u1", role: "user", content: "It's in a call.", author },
    { id: "u2", role: "user", content: "So it just needs to be indented more.", author, interruptSourceMessageId: "u1", interruptContentOffset: 0 },
  ] as Message[];
  // The projected transcript moves the interrupt inside the reply it interrupted.
  const projected = projectInterruptTimeline(raw).visibleMessages;
  assert.equal(newestUserMessage(projected, "viewer")?.id, "u1");
  const before = newestUserMessage(raw.slice(0, 1), "viewer");
  let s = nextLiveSlot(null, { here: true, live: "so it just needs to be indented more", pending: null, phase: "waiting_llm", lastUser: before });
  assert.equal(s?.kind, "sent");
  s = nextLiveSlot(s, { here: true, live: "so it just needs to be indented more", pending: null, phase: "waiting_llm", lastUser: newestUserMessage(raw, "viewer") });
  assert.equal(s?.kind, "done", "the interrupt row replaces the live bubble");
});

test("TASK-4094: words waiting for the keyword say so from the first word, with no countdown", async () => {
  reset();
  useVoiceCallControls.setState({ sendOnKeyword: true, sendKeyword: "over and out" });
  const { host, unmount } = await mount(null);
  const unsent = () => host.querySelector("[data-testid=call-live-unsent]")?.textContent;
  await act(async () => useVoiceCallControls.setState({ liveUserText: "buy milk" }));
  assert.equal(unsent(), "Not sent yet. Say “over and out” to send.");
  await act(async () => setPhase("review", { pendingSubmit: { text: "Buy milk.", seconds: 0, deadline: Date.now(), keyword: "over and out" } }));
  assert.equal(unsent(), "Not sent yet. Say “over and out” to send.");
  await act(async () => useOpenMic.setState({ signal: "silent" }));
  assert.equal(unsent(), "Not sent yet. No mic signal, so press Send now.", "TASK-4130: the keyword can't be heard");
  await act(async () => useOpenMic.setState({ signal: "sound" }));
  assert.equal(q(host, "[data-testid=call-live-countdown]").length, 0);
  assert.match(host.querySelector("[data-testid=call-live-message]")!.className, /waiting/);
  assert.equal(q(host, '[title="Cancel"]').length, 0, "one name for discarding, in both states");
  await act(async () => useVoiceCallControls.setState({ controls: { ...useVoiceCallControls.getState().controls!, isPaused: true, sendNow: () => { setPhase("captured", { pendingSubmit: null }); return true; } } }));
  assert.match(unsent() ?? "", /Auto-reply is paused, so press Send now\./);
  await click(host, "Send now");
  assert.equal(unsent(), undefined, "sent: the line goes");
  await unmount();
});

test("TASK-4094: waiting for the keyword, each button keeps its place while talking comes and goes", async () => {
  reset();
  useVoiceCallControls.setState({ sendOnKeyword: true, sendKeyword: "over and out" });
  const { host, unmount } = await mount(null);
  const row = () => Array.from(q(host, ".call-live-acts button"), (b) => `${b.closest(".invisible") ? "-" : "+"}${b.getAttribute("title")}`);
  const pendingSubmit = { text: "Buy milk.", seconds: 0, deadline: Date.now(), keyword: "over and out" };
  await act(async () => useVoiceCallControls.setState({ liveUserText: "buy milk" }));
  const talking = ["+Start over", "-Edit", "+Send now"];
  assert.deepEqual(row(), talking);
  const discard = host.querySelector('[title="Start over"]');
  await act(async () => setPhase("captured", { liveUserText: "" }));
  assert.deepEqual(row(), ["+Start over", "-Edit", "-Send now"]);
  await act(async () => setPhase("review", { pendingSubmit }));
  assert.deepEqual(row(), ["+Start over", "+Edit", "+Send now"]);
  await act(async () => setPhase("listening", { pendingSubmit: null, liveUserText: "buy milk and eggs" }));
  assert.deepEqual(row(), talking);
  assert.ok(host.querySelector('[title="Start over"]') === discard,"the same button, not a new one under the thumb");
  await click(host, "Start over");
  await act(async () => setPhase("review", { pendingSubmit }));
  await click(host, "Start over");
  assert.deepEqual(calls, ["startOver", "cancel"]);
  assert.equal(q(host, "[data-testid=call-live-message]").length, 0);
  await unmount();
});

test("TASK-4094: a typed keyword is kept when the menu closes with the field still focused", async () => {
  reset();
  const { CallSettingRows } = await import("./callSettings");
  useVoiceCallControls.setState({ sendOnKeyword: true, sendKeyword: "send it" });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  await act(async () => root.render(<QueryClientProvider client={queryClient}><CallSettingRows controls={controls()} /></QueryClientProvider>));
  const field = host.querySelector('[aria-label="Keyword"]') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, "over and out");
    field.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
  });
  assert.equal(useVoiceCallControls.getState().sendKeyword, "send it", "not saved mid-word");
  await act(async () => root.unmount());
  assert.equal(useVoiceCallControls.getState().sendKeyword, "over and out");
  useVoiceCallControls.getState().setSendKeyword("");
});

test("TASK-4514: the working tone stays in reach, and as chosen, while this device is muted", async () => {
  reset();
  const { CallSettingRows } = await import("./callSettings");
  const { PreferencesContext } = await import("@/lib/preferences");
  const { ACCOUNT_PREF_KEYS } = await import("@/lib/prefKeys");
  const saved: unknown[] = [];
  const get = <T,>(key: string, fallback: T) => (key === ACCOUNT_PREF_KEYS.callWorkingTone ? false : fallback) as T;
  const prefs = { get, set: (key: string, value: unknown) => { saved.push([key, value]); }, remove() {}, setEntry() {}, initialize: async () => null, owner: null, loadError: false, loading: false };
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  await act(async () => root.render(<QueryClientProvider client={queryClient}><PreferencesContext.Provider value={prefs}><CallSettingRows controls={controls()} /></PreferencesContext.Provider></QueryClientProvider>));
  const toggle = (label: string) => host.querySelector(`[role="switch"][aria-label="${label}"]`) as HTMLButtonElement;
  const press = (label: string) => act(async () => toggle(label).click());
  assert.equal(toggle("Working tone, all devices").getAttribute("aria-checked"), "false");
  await press("Call sounds, this device");
  assert.match(host.textContent ?? "", /All devices · Muted here/);
  assert.equal(toggle("Working tone, all devices, muted here").getAttribute("aria-checked"), "false");
  await press("Call sounds, this device");
  assert.equal(toggle("Working tone, all devices").getAttribute("aria-checked"), "false");
  assert.deepEqual(saved, [], "muting this device never saves to the account");
  await press("Working tone, all devices");
  assert.deepEqual(saved, [[ACCOUNT_PREF_KEYS.callWorkingTone, true]]);
  await act(async () => root.unmount());
  host.remove();
});

test("TASK-4094: with the setting off nothing changes", async () => {
  reset();
  const { host, unmount } = await mount(null);
  await act(async () => useVoiceCallControls.setState({ liveUserText: "buy milk" }));
  assert.equal(q(host, "[data-testid=call-live-unsent]").length, 0);
  await unmount();
});
