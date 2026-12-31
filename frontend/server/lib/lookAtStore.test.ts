import assert from "node:assert/strict";
import { before, beforeEach, mock, test } from "node:test";

/** TASK-4144: approving a Playground item drops every Look at line that opens it. */
let stored = "";
let cards: { shortId: string; title: string; checkLinks: unknown; updatedAt: Date; agentBotId: string | null }[] = [];
/** Cards whose spec or check links name a Playground item, and the card an item was sent with. */
let naming: { shortId: string; status: string; specArtifacts: unknown; checkLinks: unknown }[] = [];
let sentWith: string | null = null;
const published: { at: number; items: { text: string }[] }[] = [];
const userPreference = {
  findUnique: async () => ({ value: stored }),
  findMany: async () => [{ entityId: "test-user", value: stored }],
  upsert: async ({ update }: { update: { value: string } }) => { stored = update.value; },
};
mock.module("./prisma", { namedExports: { prisma: {
  userPreference,
  agentTask: { findMany: async () => cards },
  $queryRaw: async () => naming,
  $transaction: async (run: (tx: unknown) => Promise<unknown>) => run({ userPreference, $executeRaw: async () => 0 }),
} } });
mock.module("./taskWrites/publish", { namedExports: { publishLookAtChanged: async (body: never) => { published.push(body); } } });
/** What llm-bawt says when asked for the item on this user's behalf. */
let playground: (path: string) => number | Promise<number> = () => 200;
mock.module("./llmFetch", { namedExports: { llmFetch: async (_c: unknown, path: string) => ({ status: await playground(path), json: async () => ({ task_id: sentWith }) }) } });
let store: typeof import("./lookAtStore");
before(async () => { store = await import("./lookAtStore"); });

const ID = "pg_01JABCDEFGHJKMNPQRSTVWXYZ0";
const LINK = `/media/playground?open=${ID}`;
const line = (id: string, text: string, link: string | null) => ({ id, text, link, setBy: "examplebot", setAt: "2026-01-01T00:00:00Z", dismissedAt: null });
const review = { shortId: "TASK-1", title: "Card", checkLinks: [{ label: "Mockup", path: LINK }], updatedAt: new Date(0), agentBotId: null };
const texts = async () => (await store.readActiveLookAt("test-user")).items.map((item) => item.text);

beforeEach(() => {
  published.length = 0;
  cards = [review];
  stored = JSON.stringify({ items: [line("1", "Approve this", LINK), line("2", "Something else", "/tasks")], reviewDismissed: [] });
});

test("the coordinator's line and the review line behind it both go", async () => {
  assert.deepEqual(await texts(), ["Approve this", "Something else"]);
  await store.dismissLookAtArtifact("test-user", ID);
  assert.deepEqual(await texts(), ["Something else"]);
  assert.deepEqual(published.map((body) => body.items.map((item) => item.text)), [["Something else"]]);
});

test("TASK-4469: a coordinator's line names its card: the one it links to, the item's own, or one naming the item", async () => {
  cards = [];
  const tasks = async () => (await store.readActiveLookAt("test-user")).items.map((item) => item.task);
  stored = JSON.stringify({ items: [line("1", "Card", "/tasks/tasks/TASK-12"), line("2", "Mockup", LINK), line("3", "Plain", null)] });
  assert.deepEqual(await tasks(), ["TASK-12", null, null]);
  naming = [{ shortId: "TASK-8", status: "REVIEW", specArtifacts: [{ id: ID, revision: 1 }], checkLinks: [] }];
  assert.deepEqual(await tasks(), ["TASK-12", "TASK-8", null]);
  sentWith = "TASK-9";
  assert.deepEqual(await tasks(), ["TASK-12", "TASK-9", null]);
  naming = [];
  sentWith = null;
});

test("TASK-4469: an item keeps its id until what it says changes, and stores no derived card", async () => {
  cards = [];
  const set = async (ask?: string) => (await store.replaceLookAt("test-user", [{ text: "Menu", ask, link: "/tasks/tasks/TASK-12" }], "examplebot")).items[0];
  const first = await set("Which one?");
  assert.deepEqual([first.ask, first.task], ["Which one?", "TASK-12"]);
  assert.equal((await set("Which one?")).id, first.id);
  assert.notEqual((await set("Neither?")).id, first.id);
  assert.doesNotMatch(stored, /"task"/);
});

