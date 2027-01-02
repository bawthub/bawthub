import assert from "node:assert/strict";
import { test } from "node:test";
import type { MessageAuthor } from "../messageAuthor";
import type { Message } from "../messageTypes";
import { placeNarration } from "./placeNarration";

const by = (entityType: "user" | "bot", entityId: string) => ({ entityType, entityId, status: "canonical", displayName: entityId }) as MessageAuthor;
const asks = (id: string, author = by("user", "casey")): Message => ({ id, role: "user", content: id, author });
const says = (id: string): Message => ({ id, role: "assistant", content: `${id}.` });
const reply = (id: string, replyToMessageId?: string): Message => ({ id, role: "assistant", content: id, replyToMessageId });

function placed(messages: Message[], { inFlight = [] as string[], live = null as Message | null, folded = [] as Message[] } = {}) {
  const { messages: rows, lines, hosts } = placeNarration(messages, { loaded: [...messages, ...folded], inFlight: new Set(inFlight), viewer: "casey", live: live ? [live] : [] });
  return { rows: rows.map((m) => m.id), lines: Object.fromEntries([...lines].map(([id, all]) => [id, all.map((m) => m.id)])), hosts: Object.fromEntries(hosts) };
}

test("everything said between two messages goes in the reply, whenever it was said", () => {
  assert.deepEqual(placed([asks("u1"), says("lv-a"), reply("r1", "u1"), says("lv-b"), says("lv-c"), asks("u2"), says("lv-d"), reply("r2", "u2")]), {
    rows: ["u1", "r1", "u2", "r2"],
    lines: { r1: ["lv-a", "lv-b", "lv-c"], r2: ["lv-d"] },
    hosts: { "lv-a": "r1", "lv-b": "r1", "lv-c": "r1", "lv-d": "r2" },
  });
});

test("while the reply is being written it sits with the prompt's reply slot, the line being said last", () => {
  const live = { ...says("lv-b"), content: "" };
  assert.deepEqual(placed([asks("u1"), says("lv-a")], { inFlight: ["u1"], live }).lines, { u1: ["lv-a", "lv-b"] });
  // Between turns, and for a prompt that never gets a reply.
  assert.deepEqual(placed([asks("u1"), says("lv-a")]), { rows: ["u1"], lines: { u1: ["lv-a"] }, hosts: { "lv-a": "u1" } });
});

test("another bot's message in between doesn't take the words from the reply they tell", () => {
  const relay = asks("d1", by("bot", "bot-b"));
  assert.deepEqual(placed([asks("u1"), relay, reply("r1", "u1"), says("lv-a"), reply("r2", "d1")]).lines, { r1: ["lv-a"] });
  assert.deepEqual(placed([asks("u1"), says("lv-a"), relay], { inFlight: ["u1", "d1"] }).lines, { u1: ["lv-a"] });
});

test("a reply to a notice has its own bubble, and a late word about the earlier one stays with that", () => {
  const tells = (id: string, tellsMessageId: string): Message => ({ ...says(id), tellsMessageId });
  const notice = asks("n1", by("bot", "system"));
  const chat = [asks("u1"), reply("r1", "u1"), tells("lv-a", "u1"), notice, reply("r2", "n1"), tells("lv-b", "n1"), tells("lv-c", "u1"), says("lv-d")];
  assert.deepEqual(placed([...chat, asks("u2"), tells("lv-e", "u2"), reply("r3", "u2")]), {
    rows: ["u1", "r1", "n1", "r2", "u2", "r3"],
    lines: { r1: ["lv-a", "lv-c", "lv-d"], r2: ["lv-b"], r3: ["lv-e"] },
    hosts: { "lv-a": "r1", "lv-b": "r2", "lv-c": "r1", "lv-d": "r1", "lv-e": "r3" },
  });
  // The line being said, before its reply is on the page.
  const live = { ...tells("lv-b", "n1"), content: "" };
  assert.deepEqual(placed([asks("u1"), reply("r1", "u1"), says("lv-a"), notice], { live }).lines, { r1: ["lv-a"], n1: ["lv-b"] });
});

