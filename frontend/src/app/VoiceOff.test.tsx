// TASK-3770: voice being off is a choice, not a failure; a real failure still reports.
import "./chat/RecallEvidence.mounted.dom";
import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";

mock.module("./voiceProxyMode", { namedExports: { usesVoiceProxy: () => true } });
mock.module("./useBackendServerUrl", { namedExports: { useBackendServerUrl: () => "/api" } });

let VoiceCapabilityProvider: typeof import("./VoiceCapability").VoiceCapabilityProvider;
let useBotVoiceList: typeof import("./(app)/(dashboard)/tools/bots/_lib/useBotVoiceList").useBotVoiceList;
let VoicePageGate: typeof import("./(app)/(dashboard)/tools/tts/VoicePageGate").default;
before(async () => {
  ({ VoiceCapabilityProvider } = await import("./VoiceCapability"));
  ({ useBotVoiceList } = await import("./(app)/(dashboard)/tools/bots/_lib/useBotVoiceList"));
  ({ default: VoicePageGate } = await import("./(app)/(dashboard)/tools/tts/VoicePageGate"));
});

const cases = [
  { name: "off", capability: () => Response.json({ configured: false }), voices: 503, asks: false, notices: [], listed: 0, page: "off" },
  { name: "on", capability: () => Response.json({ configured: true }), voices: 200, asks: true, notices: [], listed: 1, page: "shown" },
  { name: "on, backend failing", capability: () => Response.json({ configured: true }), voices: 503, asks: true,
    notices: ["Couldn't load the voice list (HTTP 503)."], listed: 0, page: "shown" },
  { name: "check failed", capability: () => new Response("", { status: 502 }), voices: 502, asks: true,
    notices: ["Couldn't load the voice list (HTTP 502)."], listed: 0, page: "shown" },
] as const;

for (const c of cases) {
  test(`voice ${c.name}`, async () => {
    const requests: string[] = [];
    const notices: string[] = [];
    const onFailure = (notice: string) => { notices.push(notice); };
    let listed = -1;
    function BotsConsumer() {
      listed = useBotVoiceList(onFailure).length;
      return null;
    }
    const fetchMock = mock.method(globalThis, "fetch", async (input: string) => {
      requests.push(input);
      if (input === "/api/chat/voice-capability") return c.capability();
      return Response.json({ voices: [{ id: "sample", name: "Sample", provider: "pocket" }] }, { status: c.voices });
    });
    const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    notifyManager.setScheduler(queueMicrotask);
    try {
      await act(async () => root.render(<QueryClientProvider client={client}><VoiceCapabilityProvider>
        <BotsConsumer /><VoicePageGate title="Voices"><i>voice page</i></VoicePageGate>
      </VoiceCapabilityProvider></QueryClientProvider>));
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
      assert.equal(requests.includes("/api/v1/tts/voices"), c.asks);
      assert.deepEqual(notices, c.notices);
      assert.equal(listed, c.listed);
      const text = host.textContent ?? "";
      assert.equal(text.includes("voice page"), c.page === "shown");
      assert.equal(text.includes("Voice is off on this install."), c.page === "off");
    } finally {
      await act(async () => root.unmount());
      client.clear();
      host.remove();
      fetchMock.mock.restore();
    }
  });
}
