import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { anyBotRailUnread, useBotRailUnread } from "./botRailUnread";

// TASK-1593: the bot rail's unread dots live in a shared store so the
// notification center's "Mark all" can clear them too.

const store = () => useBotRailUnread.getState();
const previews = (keys: Record<string, string>) =>
  Object.fromEntries(Object.entries(keys).map(([bot, key]) => [bot, { key }]));

/** The rail's effect: observe, then add the newly unread ids. */
function observe(keys: Record<string, string>, viewed: string | null = null) {
  store().markUnread(store().observePreviews(previews(keys), viewed));
}

beforeEach(() => store().reset());

test("the first observation seeds seen keys without marking anything unread", () => {
  observe({ alpha: "a1", beta: "b1" });
  assert.deepEqual(store().unread, {});
});

test("a changed preview marks its bot unread unless it is the viewed bot", () => {
  observe({ alpha: "a1", beta: "b1" });
  observe({ alpha: "a2", beta: "b2" }, "beta");
  assert.deepEqual(store().unread, { alpha: true });
});

test("a bot first seen after seeding is not unread", () => {
  observe({ alpha: "a1" });
  observe({ alpha: "a1", gamma: "g1" });
  assert.deepEqual(store().unread, {});
});

test("markRead clears one bot and keeps it read on a refresh with the same preview", () => {
  observe({ alpha: "a1", beta: "b1" });
  observe({ alpha: "a2", beta: "b2" });
  store().markRead("alpha");
  assert.deepEqual(store().unread, { beta: true });
  observe({ alpha: "a2", beta: "b2" });
  assert.deepEqual(store().unread, { beta: true });
});

test("markAllRead clears every bot, survives a preview refresh, and a later reply is unread again", () => {
  observe({ alpha: "a1", beta: "b1", gamma: "g1" });
  observe({ alpha: "a2", beta: "b2", gamma: "g1" });
  assert.equal(anyBotRailUnread(store()), true);

  store().markAllRead(previews({ alpha: "a2", beta: "b2", gamma: "g1" }));
  assert.deepEqual(store().unread, {});
  assert.equal(anyBotRailUnread(store()), false);

  observe({ alpha: "a2", beta: "b2", gamma: "g1" });
  assert.deepEqual(store().unread, {});

  observe({ alpha: "a2", beta: "b3", gamma: "g1" });
  assert.deepEqual(store().unread, { beta: true });
});

test("Mark all before the rail's effect has seen a reply does not re-dot it afterwards", () => {
  observe({ alpha: "a1", beta: "b1" });
  // alpha's reply a2 is already in the chat store, but the rail's passive
  // effect has not diffed it yet when the user clicks Mark all.
  store().markAllRead(previews({ alpha: "a2", beta: "b1" }));
  observe({ alpha: "a2", beta: "b1" });
  assert.deepEqual(store().unread, {});
  // A reply that lands after the click still goes unread.
  observe({ alpha: "a2", beta: "b2" });
  assert.deepEqual(store().unread, { beta: true });
});

test("Mark all with current previews before the rail ever observed seeds them", () => {
  store().markAllRead(previews({ alpha: "a1" }));
  observe({ alpha: "a1" });
  observe({ alpha: "a2" });
  assert.deepEqual(store().unread, { alpha: true });
});

test("unchanged unread state keeps the same object so subscribers do not re-render", () => {
  observe({ alpha: "a1" });
  observe({ alpha: "a2" });
  const before = store().unread;
  store().markUnread(["alpha"]);
  store().markRead("beta");
  assert.equal(store().unread, before);
  store().markAllRead(previews({ alpha: "a2", beta: "b2", gamma: "g1" }));
  const cleared = store().unread;
  store().markAllRead(previews({ alpha: "a2", beta: "b2", gamma: "g1" }));
  assert.equal(store().unread, cleared);
});

// TASK-2001: only replies to turns a person started light the dot.
type Origin = "user" | "other" | "unknown";
function observeWith(entries: Record<string, [string, Origin]>, viewed: string | null = null) {
  const p = Object.fromEntries(Object.entries(entries).map(([bot, [key, origin]]) => [bot, { key, origin }]));
  store().markUnread(store().observePreviews(p, viewed));
}

test("a reply to a bot delivery or wake-up does not mark unread but advances the seen key", () => {
  observeWith({ alpha: ["a1", "user"] });
  observeWith({ alpha: ["a2", "other"] });
  assert.deepEqual(store().unread, {});
  assert.equal(store().seenKeys.alpha, "a2");
  observeWith({ alpha: ["a3", "user"] });
  assert.deepEqual(store().unread, { alpha: true });
});

test("an unresolved origin holds the seen key until it resolves", () => {
  observeWith({ alpha: ["a1", "user"], beta: ["b1", "user"] });
  observeWith({ alpha: ["a2", "unknown"], beta: ["b2", "unknown"] });
  assert.deepEqual(store().unread, {});
  assert.equal(store().seenKeys.alpha, "a1");
  observeWith({ alpha: ["a2", "user"], beta: ["b2", "other"] });
  assert.deepEqual(store().unread, { alpha: true });
  assert.equal(store().seenKeys.beta, "b2");
});

test("an unresolved reply on the viewed bot is simply seen", () => {
  observeWith({ alpha: ["a1", "user"] });
  observeWith({ alpha: ["a2", "unknown"] }, "alpha");
  assert.equal(store().seenKeys.alpha, "a2");
  observeWith({ alpha: ["a2", "user"] });
  assert.deepEqual(store().unread, {});
});

test("markRead and markAllRead acknowledge an unresolved reply for good", () => {
  observeWith({ alpha: ["a1", "user"], beta: ["b1", "user"] });
  observeWith({ alpha: ["a2", "unknown"], beta: ["b2", "unknown"] });
  store().markRead("alpha");
  observeWith({ alpha: ["a2", "user"], beta: ["b2", "unknown"] });
  assert.deepEqual(store().unread, {});
  store().markAllRead({ alpha: { key: "a2", origin: "user" }, beta: { key: "b2", origin: "unknown" } });
  observeWith({ alpha: ["a2", "user"], beta: ["b2", "user"] });
  assert.deepEqual(store().unread, {});
});

test("markRead and markAllRead also acknowledge a silently skipped reply", () => {
  observeWith({ alpha: ["a1", "user"], beta: ["b1", "user"] });
  observeWith({ alpha: ["a2", "other"], beta: ["b2", "other"] });
  store().markRead("alpha");
  store().markAllRead({ alpha: { key: "a2", origin: "other" }, beta: { key: "b2", origin: "other" } });
  observeWith({ alpha: ["a2", "user"], beta: ["b2", "user"] });
  assert.deepEqual(store().unread, {});
});

test("a reply already seen as bot-triggered goes unread once a person steered that turn", () => {
  observeWith({ alpha: ["a1", "user"], beta: ["b1", "user"] });
  observeWith({ alpha: ["a2", "other"], beta: ["b2", "other"] });
  observeWith({ alpha: ["a2", "user"], beta: ["b2", "user"] }, "beta");
  assert.deepEqual(store().unread, { alpha: true });
  observeWith({ alpha: ["a2", "user"], beta: ["b2", "user"] });
  assert.deepEqual(store().unread, { alpha: true }, "watching the steer counts as seeing it");
});