test("speaking mid-answer, once or twice, keeps the words in the reply both join", () => {
  const tells = (id: string, tellsMessageId: string): Message => ({ ...says(id), tellsMessageId });
  const joins = (id: string, interruptSourceMessageId: string): Message => ({ ...asks(id), interruptSourceMessageId });
  const folded = [joins("mid-1", "u1"), joins("mid-2", "u1"), joins("mid-3", "mid-2")];
  const chat = [asks("u1"), tells("lv-a", "u1"), tells("lv-b", "mid-1"), tells("lv-c", "mid-2")];
  // While the answer is being written, with the line being said, and between turns.
  const live = { ...tells("lv-d", "mid-3"), content: "" };
  assert.deepEqual(placed(chat, { inFlight: ["u1"], live, folded }), {
    rows: ["u1"], lines: { u1: ["lv-a", "lv-b", "lv-c", "lv-d"] }, hosts: { "lv-a": "u1", "lv-b": "u1", "lv-c": "u1", "lv-d": "u1" },
  });
  assert.deepEqual(placed(chat, { folded }).lines, { u1: ["lv-a", "lv-b", "lv-c"] });
  // Once it is there, also after later messages and a reload.
  assert.deepEqual(placed([...chat, reply("r1", "u1"), asks("u2"), reply("r2", "u2")], { folded }).lines, { r1: ["lv-a", "lv-b", "lv-c"] });
  // One that Stop ran again as its own turn has its own reply.
  assert.deepEqual(placed([asks("u1"), reply("r1", "u1"), joins("mid-1", "u1"), reply("r2", "mid-1"), tells("lv-b", "mid-1")]).lines, { r2: ["lv-b"] });
});

test("words about replies that aren't on the page don't share a row", () => {
  const tells = (id: string, tellsMessageId: string): Message => ({ ...says(id), tellsMessageId });
  assert.deepEqual(placed([tells("lv-a", "old-1"), tells("lv-b", "old-2"), tells("lv-c", "old-1")]).lines, { "lv-a": ["lv-a", "lv-c"], "lv-b": ["lv-b"] });
});

test("a page that starts after the prompt keeps the words that tell its reply under it", () => {
  const tells: Message = { ...says("lv-a"), tellsMessageId: "older" };
  assert.deepEqual(placed([tells, reply("r1", "older"), says("lv-b"), asks("u2"), says("lv-c"), reply("r2", "u2")]), {
    rows: ["r1", "u2", "r2"],
    lines: { r1: ["lv-a", "lv-b"], r2: ["lv-c"] },
    hosts: { "lv-a": "r1", "lv-b": "r1", "lv-c": "r2" },
  });
});

test("an answer to an aside stays out of the next reply's bubble when the page starts after the aside", () => {
  const tells: Message = { ...says("lv-b"), tellsMessageId: "u1" };
  const page = [says("lv-a"), reply("r1", "u1"), tells];
  assert.deepEqual(placed(page), { rows: ["lv-a", "r1"], lines: { "lv-a": ["lv-a"], r1: ["lv-b"] }, hosts: { "lv-b": "r1" } });
  // With the older messages loaded it sits under the aside.
  assert.deepEqual(placed([asks("u1"), says("lv-0"), asks("lv-u"), ...page]).rows, ["u1", "lv-u", "lv-a", "r1"]);
});

test("words that go with no reply share one row where they were said", () => {
  assert.deepEqual(placed([says("lv-0"), asks("lv-u"), says("lv-a"), says("lv-b"), asks("u2"), reply("r2")]), {
    rows: ["lv-0", "lv-u", "lv-a", "u2", "r2"],
    lines: { "lv-0": ["lv-0"], "lv-a": ["lv-a", "lv-b"] },
    hosts: { "lv-b": "lv-a" },
  });
});

test("a chat without Narrator is left as it is", () => {
  const messages = [asks("u1"), reply("r1", "u1")];
  assert.equal(placeNarration(messages, { loaded: messages, inFlight: new Set(), viewer: "casey", live: [] }).messages, messages);
});