test("an item nobody listed changes nothing", async () => {
  await store.dismissLookAtArtifact("test-user", "pg_01JABCDEFGHJKMNPQRSTVWXYZ9");
  assert.equal(published.length, 0);
});

test("a card that leaves review and asks again shows again", async () => {
  await store.dismissLookAtArtifact("test-user", ID);
  cards = [];
  await store.refreshReviewLookAt();
  cards = [review];
  await store.refreshReviewLookAt();
  assert.deepEqual(await texts(), ["Something else", "Mockup"]);
});

test("a new version of an approved item asks again while the card is in review", async () => {
  await store.dismissLookAtArtifact("test-user", ID);
  await store.restoreRevisedLookAt("test-user", "pg_01JABCDEFGHJKMNPQRSTVWXYZ9");
  assert.deepEqual(await texts(), ["Something else"], "another item's version changes nothing");
  await store.restoreRevisedLookAt("test-user", ID);
  assert.deepEqual(await texts(), ["Approve this", "Something else"]);
  assert.deepEqual(published.at(-1)?.items.map((item) => item.text), ["Approve this", "Something else"]);
  await store.dismissLookAtArtifact("test-user", ID);
  assert.deepEqual(await texts(), ["Something else"], "and approving that version clears it again");
});

test("a line listed again since the approval is not doubled by a new version", async () => {
  await store.dismissLookAtArtifact("test-user", ID);
  await store.replaceLookAt("test-user", [{ text: "Look once more", link: LINK }], "examplebot");
  await store.restoreRevisedLookAt("test-user", ID);
  assert.deepEqual(await texts(), ["Look once more"]);
});

test("a line the user ticked off stays off when the item gets a new version", async () => {
  await store.setLookAtDismissed("test-user", "1", true);
  const [reviewLine] = (await store.readActiveLookAt("test-user")).items.filter((item) => item.text === "Mockup");
  await store.setLookAtDismissed("test-user", reviewLine.id, true);
  await store.restoreRevisedLookAt("test-user", ID);
  assert.deepEqual(await texts(), ["Something else"]);
});

test("a review line shows only to someone who has the item it opens", async () => {
  const asked: string[] = [];
  playground = (path) => { asked.push(path); return path.endsWith("user=other-user") ? 404 : 200; };
  stored = "";
  assert.deepEqual((await store.readActiveLookAt("other-user")).items.map((item) => item.text), []);
  assert.deepEqual((await store.reviewItemsFor("other-user")).length, 0);
  assert.deepEqual((await store.readActiveLookAt("item-owner")).items.map((item) => item.text), ["Mockup"]);
  assert.equal(asked.length, 2, "each answer is asked for once");
});

test("a review line stays when llm-bawt can't be asked, and is asked about again", async () => {
  stored = "";
  playground = () => { throw new Error("away"); };
  assert.equal((await store.readActiveLookAt("late-user")).items.length, 1);
  playground = () => 503;
  assert.equal((await store.readActiveLookAt("late-user")).items.length, 1);
  playground = () => 404;
  assert.equal((await store.readActiveLookAt("late-user")).items.length, 0);
});

test("a refresh held up by a slow lookup can't bring back a line approved meanwhile", async (t) => {
  let clock = 1000;
  t.mock.method(Date, "now", () => ++clock);
  const slow = "pg_01JABCDEFGHJKMNPQRSTVWXYZ7";
  cards = [{ ...review, shortId: "TASK-7", checkLinks: [{ label: "Slow mockup", path: `/media/playground?open=${slow}` }] }];
  stored = "";
  let asked = () => {};
  const waiting = new Promise<void>((resolve) => { asked = resolve; });
  let answer = (_status: number) => {};
  playground = () => new Promise<number>((resolve) => { answer = resolve; asked(); });
  const refresh = store.refreshReviewLookAt();
  await waiting;
  playground = () => 200;
  await store.dismissLookAtArtifact("test-user", slow);
  answer(200);
  await refresh;
  assert.equal(published.length, 2);
  // Windows keep the list with the newest `at`.
  const kept = published.reduce((best, body) => (best.at > body.at ? best : body));
  assert.deepEqual(kept.items, []);
  assert.deepEqual(published[1].items.map((item) => item.text), ["Slow mockup"], "the late list is the old one");
});
