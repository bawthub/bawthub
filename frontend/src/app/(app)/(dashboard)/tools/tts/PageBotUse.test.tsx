import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import React, { act, useCallback, useState } from "react";
import { Window } from "happy-dom";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const win = new Window({ url: "http://localhost/voice/voices" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
after(() => win.happyDOM.abort());

// Nobody has picked a chat voice yet, so every preference reads as its default.
const setPreference = () => {};
mock.module("@/lib/preferences", { namedExports: {
  usePreference: (_key: string, fallback: unknown) => [fallback, setPreference],
  usePreferences: () => ({ loading: false }),
} });
mock.module("@/lib/useBots", { namedExports: { useBotBySlug: () => ({ bot: null, isLoading: false }) } });
mock.module("@/app/system/useSystemHealth", { namedExports: { useSystemHealth: () => ({ data: undefined, isSuccess: false, isError: false, isFetching: false }) } });
mock.module("@/app/VoiceCapability", { namedExports: { useVoiceConfigured: () => true } });
mock.module("@/app/useBackendServerUrl", { namedExports: { useBackendServerUrl: () => null } });
mock.module("@/lib/notifications/liveRefresh", { namedExports: { useLiveRefresh: () => {} } });

test("TASK-3845: picking a bot settles when no chat voice was ever saved", async () => {
  const { default: PageBotUse } = await import("./PageBotUse");
  let ready = 0;
  // Keeps the function in state, as the Voices page does; stops a loop early so it fails here.
  function Page() {
    const [, setUse] = useState<unknown>(null);
    const onReady = useCallback((use: unknown) => { if (use) ready += 1; if (ready < 5) setUse(() => use); }, []);
    return <PageBotUse slug="helper" onReady={onReady} />;
  }
  const client = new QueryClient();
  const root = createRoot(document.createElement("div") as unknown as Element);
  await act(async () => {
    root.render(<QueryClientProvider client={client}><Page /></QueryClientProvider>);
  });
  act(() => root.unmount());
  client.clear(); // its cache timers would keep the test process open
  assert.equal(ready, 1);
});
