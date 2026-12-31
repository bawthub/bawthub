import assert from "node:assert/strict";
import test, { beforeEach, mock } from "node:test";
import { deduplicateMessages } from "../history/messageMerge";
import type { Message } from "../messageTypes";
import { __resetCurrentDisplayedThreadForTests, setCurrentDisplayedThread } from "../threads/currentDisplayedThread";
import type { InterBotDeliveryEvent } from "../unifiedEventTypes";
import { handleInterBotDelivery, resetInterBotDeliveryTracking } from "../unifiedInterBotDeliveryHandler";
import { handleSteerMessage } from "../unifiedSteerMessageHandler";
import { useChatStore } from "../useChatStore";
import { hydrateOrdinaryQueuedDeliveries } from "./hydrateOrdinaryQueuedDeliveries";
import { absorbJoined, composeJoined, linkMessage } from "./joinedMessages";
import { useOrdinaryQueuedDeliveries } from "./ordinaryQueuedDeliveries";

Object.defineProperty(globalThis, "window", { configurable: true, value: new EventTarget() });
const BOT = "target", USER = "operator";
const WAIT = { kind: "turn_running", gate: null };
const file = (assetId: string) => ({ assetId, kind: "image", original: "", thumb: "", mimeType: "image/png" }) as never;
const user = (id: string, content: string, over: Partial<Message> = {}): Message => ({ id, role: "user", content, timestamp: 100, ...over });
const rows = () => useChatStore.getState().getBotState(BOT).messages;
const drawn = () => composeJoined(rows()).map((m) => m.content);

beforeEach(() => {
  useChatStore.setState(useChatStore.getInitialState());
  useOrdinaryQueuedDeliveries.setState({ messages: {}, hidden: new Set() });
  resetInterBotDeliveryTracking();
  __resetCurrentDisplayedThreadForTests();
  setCurrentDisplayedThread(BOT, null);
});

test("joined messages draw as the first, with every file, and an unchanged row keeps its identity", () => {
  const list = [user("a", "one", { attachments: [file("1")] }), user("x", "other"), user("b", "two", { joinedTo: "a", attachments: [file("2")] }), user("c", "", { joinedTo: "a" })];
  const [first, other, ...rest] = composeJoined(list);
  assert.equal(rest.length, 0);
  assert.deepEqual([first.id, first.content, first.attachments?.length, first.joinedIds], ["a", "one\n\ntwo", 2, ["b", "c"]]);
  assert.equal(other, list[1]);
  assert.equal(composeJoined([...list, user("y", "new")])[0], first);
  const plain = [user("a", "one")];
  assert.equal(composeJoined(plain), plain);
  assert.deepEqual(composeJoined(list.slice(1)).map((m) => [m.id, m.content]), [["x", "other"], ["b", "two"]], "the first isn't loaded");
});

const own = (over: Partial<InterBotDeliveryEvent> = {}): InterBotDeliveryEvent => ({
  _type: "inter_bot_delivery", delivery_id: "d-a", status: "QUEUED", sender_bot_id: USER, target_bot_id: BOT, bot_id: BOT, user_id: USER,
  attempt_count: 0, ts: 1, ordinary_chat: true, user_message_id: "a", wait_reason: WAIT, ...over });

test("another device's bubble grows from the live event, and an older copy never shrinks it", () => {
  useChatStore.getState().setMessages(BOT, [user("a", "one")]);
  handleInterBotDelivery(own({ revision: 1 }));
  handleInterBotDelivery(own({ revision: 2, joined: { message_ids: ["b"], text: "one\n\ntwo", attachments: [] } }));
  assert.deepEqual(drawn(), ["one\n\ntwo"]);
  handleInterBotDelivery(own({ revision: 1, joined: { message_ids: [], text: "one" } }));
  absorbJoined(BOT, "a", ["b"], { content: "one" });
  handleSteerMessage({ _type: "steer_message", bot_id: BOT, user_id: USER, turn_id: "t", message_id: "a", session_id: "s", content: "one", ts: 5 });
  assert.deepEqual(drawn(), ["one\n\ntwo"]);
});

test("a history copy is taken when it has more, and never undoes a join", () => {
  for (const pair of [[user("a", "one"), user("a", "one\n\ntwo", { attachments: [file("1")] })], [user("a", "one\n\ntwo", { attachments: [file("1")] }), user("a", "one")]]) {
    const [merged] = deduplicateMessages(pair);
    assert.deepEqual([merged.content, merged.attachments?.length], ["one\n\ntwo", 1]);
  }
  assert.equal(deduplicateMessages([user("b", "two"), user("b", "two", { joinedTo: "a" })])[0].joinedTo, "a");
  assert.equal(deduplicateMessages([user("b", "two"), user("b", "different")])[0].content, "two");
});

test("a reconnect catches up on what joined meanwhile", async () => {
  useChatStore.getState().setMessages(BOT, [user("a", "one")]);
  const list = (async () => Response.json({ deliveries: [{ delivery_id: "d-a", status: "QUEUED", target_bot_id: BOT, user_message_id: "a", user_text: "one\n\ntwo",
    author: { entity_type: "user", entity_id: USER }, metadata: { ordinary_chat: {}, joined_message_ids: ["b"] }, wait_reason: WAIT }] })) as typeof fetch;
  await hydrateOrdinaryQueuedDeliveries(BOT, USER, list);
  assert.deepEqual(drawn(), ["one\n\ntwo"]);
});

