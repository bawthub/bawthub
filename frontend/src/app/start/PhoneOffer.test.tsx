import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { MemoryRouter, useLocation } from "react-router-dom";
import type { BotRecord } from "@/lib/useBots";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";

const window = new Window({ url: "http://localhost:3000/start" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

async function press(width: number, origin: string, fetchMock: (run: typeof fetch) => void) {
  notifyManager.setScheduler(queueMicrotask);
  window.happyDOM.setViewport({ width, height: 900 });
  const { createRoot } = await import("react-dom/client");
  const { default: PhoneOffer } = await import("./PhoneOffer");
  const { ChatStreamActionsContext } = await import("@/app/chat/stream/chatStreamActions");
  const { useSplitView } = await import("@/app/chat/useSplitView");
  const { useAppStore } = await import("@/lib/useAppStore");
  useAppStore.setState({ selectedUser: "casey" });
  useSplitView.setState({ pinnedBot: null });
  fetchMock((async (url: string) => Response.json(url === "/api/system/updates" ? { address: { origin } } : { data: [] })) as typeof fetch);
  const sent: { botId: string; userMessage: { content: string }; onDelivery: (outcome: unknown) => void }[] = [];
  const actions = { getStreamsForBot: () => [], startStream: async (send: (typeof sent)[number]) => { sent.push(send); send.onDelivery({ ok: true, kind: "admitted" }); } } as unknown as React.ContextType<typeof ChatStreamActionsContext>;
  let path = "";
  const Where = () => { path = useLocation().pathname; return null; };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(
    <MemoryRouter initialEntries={["/start"]}><QueryClientProvider client={client}><ChatStreamActionsContext.Provider value={actions}>
      <PhoneOffer bot={{ slug: "jo", name: "Jo" } as BotRecord} declined={false} /><Where />
    </ChatStreamActionsContext.Provider></QueryClientProvider></MemoryRouter>));
  await act(async () => { await new Promise((done) => setImmediate(done)); });
  await act(async () => [...host.querySelectorAll("button")].find((el) => el.textContent === "Set it up")!.click());
  await act(async () => root.unmount());
  client.clear();
  host.remove();
  return { path, pinned: useSplitView.getState().pinnedBot, sent: sent.map((one) => [one.botId, one.userMessage.content]) };
}

test("Set it up opens the page with the bot's chat beside it and asks the bot to help", async (t) => {
  const result = await press(1440, "https://hub.example.test", (run) => t.mock.method(globalThis, "fetch", run));
  assert.deepEqual(result, {
    path: "/settings/phone-app", pinned: "jo",
    sent: [["jo", "Help me get your reports on my phone. The Phone app page says to open https://hub.example.test on it."]],
  });
});

test("on a narrow screen it opens the bot's chat, and a localhost install asks for the address first", async (t) => {
  const result = await press(390, "http://localhost:3000", (run) => t.mock.method(globalThis, "fetch", run));
  assert.deepEqual([result.path, result.pinned, result.sent.length, result.sent[0]![0]], ["/chat/jo", null, 1, "jo"]);
  assert.match(result.sent[0]![1]!, /can’t open this BawtHub yet.*`bash .*configure --managed-https`/);
  assert.doesNotMatch(result.sent[0]![1]!, /localhost/);
});
