import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { create } from "zustand";

// TASK-2488 (Codex review): the step size is shared, so a change made in one
// pane (or another tab) must supersede the other pane's in-flight seeks even
// though that pane's own changeMode never ran.
const win = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const server: Record<string, unknown> = { "chat-navigation-mode": "messages" };
const prefs = create<{ rev: number }>(() => ({ rev: 0 }));
mock.module("@/lib/preferences", {
  namedExports: {
    usePreferences: () => {
      const rev = prefs((s) => s.rev);
      return React.useMemo(() => ({
        get: (key: string, fallback: unknown) => server[key] ?? fallback,
        set: (key: string, value: unknown) => { server[key] = value; prefs.setState((s) => ({ rev: s.rev + 1 })); },
        remove: () => undefined, owner: "a", loading: false, loadError: false,
        initialize: async () => undefined,
      }), [rev]); // eslint-disable-line react-hooks/exhaustive-deps
    },
  },
});

/** Each pane's seek cancellations, keyed by its bot. */
const cancels: Record<string, string[]> = {};
mock.module("./usePromptNavigation", {
  namedExports: {
    usePromptNavigation: (options: { botId: string }) => ({
      cancelSeek: React.useCallback(() => { (cancels[options.botId] ??= []).push("message"); }, [options.botId]),
    }),
  },
});
mock.module("./usePageNavigation", {
  namedExports: {
    usePageNavigation: (options: { botId: string }) => ({
      cancel: React.useCallback(() => { (cancels[options.botId] ??= []).push("page"); }, [options.botId]),
      goPage: () => undefined, seeking: null, failed: null,
    }),
  },
});

test("a mode change from another pane cancels this pane's in-flight seeks", async () => {
  const { useChatNavigation } = await import("./useChatNavigation");
  const { createRoot } = await import("react-dom/client");
  type Nav = ReturnType<typeof useChatNavigation>;
  const latest: Record<string, Nav> = {};
  const locks: string[] = [];
  const scrollLock = {
    scrollPage: () => undefined, setScrollSuspended: () => undefined,
    lock: () => { locks.push("lock"); },
  };
  function Pane({ bot, locked }: { bot: string; locked: boolean }) {
    latest[bot] = useChatNavigation({
      botId: bot, sessionId: null, scrollLock, followLatest: () => undefined, isScrollLocked: locked,
    } as unknown as Parameters<typeof useChatNavigation>[0]);
    return null;
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<><Pane bot="a" locked={false} /><Pane bot="b" locked /></>));
    assert.equal(latest.b.mode, "messages");
    cancels.b = [];
    await act(async () => latest.a.changeMode("page"));
    assert.equal(latest.b.mode, "page", "shared mode reaches the other pane");
    assert.deepEqual(cancels.b, ["page", "message"], "the other pane's seeks are superseded");
    assert.deepEqual(locks, ["lock"], "a locked reader keeps its place");
    cancels.b = [];
    await act(async () => root.render(<><Pane bot="a" locked={false} /><Pane bot="b" locked /></>));
    assert.deepEqual(cancels.b, [], "re-rendering without a mode change cancels nothing");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
