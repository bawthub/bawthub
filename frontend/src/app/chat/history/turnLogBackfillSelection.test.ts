import assert from "node:assert/strict";
import test from "node:test";
import { backfillFromTurnLogs } from "./turnLogBackfill";
import { useChatStore, type Message } from "../useChatStore";
import type { TurnLogRecord } from "./turnLogMessages";

const history: Message[] = [
  { id: "known-user", role: "user", content: "known prompt", timestamp: 100 },
  { id: "known-assistant", role: "assistant", content: "known answer", timestamp: 101 },
];
const base = {
  selectedUser: "operator", usedUserFilter: true, nextHasMore: false, nextOldestTimestamp: null,
};
const record = (id: string, prompt: string, trigger: string): TurnLogRecord => ({
  id, user_prompt: prompt, trigger_message_id: trigger, response_preview: "preview",
  status: "ok", ended_at: "2026-11-01T00:00:01Z", created_at: "2026-11-01T00:00:00Z",
});

async function withBackend(
  turns: TurnLogRecord[],
  run: (reads: string[]) => Promise<void>,
  response?: (id: string) => Promise<Response>,
) {
  const original = globalThis.fetch;
  const reads: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), "http://test");
    if (url.pathname === "/api/chat/turn-logs") return Response.json({ turns });
    const match = url.pathname.match(/^\/api\/chat\/turn-logs\/([^/]+)\/response$/);
    assert.ok(match, `unexpected full-debug or other request: ${url.pathname}`);
    assert.equal(url.searchParams.get("user_id"), "operator");
    assert.equal(init?.cache, "no-store");
    reads.push(match[1]);
    return response ? response(match[1]) : Response.json({
      response: `full ${match[1]}`, status: "ok", ended_at: "2026-11-01T00:00:01Z",
    });
  };
  try { await run(reads); } finally { globalThis.fetch = original; }
}

test("represented history makes zero response reads while still grafting all metadata", async () => {
  const files = { turn_id: "represented", total_files: 1, files: [{ path: "source.ts" }] };
  await withBackend([{
    ...record("represented", "different display", "known-user"),
    assistant_message_id: "known-assistant", changed_files: files,
  } as TurnLogRecord], async (reads) => {
    const result = await backfillFromTurnLogs({
      ...base, selectedBot: "preselect-represented", mappedMessages: history,
    });
    assert.deepEqual(reads, []);
    assert.deepEqual(result.mappedMessages.map(m => m.id), history.map(m => m.id));
    assert.deepEqual(result.mappedMessages[1].changedFiles, files);
  });
});

test("only missing canonical and legacy prompts hydrate through response-only reads", async () => {
  await withBackend([
    record("new-canonical", "new prompt", "new-user"),
    { ...record("new-legacy", "legacy prompt", ""), trigger_message_id: undefined },
    record("known", "known prompt", "known-user"),
  ], async (reads) => {
    const result = await backfillFromTurnLogs({
      ...base, selectedBot: "preselect-missing", mappedMessages: history,
    });
    assert.deepEqual(reads.sort(), ["new-canonical", "new-legacy"]);
    assert.ok(result.mappedMessages.some(m => m.id === "new-user"));
    assert.ok(result.mappedMessages.some(m => m.id === "new-legacy-user"));
    assert.ok(result.mappedMessages.some(m => m.content === "full new-canonical"));
  });
});

for (const empty of [false, true]) {
  test(`live arrival during hydration still owns its trigger (empty history: ${empty})`, async () => {
    const bot = `preselect-race-${empty}`;
    useChatStore.getState().clearMessages(bot);
    let release!: (value: Response) => void;
    let started!: () => void;
    const requested = new Promise<void>(resolve => { started = resolve; });
    const pending = new Promise<Response>(resolve => { release = resolve; });
    try {
      await withBackend([record(`race-${empty}`, "live prompt", "live-user")], async (reads) => {
        const load = backfillFromTurnLogs({
          ...base, selectedBot: bot, mappedMessages: empty ? [] : history,
        });
        await requested;
        useChatStore.getState().setMessages(bot, [
          { id: "live-user", role: "user", content: "live prompt", timestamp: 102 },
        ]);
        release(Response.json({ response: "partial", status: "streaming", ended_at: null }));
        const result = await load;
        assert.equal(reads.length, 1);
        assert.ok(!result.mappedMessages.some(m => m.id === "live-user"));
        assert.ok(!result.mappedMessages.some(m => m.id === `race-${empty}-assistant`));
      }, async () => { started(); return pending; });
    } finally { useChatStore.getState().clearMessages(bot); }
  });
}

test("selected threads never hydrate foreign responses", async () => {
  await withBackend([record("foreign-thread", "foreign", "foreign-user")], async (reads) => {
    const result = await backfillFromTurnLogs({
      ...base, selectedBot: "preselect-thread", mappedMessages: history,
      synthesizeMissingMessages: false,
    });
    assert.deepEqual(reads, []);
    assert.deepEqual(result.mappedMessages, history);
  });
});

test("empty history restores missing text and a transient projection failure keeps the preview", async () => {
  await withBackend([record("preview-fallback", "prompt", "fallback-user")], async (reads) => {
    const result = await backfillFromTurnLogs({
      ...base, selectedBot: "preselect-fallback", mappedMessages: [],
    });
    assert.deepEqual(reads, ["preview-fallback"]);
    assert.equal(result.mappedMessages[1].content, "preview");
  }, async () => new Response("unavailable", { status: 503 }));
});
