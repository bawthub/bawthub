import assert from "node:assert/strict";
import { after, test } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Window } from "happy-dom";
import { useThreadSearch } from "./useThreadSearch";
import { normalizeThread, type ThreadMeta } from "./useThreadStore";

const window = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
after(() => window.happyDOM.abort());

const raw = (id: string, text: string) => ({
  id, bot_id: "fixture", status: "archived", started_at: "2026-11-01T00:00:00Z",
  ended_at: null, archived_at: null, first_message_text: text, session_metadata: {},
});
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });

function mount(initial: { query: string; threads: ThreadMeta[] }) {
  let props = { botId: "fixture", userId: "viewer", ...initial };
  let hits: ThreadMeta[] = [];
  const root = createRoot(window.document.createElement("div") as unknown as Element);
  function Fixture() { hits = useThreadSearch(props); return null; }
  return {
    hits: () => hits,
    render: async (next: Partial<typeof props> = {}) => {
      props = { ...props, ...next };
      await act(async () => root.render(<Fixture />));
    },
    unmount: () => act(async () => root.unmount()),
  };
}

test("server-only hits merge in, then vanish when the store changes and the refetch fails", async (t) => {
  let fail = false;
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (input: string) => {
    calls += 1;
    assert.match(input, /query=needle/);
    if (fail) throw new Error("offline");
    return Response.json({ sessions: [raw("older", "find the needle")] });
  });
  const loaded = normalizeThread(raw("loaded", "a loaded needle"));
  const view = mount({ query: "needle", threads: [loaded] });
  try {
    await view.render();
    assert.deepEqual(view.hits().map((t) => t.id), ["loaded"]); // local first, no wait
    await settle();
    assert.deepEqual(view.hits().map((t) => t.id), ["loaded", "older"]);

    // Removing/renaming any row yields a new store snapshot; the next read fails.
    fail = true;
    await view.render({ threads: [loaded] });
    await settle();
    assert.equal(calls, 2);
    assert.deepEqual(view.hits().map((t) => t.id), ["loaded"]);

    // A scope change never shows another scope's hits.
    fail = false;
    await view.render({ botId: "other" });
    assert.deepEqual(view.hits().map((t) => t.id), ["loaded"]);
  } finally {
    await view.unmount();
  }
});

test("a renamed server-only hit shows the refetched name", async (t) => {
  let name = "first name";
  t.mock.method(globalThis, "fetch", async () => Response.json({
    sessions: [{ ...raw("older", "needle text"), session_metadata: { title: name, title_source: "user" } }],
  }));
  const view = mount({ query: "needle", threads: [] });
  try {
    await view.render();
    await settle();
    assert.equal(view.hits()[0]?.title, "first name");
    name = "second name";
    await view.render({ threads: [] });
    assert.deepEqual(view.hits(), []); // stale snapshot hidden immediately
    await settle();
    assert.equal(view.hits()[0]?.title, "second name");
  } finally {
    await view.unmount();
  }
});
