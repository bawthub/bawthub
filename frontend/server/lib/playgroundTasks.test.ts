import assert from "node:assert/strict";
import { test } from "node:test";
import { applyCards, approvalFor, approverOf, settledBy, type CardRow } from "./playgroundTasks";

const ID = "pg_01JABCDEFGHJKMNPQRSTVWXYZ0";
const card = (over: Partial<CardRow>): CardRow => ({ shortId: "TASK-1", status: "IN_PROGRESS", specArtifacts: [], checkLinks: [], ...over });
const link = [{ label: "Mockup", path: `/media/playground?open=${ID}`, steps: ["Look"] }];
const filled = (artifact: object, ...cards: CardRow[]) => {
  const result = { id: ID, revision: 3, approved_revisions: [] as number[], task_id: null as string | null, card_state: undefined as unknown, ...artifact };
  applyCards(result, cards);
  return result;
};

test("a design spec on a card approves exactly the revision it names", () => {
  const spec = (revision?: number) => card({ status: "WAITING", specArtifacts: [{ id: ID, revision }], checkLinks: link });
  assert.deepEqual(filled({}, spec(3)).approved_revisions, [3]);
  assert.deepEqual(filled({ revision: 4, approved_revisions: [2] }, spec(3)).approved_revisions, [2, 3], "a newer draft isn't approved");
  assert.deepEqual(filled({}, spec()).approved_revisions, []);
  assert.deepEqual(filled({}, card({ specArtifacts: [{ id: `${ID}9`, revision: 3 }] })).approved_revisions, []);
});

test("a draft spec whose card still asks about it is not approved", () => {
  const item = filled({}, card({ status: "NEEDS_USER", specArtifacts: [{ id: ID, revision: 3 }], checkLinks: link }));
  assert.deepEqual([item.card_state, item.approved_revisions], ["needs_you", []]);
});

test("a card write settles a spec it attaches, and one it stops asking about", () => {
  const spec = (revision?: number) => [{ id: ID, revision }];
  assert.deepEqual(settledBy(null, card({ specArtifacts: spec(3) })), [ID], "created with the spec");
  assert.deepEqual(settledBy(card({}), card({ specArtifacts: spec(3) })), [ID]);
  assert.deepEqual(settledBy(card({ specArtifacts: spec(2) }), card({ specArtifacts: spec(3) })), [ID]);
  assert.deepEqual(settledBy(card({ specArtifacts: spec(3) }), card({ status: "COMPLETED", specArtifacts: spec(3) })), [],
    "an unrelated change leaves an item moved back to the Inbox alone");
  assert.deepEqual(settledBy(card({}), card({ specArtifacts: spec() })), [], "no revision named, nothing approved");
  const asking = card({ status: "NEEDS_USER", specArtifacts: spec(3), checkLinks: link });
  assert.deepEqual(settledBy(asking, { ...asking, status: "IN_PROGRESS" }), [ID]);
  assert.deepEqual(settledBy(asking, { ...asking, checkLinks: [] }), [ID]);
  assert.deepEqual(settledBy(asking, asking), []);
});

test("needs you only when a card in review links to this item", () => {
  assert.equal(filled({ task_id: "TASK-1" }, card({ status: "NEEDS_USER" })).card_state, null);
  assert.equal(filled({ task_id: "TASK-1" }, card({ checkLinks: link })).card_state, null);
  assert.equal(filled({ task_id: "TASK-1" }, card({ status: "REVIEW", checkLinks: link })).card_state, null, "a coordinator checks REVIEW, not the user");
  assert.equal(filled({ task_id: "TASK-1" }, card({ status: "COMPLETED" })).card_state, "done");
  assert.equal(filled({ task_id: "TASK-1" }, card({}), card({ shortId: "TASK-2", status: "COMPLETED", checkLinks: link })).card_state, null, "another card finishing isn't this one");
});

test("an item sent without a task takes the newest card naming it; one with a task keeps it", () => {
  const naming = card({ shortId: "TASK-2", checkLinks: link });
  assert.equal(filled({}, card({}), naming).task_id, "TASK-2");
  assert.equal(filled({ task_id: "TASK-1" }, naming, card({})).task_id, "TASK-1");
  const none = filled({});
  assert.deepEqual([none.task_id, none.card_state], [null, null]);
});

test("a spec counts as the approval of whoever attached it, unless it says the user said yes", () => {
  const bot = approverOf({ actorType: "bot", actorId: "scout" });
  assert.equal(bot, "scout");
  assert.equal(approverOf({ actorType: "user", actorId: "u1" }), "user");
  assert.equal(approverOf({ actorType: "user", actorId: null }), undefined, "an unidentified caller isn't the user");
  assert.equal(approverOf({ actorType: "system", actorId: "service" }), undefined);

  const cards = [card({ specArtifacts: [{ id: ID, revision: 3, approved_by: "user" }] })];
  assert.deepEqual(approvalFor(ID, 3, cards, bot), { revision: 3, approved_by: "user", correct: true });
  assert.deepEqual(approvalFor(ID, 2, cards, bot), { revision: 2, approved_by: "scout" }, "only the revision they said yes to");
  assert.deepEqual(approvalFor(ID, 2, cards, undefined), { revision: 2 });
});
