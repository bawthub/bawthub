import "./chat/RecallEvidence.mounted.dom";
import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";

mock.module("./voiceProxyMode", { namedExports: { usesVoiceProxy: () => true } });
mock.module("./useBackendServerUrl", { namedExports: { useBackendServerUrl: () => "/api" } });
mock.module("@/lib/preferences", {
  namedExports: { usePreferences: () => ({ loading: false }), usePreference: (_key: string, fallback: unknown) => [fallback, () => {}] },
});

let VoiceCapabilityProvider: typeof import("./VoiceCapability").VoiceCapabilityProvider;
let useVoiceConfigured: typeof import("./VoiceCapability").useVoiceConfigured;
let useChatVoiceControls: typeof import("./chat/useChatVoiceControls").useChatVoiceControls;
before(async () => {
  ({ VoiceCapabilityProvider, useVoiceConfigured } = await import("./VoiceCapability"));
  ({ useChatVoiceControls } = await import("./chat/useChatVoiceControls"));
});

function ChatVoiceConsumer() {
  const configured = useVoiceConfigured();
  const { effectiveVoiceId } = useChatVoiceControls("sample-bot", "pocket:sample", false);
  return <span>{configured ? effectiveVoiceId : "No voice"}</span>;
}

for (const configured of [false, true]) {
  test(`chat startup with voice configured=${configured}`, async () => {
    const capPath = "/api/chat/voice-capability";
    const requests: string[] = [];
    const capability = Promise.withResolvers<Response>();
    const fetchMock = mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
      requests.push(input);
      if (input === capPath) {
        assert.equal(new Headers(init?.headers).get("X-BawtHub-Background"), "1");
        return capability.promise;
      }
      return Response.json({ providers: [], voices: [] });
    });
    const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    notifyManager.setScheduler(queueMicrotask);
    try {
      await act(async () => root.render(<QueryClientProvider client={client}>
        <VoiceCapabilityProvider><ChatVoiceConsumer /><ChatVoiceConsumer /></VoiceCapabilityProvider>
      </QueryClientProvider>));
      assert.deepEqual(requests, [capPath]);
      assert.equal(host.textContent, "No voiceNo voice");
      await act(async () => capability.resolve(Response.json({ configured })));
      assert.deepEqual(requests.toSorted(), (configured ? [
        capPath, "/api/v1/tts/providers", "/api/v1/tts/voices", "/api/v1/tts/voices?only_available=false",
      ] : [capPath]).toSorted());
      assert.equal(host.textContent, configured ? "pocket:samplepocket:sample" : "No voiceNo voice");
    } finally {
      await act(async () => root.unmount());
      client.clear();
      host.remove();
      fetchMock.mock.restore();
    }
  });
}
