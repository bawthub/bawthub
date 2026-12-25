import assert from "node:assert/strict";
import test from "node:test";
import React, { act, useLayoutEffect } from "react";
import { Window } from "happy-dom";
import { ChatStreamProvider, useChatStream } from "./ChatStreamContext";
import { VoiceCallProvider, useVoiceCall } from "../../VoiceCallContext";
import { refreshAnimationCatalog, useAnimationCatalog, type AnimationChoice } from "../../avatar/useAnimationCatalog";
import { useAvatarStore } from "../../useAvatarStore";
import { handleTurnComplete } from "../useUnifiedEventStream";
import type { TurnCompleteEvent } from "../unifiedEventTypes";

const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  HTMLElement: { configurable: true, value: win.HTMLElement },
  CustomEvent: { configurable: true, value: win.CustomEvent },
  requestAnimationFrame: { configurable: true, value: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) },
  cancelAnimationFrame: { configurable: true, value: (id: ReturnType<typeof setTimeout>) => clearTimeout(id) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

test("streaming chat shares the lazy catalog and reads fresh avatar state without a second animation path", async (t) => {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let api!: ReturnType<typeof useChatStream>;
  let voice!: ReturnType<typeof useVoiceCall>;
  let choices: AnimationChoice[] = [];
  let catalogFetches = 0;
  let releaseCatalog!: (response: Response) => void;
  const requests: Record<string, unknown>[] = [];
  const triggers: string[] = [];
  t.mock.method(useAvatarStore.getState(), "triggerAnimation", (name: string, botId: string) => { triggers.push(`${botId}:${name}`); });
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === "/api/avatar/animation-triggers") {
      catalogFetches++;
      return new Promise<Response>((resolve) => { releaseCatalog = resolve; });
    }
    if (String(input) === "/api/chat") {
      requests.push(JSON.parse(String(init?.body)));
      // This inline legacy frame must NOT trigger a second animation.
      return new Response('data: {"object":"service.animation","animation":"nod"}\n\ndata: [DONE]\n\n',
        { headers: { "Content-Type": "text/event-stream" } });
    }
    return Response.json({ activeBotIds: [], turns: [] });
  });
  function Probe() {
    const stream = useChatStream();
    const call = useVoiceCall();
    // A second consumer, as on the legacy voice surface.
    const catalog = useAnimationCatalog(call.isAvatarVisible);
    useLayoutEffect(() => { api = stream; voice = call; choices = catalog; });
    return null;
  }
  await act(async () => root.render(<VoiceCallProvider><ChatStreamProvider><Probe /></ChatStreamProvider></VoiceCallProvider>));
  const originalSend = api.startStream;
  const send = async () => {
    await act(async () => {
      await originalSend({
        botId: "avatar-regression-fixture", userId: "fixture", ttsMode: true, isAgentBot: false,
        userMessage: { id: `avatar-user-${requests.length}`, role: "user", content: "Yes!", timestamp: new Date().toISOString() },
      });
    });
    return requests.at(-1)!;
  };
  try {
    assert.equal(catalogFetches, 0, "hidden avatars do not fetch the catalog");
    assert.deepEqual(choices, []);
    const hidden = await send();
    assert.equal(hidden.avatar_visible, false);
    assert.equal(hidden.tts_mode, true);
    assert.ok(!("animations" in hidden));

    await act(async () => voice.setIsAvatarVisible(true));
    assert.equal(catalogFetches, 1, "concurrent consumers share one in-flight fetch");
    const rows = [
      { name: "nod", description: "Agreement", enabled: true, filePath: "not-sent.vrma" },
      { name: "disabled", description: "Not available", enabled: false },
    ];
    await act(async () => { releaseCatalog(Response.json(rows)); await refreshAnimationCatalog(); });
    assert.deepEqual(choices, [{ name: "nod", description: "Agreement" }]);
    assert.equal(api.startStream, originalSend, "visibility/catalog updates keep send callbacks stable");
    const visible = await send();
    assert.equal(visible.avatar_visible, true);
    assert.deepEqual(visible.animations, choices);
    assert.equal(triggers.length, 0, "inline service.animation is ignored");

    const completion: TurnCompleteEvent = {
      _type: "turn_complete", bot_id: "avatar-regression-fixture", user_id: "fixture",
      turn_id: "avatar-regression-turn", status: "completed", animation: "nod", ts: 1,
    };
    await act(async () => { handleTurnComplete(completion); handleTurnComplete(completion); });
    assert.deepEqual(triggers, ["avatar-regression-fixture:nod"], "unified completion triggers once, even when replayed");

    await act(async () => voice.setIsAvatarVisible(false));
    const hiddenAgain = await send();
    assert.equal(hiddenAgain.avatar_visible, false, "old send callback reads current visibility");
    assert.ok(!("animations" in hiddenAgain), "cached choices must not enable hidden-avatar classification");

    await act(async () => voice.setIsAvatarVisible(true));
    assert.equal(catalogFetches, 2, "activation refreshes the shared catalog");
    await act(async () => { releaseCatalog(new Response(null, { status: 503 })); await refreshAnimationCatalog(); });
    assert.deepEqual(choices, []);
    const unavailable = await send();
    assert.equal(unavailable.avatar_visible, true);
    assert.ok(!("animations" in unavailable), "catalog failures do not block chat or request classification");

    await act(async () => {
      const refresh = refreshAnimationCatalog();
      releaseCatalog(Response.json([{ name: "wave", description: null, enabled: true }]));
      await refresh;
    });
    assert.deepEqual((await send()).animations, [{ name: "wave", description: null }], "refreshed choices reach an existing send callback");

    await act(async () => {
      const refresh = refreshAnimationCatalog();
      releaseCatalog(Response.json([{ name: "wave", description: null, enabled: false }]));
      await refresh;
    });
    assert.ok(!("animations" in await send()), "all-disabled catalog stays opt-out");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
