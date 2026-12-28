import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Routes, Route, useNavigate, useParams } from "react-router-dom";
import { Window } from "happy-dom";
import { BOTS_QUERY_KEY, useBots, type BotRecord } from "@/lib/useBots";
import { useBotRouteState } from "../(app)/(fullscreen)/_botShell/useBotRouteState";
import { createOrResumeFirstBot } from "./api";
import { detectFirstRun } from "./firstRun";
import FirstRunGate from "./FirstRunGate";
import { useOpenSetupChat } from "./useOpenSetupChat";
import { emitAppEvent } from "@/lib/appEvents";

const slug = "first-chat";
const firstBot: BotRecord = { slug, name: "First Chat", aliases: null, tags: [] };

function SetupFixture({ start }: { start?: boolean }) {
  const navigate = useNavigate();
  const { isLoading } = useBots(); // The optional integration panels load this during Setup.
  const openSetupChat = useOpenSetupChat(() => {}, (to) => { void navigate(to, { replace: true }); });
  return <button disabled={isLoading} onClick={async () => {
    await createOrResumeFirstBot({ slug, name: firstBot.name, endpointId: 42, systemPrompt: "Be helpful", voiceEnabled: false }, null);
    emitAppEvent("app:bots-updated"); // App shell listeners are not mounted yet.
    const status = await detectFirstRun();
    if (status.state === "configured") await openSetupChat(slug, { start });
  }}>Create and open</button>;
}

function ChatFixture() {
  const { bot = "" } = useParams();
  const route = useBotRouteState(bot);
  const { bots } = useBots();
  return <output data-route={route} data-stream-bots={bots.map(bot => bot.slug).join(",")} />;
}

for (const start of [false, true]) test(start ? "a new install's setup ends on the start page"
  : "the fresh Setup roster hands off to the exact first-bot route and stream scope", async (t) => {
  const win = new Window({ url: "http://localhost/setup" });
  Object.defineProperties(globalThis, {
    window: { configurable: true, value: win },
    document: { configurable: true, value: win.document },
    navigator: { configurable: true, value: win.navigator },
    CustomEvent: { configurable: true, value: win.CustomEvent },
    IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  });
  notifyManager.setScheduler(queueMicrotask);
  const { createRoot } = await import("react-dom/client");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let created = false;
  const botReads: boolean[] = [];
  const saved: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (path: string, init?: RequestInit) => {
    if (path === "/api/chat/bots") {
      botReads.push(created);
      return Response.json({ data: created ? [firstBot] : [] });
    }
    if (path === "/api/chat/proxy/v1/profiles?entity_type=user") {
      return Response.json({ profiles: [{ entity_id: "owner" }] });
    }
    if (path === "/api/preferences") {
      saved.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true });
    }
    assert.equal(path, "/api/chat/proxy/v1/setup/first-bot");
    assert.equal(init?.method, "POST");
    assert.equal(JSON.parse(String(init?.body)).slug, slug);
    created = true;
    return Response.json({ ok: true, bot: firstBot, preferences: {} });
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/setup"]}>
          <Routes>
            <Route path="/setup" element={<SetupFixture start={start} />} />
            <Route path="/start" element={<FirstRunGate><p>start page</p></FirstRunGate>} />
            <Route path="/chat/:bot" element={<FirstRunGate><ChatFixture /></FirstRunGate>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    ));
    assert.deepEqual(client.getQueryData(BOTS_QUERY_KEY), [], "Setup caches the real empty roster");
    const create = host.querySelector("button");
    assert.ok(create && !create.disabled);
    await act(async () => create.click());
    assert.deepEqual(saved, start ? [{ "chat-reasoning-fold-at-end": true }] : [], "only a new install folds thinking when a reply ends");
    if (start) {
      assert.equal(host.textContent, "start page");
      return;
    }
    assert.deepEqual(botReads, [false, true, true], "the gate refetches over Setup's empty roster and chat reuses that read");
    const chat = host.querySelector("output");
    assert.equal(chat?.dataset.route, "valid", "exact live slug works even when aliases are unreadable");
    assert.equal(chat?.dataset.streamBots, slug);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    await win.happyDOM.close();
  }
});
