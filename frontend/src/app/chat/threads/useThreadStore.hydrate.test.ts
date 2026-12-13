import assert from "node:assert/strict";
import { test } from "node:test";
import { useThreadStore } from "./useThreadStore";

// TASK-3174: opening a chat must not refetch an already loaded thread list.
test("hydrateThreads fetches once per scope unless forced", async () => {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ sessions: [] }), { status: 200 });
  }) as typeof fetch;
  try {
    const { hydrateThreads } = useThreadStore.getState();
    await hydrateThreads("sample-bot", "sample-user");
    await hydrateThreads("sample-bot", "sample-user");
    assert.equal(calls.length, 1);
    await hydrateThreads("sample-bot", "sample-user", { force: true });
    assert.equal(calls.length, 2);
    await hydrateThreads("other-bot", "sample-user");
    assert.equal(calls.length, 3);
  } finally {
    globalThis.fetch = original;
  }
});

// TASK-3174: session_updated stream events keep the cached list current.
test("applySessionUpdate replaces, retitles and removes held threads", () => {
  const row = (id: string, title: string | null) => ({
    id, bot_id: "event-bot", status: "archived", started_at: "2026-01-01T00:00:00Z",
    ended_at: null, archived_at: null, session_metadata: { title, title_source: "user" },
  });
  const { applySessionUpdate } = useThreadStore.getState();
  applySessionUpdate("event-bot", "sample-user", row("a", "Ignored"));
  assert.equal(useThreadStore.getState().threadsByBot["event-bot::sample-user"], undefined);

  useThreadStore.setState((s) => ({
    threadsByBot: { ...s.threadsByBot, "event-bot::sample-user": [] },
  }));
  applySessionUpdate("event-bot", "sample-user", row("a", "First"));
  applySessionUpdate("event-bot", "sample-user", row("b", "Second"));
  const list = () => useThreadStore.getState().threadsByBot["event-bot::sample-user"];
  assert.deepEqual(list().map((t) => t.title).sort(), ["First", "Second"]);

  applySessionUpdate("event-bot", "sample-user",
    { id: "a", session_metadata: { title: "Renamed", title_source: "user" } });
  assert.equal(list().find((t) => t.id === "a")?.title, "Renamed");

  applySessionUpdate("event-bot", "sample-user", { id: "b", status: "deleted" });
  assert.deepEqual(list().map((t) => t.id), ["a"]);
});
