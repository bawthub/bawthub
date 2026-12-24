/** TASK-3047: outside its chat the call lives in the top bar (pill or in-flow row), never over the page. */
import "./RecallEvidence.mounted.dom";
import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BOTS_QUERY_KEY } from "@/lib/useBots";
import { useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";
import { CallTopBarPill, CallTopBarWords } from "./CallTopBarPill";
import { useComposerPresence, useComposerPresenceReport } from "./callComposerPresence";
import { resetCallComposer } from "../callComposer";
import { useChatUiStore } from "./useChatUiStore";

Object.assign(globalThis, { requestAnimationFrame: () => 0, cancelAnimationFrame: () => {} });

const BOT = "sample-bot";
const calls: string[] = [];
const controls = (over: Partial<VoiceCallControls> = {}): VoiceCallControls => ({
  inCall: true, isStarting: false, botLabel: "Sample", callDuration: 65, isMuted: false, isPaused: false,
  conversationPhase: "speaking_tts", toggleCall() { calls.push("end"); }, setMuted(m: boolean) { calls.push(`mute:${m}`); }, setPaused() {},
  sendNow: () => true, callBot: BOT, sendText: () => true,
  cancelPending: () => true, startOver: () => true, stopTalking: () => true, micLevel: () => 0, voices: [], voiceId: null, setVoice() {},
  ...over,
});

async function mount(variant: "pill" | "row" | "words", extra: React.ReactNode = null) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  qc.setQueryData(BOTS_QUERY_KEY, []);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(
    <QueryClientProvider client={qc}><MemoryRouter initialEntries={["/tasks"]}><Routes>
      <Route path="/tasks" element={<>{variant === "words" ? <CallTopBarWords /> : <CallTopBarPill variant={variant} />}{extra}</>} />
      <Route path="/chat/:bot" element={<div data-testid="chat-page" />} />
    </Routes></MemoryRouter></QueryClientProvider>));
  return { host, done: async () => { await act(async () => root.unmount()); host.remove(); qc.clear(); } };
}

test("the pill shows avatar light, state word, Mute, time and End; no words, Stop, Replay or Send anyway", async () => {
  calls.length = 0;
  useVoiceCallControls.setState({ controls: controls(), liveUserText: "hello there", pendingSubmit: null, droppedUtterance: "um", botReply: "Sure, the weather" });
  const { host, done } = await mount("pill");
  const pill = host.querySelector("[data-testid=call-bar-pill]")!;
  assert.ok(pill, "pill renders off the call's chat");
  assert.equal(pill.getAttribute("data-call-light"), "speaking");
  assert.ok(pill.querySelector(":scope > [data-call-ring]"), "the call light runs round the whole pill");
  assert.equal(pill.querySelector("[data-testid=call-bar-state]")!.textContent, "Talking");
  assert.equal(pill.querySelector(".call-bar-label")!.textContent, "Sample·Talking", "bot name, then the state");
  assert.equal(pill.querySelector("[data-testid=call-time]")!.textContent?.trim(), "1:05");
  assert.ok(!pill.textContent!.includes("hello there") && !pill.textContent!.includes("weather"), "no live words or reply");
  assert.ok(pill.querySelector("[title=Stop], [title='Send anyway'], [data-testid=call-replay], [data-testid=call-dropped]") === null);
  await act(async () => pill.querySelector<HTMLButtonElement>("[data-testid=call-mute]")!.click());
  await act(async () => pill.querySelector<HTMLButtonElement>("[data-testid=call-end]")!.click());
  assert.deepEqual(calls, ["mute:true", "end"]);
  await act(async () => pill.querySelector<HTMLButtonElement>("[data-testid=call-bar-open]")!.click());
  assert.ok(host.querySelector("[data-testid=chat-page]"), "avatar/state opens the call's chat");
  await done();
});

test("the narrow row carries the same controls and nothing renders without a call", async () => {
  useVoiceCallControls.setState({ controls: controls({ isMuted: true, conversationPhase: "listening" }), liveUserText: "", pendingSubmit: null, droppedUtterance: null });
  const row = await mount("row");
  const el = row.host.querySelector("[data-testid=call-bar-row]")!;
  assert.equal(el.querySelector("[data-testid=call-bar-name]")!.textContent, "Sample", "the row names the bot too");
  assert.equal(el.getAttribute("data-call-light"), "muted");
  assert.ok(el.querySelector("[data-testid=call-mute][aria-pressed=true]"));
  await row.done();
  useVoiceCallControls.setState({ controls: controls({ inCall: false }) });
  const none = await mount("pill");
  assert.ok(none.host.querySelector(".call-bar") === null);
  await none.done();
});

