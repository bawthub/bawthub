import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { create } from "zustand";

// TASK-2488: the history step size is one saved account preference, read
// before the step controls render and shared by every chat.
const win = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

/** A stand-in preferences provider with one server store. */
const server: Record<string, unknown> = {};
const prefs = create<{ loading: boolean; loadError: boolean; rev: number }>(() => ({ loading: true, loadError: false, rev: 0 }));
mock.module("@/lib/preferences", {
  namedExports: {
    usePreferences: () => {
      const { loading, loadError, rev } = prefs();
      return React.useMemo(() => ({
        get: (key: string, fallback: unknown) => (loading ? fallback : server[key] ?? fallback),
        set: (key: string, value: unknown) => { server[key] = value; prefs.setState((s) => ({ rev: s.rev + 1 })); },
        remove: () => undefined, owner: null, loading, loadError,
        initialize: async () => undefined,
      }), [loading, loadError, rev]); // eslint-disable-line react-hooks/exhaustive-deps
    },
  },
});

const load = () => import("./navigationModePref");
const KEY = "chat-navigation-mode";

type Seen = ReturnType<Awaited<ReturnType<typeof load>>["useChatNavigationModePreference"]>;

async function mountTwo() {
  const { useChatNavigationModePreference } = await load();
  const { createRoot } = await import("react-dom/client");
  const seen: Seen[][] = [[], []];
  function Probe({ index }: { index: number }) {
    const value = useChatNavigationModePreference();
    seen[index].push(value);
    return null;
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<><Probe index={0} /><Probe index={1} /></>));
  const cleanup = async () => { await act(async () => root.unmount()); host.remove(); };
  return { seen, cleanup };
}

test("invalid or missing saved values fall back to Prompts (TASK-2896)", async () => {
  const { CHAT_NAVIGATION_MODE_KEY, normalizeChatNavigationMode } = await load();
  assert.equal(CHAT_NAVIGATION_MODE_KEY, KEY);
  assert.equal(normalizeChatNavigationMode("messages"), "messages");
  assert.equal(normalizeChatNavigationMode("page"), "page");
  for (const value of [undefined, null, "", "Prompts", 3, {}]) assert.equal(normalizeChatNavigationMode(value), "prompts");
});

test("not ready until saved prefs load; a saved mode is the first ready value", async () => {
  prefs.setState({ loading: true, loadError: false });
  server[KEY] = "messages";
  const { seen, cleanup } = await mountTwo();
  try {
    assert.equal(seen[0].at(-1)!.ready, false);
    await act(async () => prefs.setState({ loading: false }));
    const firstReady = seen[0].find((value) => value.ready)!;
    assert.equal(firstReady.mode, "messages", "no default before the saved value");
  } finally {
    await cleanup();
  }
});

test("a selection saves once and every chat reads it; a failed load still settles", async () => {
  prefs.setState({ loading: false, loadError: false });
  delete server[KEY];
  const { seen, cleanup } = await mountTwo();
  try {
    assert.equal(seen[0].at(-1)!.mode, "prompts");
    await act(async () => seen[0].at(-1)!.setMode("turns"));
    assert.equal(server[KEY], "turns");
    assert.equal(seen[1].at(-1)!.mode, "turns", "shared by the other chat");
    const reloaded = await mountTwo();
    try {
      assert.equal(reloaded.seen[0].at(-1)!.mode, "turns", "read from the saved value on remount");
    } finally {
      await reloaded.cleanup();
    }
    await act(async () => prefs.setState({ loading: true, loadError: true }));
    assert.equal(seen[0].at(-1)!.ready, true, "an unreachable server never withholds the controls");
  } finally {
    await cleanup();
  }
});
