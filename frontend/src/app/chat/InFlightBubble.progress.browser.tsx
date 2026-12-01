// Isolated mounted phone fixture. Runner intercepts every API request; no bot turns.
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ChatStreamProvider } from "./stream/ChatStreamContext";
import { VoiceCallProvider } from "../VoiceCallContext";
import { InFlightBubble } from "./InFlightBubble";
import { useChatStore } from "./useChatStore";
import { canonicalMessageAuthor } from "./messageAuthor";
import { publishLiveUpstreamStatus, clearBotLiveUpstreamStatus } from "./status/liveUpstreamStatus";

export async function mountBlankProgressFixture() {
  const botId = "blank-progress-fixture";
  const userMessageId = "blank-progress-user";
  const host = document.createElement("main");
  host.style.cssText = "padding:16px;min-height:100vh;background:#0f172a;color:white";
  document.body.replaceChildren(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  let pending = false;
  const render = () => flushSync(() => root.render(<QueryClientProvider client={client}><VoiceCallProvider><ChatStreamProvider>
    <h1 style={{ fontSize: 14, marginBottom: 24 }}>Synthetic admitted-turn fixture</h1>
    <InFlightBubble botId={botId} userMessageId={userMessageId} palette={null} pendingTurn={pending} author={canonicalMessageAuthor("bot", botId)} />
  </ChatStreamProvider></VoiceCallProvider></QueryClientProvider>));
  const frames = async () => { for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame); };
  const sample = () => {
    const labels = [...host.querySelectorAll<HTMLElement>("[data-typing-indicator]")];
    const rect = labels[0]?.getBoundingClientRect();
    const shellRect = host.querySelector('[data-assistant-bubble]')?.getBoundingClientRect();
    return { count: labels.length, text: host.innerText, width: innerWidth, overflow: document.documentElement.scrollWidth > innerWidth,
      rect: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null,
      shellRect: shellRect ? { x: shellRect.x, y: shellRect.y, width: shellRect.width, height: shellRect.height } : null };
  };
  render(); await frames();
  const queued = sample();
  pending = true; render(); await frames();
  const admitted = sample();
  const label = host.querySelector('[role="status"]');
  flushSync(() => useChatStore.getState().setPartialResponse(botId, userMessageId, "\n\n \t"));
  await new Promise(resolve => setTimeout(resolve, 180)); await frames();
  const whitespace = { ...sample(), sameNode: label === host.querySelector('[role="status"]') };
  const shell = host.querySelector('[data-assistant-bubble]');
  const transitions = [];
  for (const phase of ["waiting_model", "reasoning", "retrying", "reconnecting", "compacting", "stalled"] as const) {
    flushSync(() => publishLiveUpstreamStatus({ botId, userMessageId, turnId: "blank-progress-turn", phase, state: phase, text: phase, since: 1, updatedAt: 1000 }));
    await frames(); transitions.push({ phase, ...sample(), sameShell: shell === host.querySelector('[data-assistant-bubble]') });
  }
  flushSync(() => clearBotLiveUpstreamStatus(botId)); await frames();
  transitions.push({ phase: "phase-cleared", ...sample(), sameShell: shell === host.querySelector('[data-assistant-bubble]') });
  flushSync(() => useChatStore.getState().setPartialReasoning(botId, userMessageId, "Synthetic reasoning")); await frames();
  transitions.push({ phase: "live-reasoning", ...sample(), sameShell: shell === host.querySelector('[data-assistant-bubble]') });
  flushSync(() => useChatStore.getState().setPartialReasoning(botId, userMessageId, "")); await frames();
  transitions.push({ phase: "reasoning-cleared", ...sample(), sameShell: shell === host.querySelector('[data-assistant-bubble]') });
  return { queued, admitted, whitespace, transitions,
    finish: async () => { flushSync(() => useChatStore.getState().setPartialResponse(botId, userMessageId, "Visible answer replaces typing dots."));
      await new Promise(resolve => setTimeout(resolve, 180)); await frames(); const content = sample();
      pending = false; flushSync(() => useChatStore.getState().clearPartialResponse(botId, userMessageId)); render(); await frames();
      return { content, terminal: sample() }; },
    cleanup: () => { flushSync(() => root.unmount()); client.clear(); host.remove(); },
  };
}
