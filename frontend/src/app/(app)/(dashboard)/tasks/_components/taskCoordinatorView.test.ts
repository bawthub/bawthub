import test from "node:test";
import assert from "node:assert/strict";
import { coordinatorChoices, coordinatorStatus, showsCoordinator } from "./taskCoordinatorView";

const bots = [
  { slug: "lead", capabilities: ["coordinate"] },
  { slug: "backup", capabilities: ["coordinate", "review"] },
  { slug: "coder", capabilities: ["implement"] },
  { slug: "chat", capabilities: null },
];

test("the picker offers bots that can coordinate, never the card's worker", () => {
  assert.deepEqual(coordinatorChoices(bots, { agentBotId: "coder" }), ["lead", "backup"]);
  assert.deepEqual(coordinatorChoices(bots, { agentBotId: "lead" }), ["backup"]);
  assert.deepEqual(coordinatorChoices(bots, { coordinatorBotId: "chat" }), ["lead", "backup", "chat"]);
});

test("the sentence says who has it, and only NEEDS_USER needs the user", () => {
  assert.match(coordinatorStatus("REVIEW", "Lead"), /^Lead has the review/);
  assert.match(coordinatorStatus("REVIEW", null), /^Finding a coordinator/);
  assert.match(coordinatorStatus("NEEDS_USER", "Lead"), /needs you/);
  assert.match(coordinatorStatus("IN_PROGRESS", "Lead"), /^Lead will be notified/);
  assert.match(coordinatorStatus("QUEUED", null), /^An available coordinator/);
});

test("a board card names its coordinator in review, and before that only when one is set", () => {
  assert.equal(showsCoordinator({ status: "REVIEW", coordinatorBotId: null }), true);
  assert.equal(showsCoordinator({ status: "IN_PROGRESS", coordinatorBotId: "lead" }), true);
  assert.equal(showsCoordinator({ status: "IN_PROGRESS", coordinatorBotId: null }), false);
  assert.equal(showsCoordinator({ status: "QUEUED", coordinatorBotId: "lead" }), false);
});
