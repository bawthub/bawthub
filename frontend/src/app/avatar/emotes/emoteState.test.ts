import assert from "node:assert/strict";
import { test } from "node:test";
import { EMOTE_MIN_HOLD_MS, EMOTE_SHOW_DELAY_MS, desiredEmote, newEmotePacer, paceEmote, silenceEmote } from "./emoteState";

type S = Parameters<typeof desiredEmote>[0];
const stream = (o: Partial<NonNullable<S>>): S => ({ status: "streaming", content: "", pendingActivity: {}, ...o });
const call = (status: "pending" | "completed") => ({ status }) as never;

test("thinks before any reply text", () => assert.equal(desiredEmote(stream({})), "thinking"));
test("works while a tool is pending, even after text", () =>
  assert.equal(desiredEmote(stream({ content: "ok", pendingActivity: { m: [call("completed"), call("pending")] } })), "working"));
test("shows nothing while the reply is written", () =>
  assert.equal(desiredEmote(stream({ content: "Hello", pendingActivity: { m: [call("completed")] } })), null));
test("shows nothing when idle or done", () => {
  assert.equal(desiredEmote(null), null);
  assert.equal(desiredEmote(stream({ status: "idle" })), null);
});

test("skips turns shorter than the show delay", () => {
  const p = newEmotePacer();
  assert.equal(paceEmote(p, "thinking", 0), null);
  assert.equal(paceEmote(p, "thinking", EMOTE_SHOW_DELAY_MS - 1), null);
  assert.equal(paceEmote(p, null, EMOTE_SHOW_DELAY_MS + 5), null);
  assert.equal(paceEmote(p, "thinking", EMOTE_SHOW_DELAY_MS + 10), null);
});
test("holds a shown mark, then switches or hides", () => {
  const p = newEmotePacer();
  paceEmote(p, "thinking", 0);
  assert.equal(paceEmote(p, "thinking", EMOTE_SHOW_DELAY_MS), "thinking");
  const t = EMOTE_SHOW_DELAY_MS;
  assert.equal(paceEmote(p, "working", t + 100), "thinking");
  assert.equal(paceEmote(p, null, t + 500), "thinking");
  assert.equal(paceEmote(p, "working", t + EMOTE_MIN_HOLD_MS), "working");
  assert.equal(paceEmote(p, null, t + EMOTE_MIN_HOLD_MS + 100), "working");
  assert.equal(paceEmote(p, null, t + 2 * EMOTE_MIN_HOLD_MS), null);
});

test("speech clears a shown mark at once, then a mark waits out the delay again", () => {
  const p = newEmotePacer();
  paceEmote(p, "working", 0);
  assert.equal(paceEmote(p, "working", EMOTE_SHOW_DELAY_MS), "working");
  assert.equal(silenceEmote(p), null);
  assert.equal(paceEmote(p, "working", EMOTE_SHOW_DELAY_MS + 10), null);
  assert.equal(paceEmote(p, "working", 2 * EMOTE_SHOW_DELAY_MS + 20), "working");
});
