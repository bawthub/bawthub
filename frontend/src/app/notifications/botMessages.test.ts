import assert from "node:assert/strict";
import { afterEach, before, beforeEach, test } from "node:test";

const saved = new Map<string, string>();
Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: {
  getItem: (k: string) => saved.get(k) ?? null,
  setItem: (k: string, v: string) => { saved.set(k, v); },
  removeItem: (k: string) => { saved.delete(k); },
} } });

let BOT_MESSAGES_KEY: string;
let avatarShown: typeof import("./botMessages").avatarShown;
let botMessagesOn: typeof import("./botMessages").botMessagesOn;
let setBotMessages: typeof import("./botMessages").setBotMessages;
let store: typeof import("./useNotificationStore").useNotificationStore;
before(async () => {
  ({ BOT_MESSAGES_KEY, avatarShown, botMessagesOn, setBotMessages } = await import("./botMessages"));
  store = (await import("./useNotificationStore")).useNotificationStore;
});

const relay = (id: string, failed = false) => store.getState().notify(`message ${id}`, {
  dedupeKey: id, replace: true, durationMs: 60_000, tone: failed ? "error" : "info",
  relay: { from: "one", to: "two", phase: failed ? "failed" : "working" },
});
const live = () => store.getState().notifications.map((n) => n.message);
const logged = (id: string) => store.getState().history.filter((e) => e.dedupeKey === id).length;
let close: (() => void)[] = [];
const showAvatar = () => { const end = avatarShown(); close.push(end); return end; };

beforeEach(() => {
  setBotMessages(true);
  store.setState({ notifications: [], history: [], relayQuietUntil: 0 });
});
afterEach(() => { for (const end of close) end(); close = []; });

test("on by default: bot pills show", () => {
  relay("a");
  assert.deepEqual(live(), ["message a"]);
});

test("off clears every bot pill at once, keeps new ones off, and Events still has them", () => {
  relay("a"); relay("b");
  store.getState().notify("Disk is nearly full", { tone: "warning" });
  setBotMessages(false);
  assert.deepEqual(live(), ["Disk is nearly full"]);
  relay("c");
  relay("d", true);
  assert.deepEqual(live(), ["Disk is nearly full"], "a failed delivery is a bot message too");
  assert.equal(logged("c") + logged("d"), 2);
});

test("other notices still show while off", () => {
  setBotMessages(false);
  store.getState().notify("Broken", { tone: "error" });
  store.getState().notify("Careful", { tone: "warning" });
  store.getState().notify("Saved");
  assert.deepEqual(live(), ["Broken", "Careful", "Saved"]);
});

test("back on: missed pills don't pop up, and new ones show right away", () => {
  setBotMessages(false);
  relay("missed");
  setBotMessages(true);
  assert.deepEqual(live(), []);
  relay("new");
  assert.deepEqual(live(), ["message new"]);
});

test("an avatar on screen turns it off and leaving restores the saved choice", () => {
  relay("a");
  const end = showAvatar();
  assert.equal(botMessagesOn(), false);
  assert.deepEqual(live(), []);
  assert.equal(saved.has(BOT_MESSAGES_KEY), false, "nothing is saved, so a reload can't leave it off");
  end();
  assert.equal(botMessagesOn(), true);

  setBotMessages(false);
  showAvatar()();
  assert.equal(botMessagesOn(), false, "off before stays off after");
});

test("turning it on by hand lasts until the avatar closes, and isn't saved", () => {
  setBotMessages(false);
  const end = showAvatar();
  setBotMessages(true);
  relay("a");
  assert.deepEqual(live(), ["message a"]);
  end();
  assert.equal(botMessagesOn(), false);
  assert.deepEqual(live(), []);
  setBotMessages(true);
  showAvatar();
  assert.equal(botMessagesOn(), false, "the next avatar starts off again");
});

test("with two avatars it stays off until the last one leaves", () => {
  const first = showAvatar(), second = showAvatar();
  first(); first();
  assert.equal(botMessagesOn(), false);
  second();
  assert.equal(botMessagesOn(), true);
});