/** A waiting message from `sender`, as llm-bawt sends it. */
function fromBot(id: string, sender: string, status: InterBotDeliveryEvent["status"], over: { join_key?: string | null; mode?: string } = {}) {
  handleInterBotDelivery({ _type: "inter_bot_delivery", delivery_id: `d-${id}`, status, sender_bot_id: sender, target_bot_id: BOT, bot_id: BOT, user_id: USER,
    ordinary_chat: false, attempt_count: 0, ts: 200, delivery_mode: over.mode,
    ...(status === "QUEUED" || status === "STEERING" ? { wait_reason: WAIT, held_message: { message_id: id, user_id: USER, session_id: null,
      text: `Message from bot '${sender}': ${id}`, author: { entity_type: "bot", entity_id: sender, display_name: sender, status: "canonical" },
      join_key: over.join_key === undefined ? "TASK-1:" : over.join_key } } : {}) });
}

test("waiting messages from one bot are one bubble from the first frame; other senders and cards stay apart", () => {
  let most = 0;
  const stop = useChatStore.subscribe(() => { most = Math.max(most, drawn().length); });
  fromBot("m1", "rook", "QUEUED"); fromBot("m2", "rook", "QUEUED"); fromBot("m3", "rook", "QUEUED");
  stop();
  assert.equal(most, 1);
  assert.deepEqual(drawn(), ["Message from bot 'rook': m1\n\nm2\n\nm3"]);
  fromBot("m4", "snark", "QUEUED"); fromBot("m5", "snark", "QUEUED", { join_key: "TASK-2:" }); fromBot("m6", "snark", "QUEUED", { join_key: null }); fromBot("m7", "rook", "QUEUED");
  assert.deepEqual(composeJoined(rows()).map((m) => m.id), ["m1", "m4", "m5", "m6", "m7"], "order is kept, so a sender's later one doesn't jump the queue");
});

test("TASK-4978: a reload joins them in the order they were sent, though the server lists the newest first", async () => {
  const sent = (id: string, minute: number) => ({ delivery_id: `d-${id}`, status: "QUEUED", target_bot_id: BOT, user_message_id: id, wait_reason: WAIT,
    created_at: `2026-12-30T10:0${minute}:00.000Z`, held_message: { message_id: id, user_id: USER, session_id: null, text: `Message from bot 'rook': ${id}`,
      author: { entity_type: "bot", entity_id: "rook", display_name: "rook", status: "canonical" }, join_key: "TASK-1:" } });
  await hydrateOrdinaryQueuedDeliveries(BOT, USER, (async () => Response.json({ deliveries: [sent("m3", 3), sent("m2", 2), sent("m1", 1)] })) as typeof fetch);
  assert.deepEqual(drawn(), ["Message from bot 'rook': m1\n\nm2\n\nm3"]);
});

test("TASK-4967: a new message never goes into a hidden one", () => {
  fromBot("m1", "rook", "QUEUED");
  useOrdinaryQueuedDeliveries.getState().hide(["m1"]);
  fromBot("m2", "rook", "QUEUED"); fromBot("m3", "rook", "QUEUED");
  assert.deepEqual(composeJoined(rows()).map((m) => [m.id, m.joinedIds]), [["m1", undefined], ["m2", ["m3"]]]);
});

test("messages the bot picks up together never split, and one left waiting gets its own bubble after a moment", (t) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.timers.reset());
  let most = 0;
  fromBot("m1", "rook", "QUEUED"); fromBot("m2", "rook", "QUEUED"); fromBot("m3", "rook", "QUEUED");
  const stop = useChatStore.subscribe(() => { most = Math.max(most, drawn().length); });
  // The first goes with everything in it; the others say so one at a time.
  fromBot("m1", "rook", "CANCELLED");
  assert.deepEqual(drawn(), ["Message from bot 'rook': m2\n\nm3"], "the rest stay together");
  fromBot("m2", "rook", "DELIVERED", { mode: "batched" });
  assert.equal(most, 1);
  assert.deepEqual(composeJoined(rows()).map((m) => m.id), ["m3"]);
  mock.timers.tick(1500);
  stop();
  assert.equal(rows()[0].joinedTo, undefined);
  fromBot("m4", "rook", "QUEUED");
  assert.deepEqual(composeJoined(rows()).map((m) => m.joinedIds), [["m4"]]);
});

test("messages going into the running reply are one there too, and one left in the queue comes back out", (t) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.timers.reset());
  const steer = (id: string) => {
    fromBot(id, "rook", "STEERING");
    handleSteerMessage({ _type: "steer_message", bot_id: BOT, user_id: USER, turn_id: "t", message_id: id, session_id: "s", content: id,
      author: { entity_type: "bot", entity_id: "rook", display_name: "rook", status: "canonical" }, ts: 300 });
  };
  steer("s1"); steer("s2");
  assert.deepEqual(drawn(), ["s1\n\ns2"]);
  fromBot("s1", "rook", "DELIVERED", { mode: "steer" }); fromBot("s2", "rook", "DELIVERED", { mode: "steer" });
  mock.timers.tick(2000);
  assert.deepEqual(drawn(), ["s1\n\ns2"], "the bot got both: nothing changes on screen");
  fromBot("m1", "rook", "QUEUED"); fromBot("m2", "rook", "QUEUED");
  steer("m1");
  mock.timers.tick(1500);
  assert.equal(rows().find((m) => m.id === "m2")?.joinedTo, undefined);
  assert.equal(drawn().filter((text) => text.includes("m2")).length, 1);
});

test("a message the bot already has doesn't repeat the ones still drawn in it", () => {
  const list = [user("a", "both, as one turn"), user("b", "second", { joinedTo: "a", unsent: true })];
  assert.deepEqual(composeJoined(list).map((m) => m.content), ["both, as one turn"]);
});

test("a message drawn by itself again is a row like before", () => {
  useChatStore.getState().setMessages(BOT, [user("a", "one"), user("b", "two", { joinedTo: "a" })]);
  linkMessage(BOT, "b", undefined);
  assert.deepEqual(drawn(), ["one", "two"]);
});
