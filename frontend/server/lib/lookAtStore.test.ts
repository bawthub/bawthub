import assert from "node:assert/strict";
import { before, beforeEach, mock, test } from "node:test";

/** TASK-4144: approving a Playground item drops every Look at line that opens it. */
let stored = "";
let cards: { shortId: string; title: string; checkLinks: unknown; updatedAt: Date; agentBotId: string | null }[] = [];
const published: { items: { text: string }[] }[] = [];
const userPreference = {
  findUnique: async () => ({ value: stored }),
  findMany: async () => [{ entityId: "test-user", value: stored }],
  upsert: async ({ update }: { update: { value: string } }) => { stored = update.value; },
};
mock.module("./prisma", { namedExports: { prisma: {
  userPreference,
  agentTask: { findMany: async () => cards },
  $transaction: async (run: (tx: unknown) => Promise<unknown>) => run({ userPreference, $executeRaw: async () => 0 }),
} } });
mock.module("./taskWrites/publish", { namedExports: { publishLookAtChanged: async (body: never) => { published.push(body); } } });
let store: typeof import("./lookAtStore");
before(async () => { store = await import("./lookAtStore"); });

const ID = "pg_01JABCDEFGHJKMNPQRSTVWXYZ0";
const LINK = `/bots/playground?open=${ID}`;
const line = (id: string, text: string, link: string | null) => ({ id, text, link, setBy: "examplebot", setAt: "2026-01-01T00:00:00Z", dismissedAt: null });
const review = { shortId: "TASK-1", title: "Card", checkLinks: [{ label: "Mockup", path: LINK }], updatedAt: new Date(0), agentBotId: null };
const texts = async () => (await store.readActiveLookAt("test-user")).map((item) => item.text);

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
  const [reviewLine] = (await store.readActiveLookAt("test-user")).filter((item) => item.text === "Mockup");
  await store.setLookAtDismissed("test-user", reviewLine.id, true);
  await store.restoreRevisedLookAt("test-user", ID);
  assert.deepEqual(await texts(), ["Something else"]);
});
