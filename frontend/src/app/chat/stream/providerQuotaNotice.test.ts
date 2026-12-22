import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { useAppStore } from "../../useAppStore";
import { useNotificationStore } from "../../notifications/useNotificationStore";
import { isProviderQuotaText, providerQuotaDedupeKey, recordProviderQuotaNotice } from "./providerQuotaNotice";

const store = () => useNotificationStore.getState();
const originalFetch = globalThis.fetch;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
let posts: Record<string, unknown>[];

beforeEach(() => {
  store().clear();
  useAppStore.setState({ selectedUser: "user-a", selectedBot: "other-bot" });
  posts = [];
  Object.defineProperty(globalThis, "window", { configurable: true, value: new EventTarget() });
  globalThis.fetch = async (_url, init) => {
    posts.push(JSON.parse(String(init?.body)));
    return new Response('{"ok":true}');
  };
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
  useAppStore.setState({ selectedUser: "", selectedBot: "" });
  store().clear();
});

test("recognises provider credit and limit failures only", () => {
  for (const text of [
    "Your credit balance is too low to access the Anthropic API.",
    "extra usage disabled: out_of_credits",
    "Error code: 429 insufficient_quota",
    "You've hit your weekly limit · resets 2pm",
    "Usage limit reached",
  ]) assert.equal(isProviderQuotaText(text), true, text);
  for (const text of ["stream_interrupted: connection reset", "Overloaded", "rate limited, retrying", "", null]) {
    assert.equal(isProviderQuotaText(text), false, String(text));
  }
});

test("records one Events entry naming bot and model, persisted to the bell, with no second toast", async () => {
  const lookup = async () => "claude-sonnet-5-5@anthropic-api";
  assert.equal(await recordProviderQuotaNotice("gavel", "❌ Your credit balance is too low", lookup), true);
  await settle();
  assert.equal(store().notifications.length, 0);
  assert.equal(store().history.length, 1);
  const event = store().history[0];
  assert.equal(event.dedupeKey, providerQuotaDedupeKey("gavel"));
  assert.equal(event.tone, "warning");
  assert.match(event.title ?? "", /gavel/);
  assert.match(event.message, /claude-sonnet-5-5@anthropic-api/);
  assert.doesNotMatch(event.message, /❌/);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].botId, "gavel");
  assert.equal(posts[0].severity, "WARNING");
});

test("coalesces repeats for one bot onto one notification and one bell entry", async () => {
  const lookup = async () => null;
  await recordProviderQuotaNotice("gavel", "Usage limit reached", lookup);
  await recordProviderQuotaNotice("gavel", "Usage limit reached", lookup);
  await settle();
  assert.equal(new Set(store().history.map((e) => e.id)).size, 1);
  assert.equal(store().history.at(-1)?.count, 2);
  assert.equal(new Set(posts.map((p) => p.turnId)).size, 1);
});

test("ignores non-quota errors", async () => {
  assert.equal(await recordProviderQuotaNotice("gavel", "socket hang up", async () => null), false);
  assert.equal(store().history.length, 0);
});

test("repeats keep one Events row, updated in place with the latest time and count", async () => {
  const lookup = async () => null;
  await recordProviderQuotaNotice("gavel", "Usage limit reached", lookup);
  const first = store().history[0].createdAt;
  await new Promise((r) => setTimeout(r, 5));
  await recordProviderQuotaNotice("gavel", "Usage limit reached", lookup);
  await settle();
  assert.equal(store().history.length, 1);
  assert.equal(store().history[0].count, 2);
  assert.ok(store().history[0].createdAt > first);
  assert.equal(posts.at(-1)?.turnId, `toast-${providerQuotaDedupeKey("gavel")}`, "one bell row per bot across reloads");
  assert.equal((posts.at(-1)?.metadata as Record<string, unknown>).dedupeKey, providerQuotaDedupeKey("gavel"));
});
