import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { syncCanonicalTimeline } from "./useVoiceCallEngine";
import { useChatStore } from "./chat/useChatStore";

const source = readFileSync(new URL("./useVoiceCallEngine.ts", import.meta.url), "utf8");

/* TASK-2428: ending a call must leave the thread on screen. Hangup unmounts
   the call host, so the repaint can't live on the engine's effect-owned timer. */
test("hangup repaints directly, never by clearing or by the cancelable timer", () => {
  const start = source.indexOf("callRequestedRef.current = false;\n      setShouldConnect(false);");
  assert.ok(start > 0, "hangup branch found");
  const hangup = source.slice(start, source.indexOf("return false;", start));
  assert.match(hangup, /void syncCanonicalTimeline\(activeCallBot, bawthubConfig\.userId\)/);
  assert.doesNotMatch(hangup, /clearMessages|scheduleCanonicalTimelineSync/);
});

test("the repaint completes with no component mounted and keeps the thread", async () => {
  const bot = "sample-bot";
  const payload = { messages: [
    { id: "m1", role: "user", content: "hello", timestamp: 1 },
    { id: "m2", role: "assistant", content: "hi there", timestamp: 2 },
  ] };
  const fake = (async () => new Response(JSON.stringify(payload), { status: 200 })) as typeof fetch;
  assert.equal(await syncCanonicalTimeline(bot, "sample-user", fake), true);
  const messages = useChatStore.getState().bots[bot]?.messages ?? [];
  assert.ok(messages.length >= 2, `store keeps the thread (got ${messages.length})`);
});

/* TASK-2428 C: a spoken turn settling must not strip the turn footer's data,
   or the stats row unmounts and the chat layout jumps. */
test("the repaint keeps each turn's model, usage and reasoning", async () => {
  const bot = "sample-bot-stats";
  const usage = { input_tokens: 1200, cache_read_tokens: 0, cache_creation_tokens: 0, output_tokens: 80, context_window: 200000 };
  const payload = { messages: [
    { id: "s1", role: "user", content: "hello", timestamp: 1 },
    { id: "s2", role: "assistant", content: "hi", timestamp: 2, model: "sample-model", token_usage: usage, reasoning: "thinking" },
  ] };
  const fake = (async () => new Response(JSON.stringify(payload), { status: 200 })) as typeof fetch;
  assert.equal(await syncCanonicalTimeline(bot, null, fake), true);
  const reply = useChatStore.getState().bots[bot]?.messages.find((m) => m.id === "s2");
  assert.equal(reply?.model, "sample-model");
  assert.deepEqual(reply?.tokenUsage, usage);
  assert.equal(reply?.reasoning, "thinking");
});

test("a failed repaint leaves what's on screen alone", async () => {
  const bot = "sample-bot-2";
  useChatStore.getState().setMessages(bot, [{ id: "k1", role: "user", content: "kept" } as never]);
  const failing = (async () => new Response("", { status: 503 })) as typeof fetch;
  assert.equal(await syncCanonicalTimeline(bot, null, failing), false);
  assert.equal(useChatStore.getState().bots[bot]?.messages.length, 1);
});