test("the in-page call takes layout: no fixed or absolute placement, no above-dialog stage", () => {
  const css = readFileSync(fileURLToPath(new URL("./CallFollowerCard.css", import.meta.url)), "utf8");
  assert.ok(!/call-fol-stage|--call-fol-lift/.test(css), "floating stage and composer lift are gone");
  for (const rule of css.match(/\.call-bar[^{]*\{[^}]*\}/g) ?? []) assert.ok(!/position:\s*(fixed|absolute)/.test(rule), rule);
  assert.match(css, /@container topbar/);
});

test("the pill never shrinks: it sticks left of the right panel and keeps the full name", () => {
  const css = readFileSync(fileURLToPath(new URL("./CallFollowerCard.css", import.meta.url)), "utf8");
  const pill = css.match(/\.call-bar-pill \{([^}]*)\}/)![1];
  assert.match(pill, /flex:\s*none/);
  assert.match(pill, /position:\s*sticky/);
  assert.match(pill, /right:\s*calc\(var\(--app-right-panel-width, 0px\)/);
  assert.doesNotMatch(pill, /max-width/);
  assert.match(css, /\.call-bar-pill \.call-bar-name, \.call-bar-pill \.call-bar-state \{[^}]*overflow:\s*visible/);
});

const PENDING = () => ({ text: "Move it to Friday.", seconds: 5, deadline: Date.now() + 5000 });
const text = (host: Element) => host.querySelector("[data-testid=call-live-text]")?.textContent ?? null;

test("TASK-3779: live words, then the exact pending text with its actions, then nothing", async () => {
  calls.length = 0;
  useVoiceCallControls.setState({ controls: controls({ conversationPhase: "listening" }), liveUserText: "", pendingSubmit: null, droppedUtterance: null, botReply: "" });
  const { host, done } = await mount("words");
  assert.equal(host.innerHTML, "", "nothing live, nothing shown");
  await act(async () => useVoiceCallControls.setState({ liveUserText: "move it to friday" }));
  assert.equal(text(host), "move it to friday");
  assert.ok(host.querySelector("[title='Send now']") && !host.querySelector("[title=Cancel]"));
  await act(async () => useVoiceCallControls.setState({ controls: controls({ conversationPhase: "review" }), pendingSubmit: PENDING() }));
  assert.equal(text(host), "Move it to Friday.", "the exact text that will be sent");
  for (const t of ["Cancel", "Edit", "Send now"]) assert.ok(host.querySelector(`[title="${t}"]`), t);
  assert.ok(!host.querySelector("[data-testid=call-live-countdown]"), "the bar carries the countdown");
  await act(async () => useVoiceCallControls.setState({ controls: controls({ conversationPhase: "speaking_tts" }), pendingSubmit: null, liveUserText: "", botReply: "Done" }));
  assert.equal(host.innerHTML, "", "sent words leave and the reply is never shown");
  await done();
});

test("TASK-3779: Edit moves the words to the draft and opens the call's chat", async () => {
  resetCallComposer();
  useChatUiStore.getState().setDraft(BOT, "");
  useVoiceCallControls.setState({ controls: controls({ conversationPhase: "review" }), liveUserText: "", pendingSubmit: PENDING() });
  const { host, done } = await mount("words");
  await act(async () => host.querySelector<HTMLButtonElement>("[title=Edit]")!.click());
  assert.equal(useChatUiStore.getState().byBot[BOT]?.draft, "Move it to Friday.");
  assert.ok(host.querySelector("[data-testid=chat-page]"));
  await done();
  resetCallComposer();
  useChatUiStore.getState().setDraft(BOT, "");
});

test("TASK-3779: no second copy while the call's chat is on the page, even under a dialog", async () => {
  function Composer() {
    const ref = React.useRef<HTMLDivElement>(null);
    useComposerPresenceReport(BOT, ref);
    return <div ref={ref} />;
  }
  const saved = globalThis.IntersectionObserver;
  // Without an observer a mounted composer counts as visible.
  Object.assign(globalThis, { IntersectionObserver: undefined });
  useVoiceCallControls.setState({ controls: controls({ conversationPhase: "listening" }), liveUserText: "hello", pendingSubmit: null });
  const { host, done } = await mount("words", <Composer />);
  assert.equal(text(host), null);
  await act(async () => useComposerPresence.setState({ covered: true }));
  assert.equal(text(host), null);
  await act(async () => useComposerPresence.setState({ covered: false }));
  await done();
  Object.assign(globalThis, { IntersectionObserver: saved });
});

test("TASK-3779: the bar counts down to the send", async () => {
  useVoiceCallControls.setState({ controls: controls({ conversationPhase: "review" }), liveUserText: "", pendingSubmit: PENDING() });
  const { host, done } = await mount("row");
  const state = host.querySelector("[data-testid=call-bar-state]")!;
  assert.equal(state.textContent, "Sending in ");
  assert.equal(state.querySelector("[data-s]")!.getAttribute("data-s"), "5");
  assert.match(state.getAttribute("style") ?? "", /--call-live-secs: 5/);
  await done();
});
