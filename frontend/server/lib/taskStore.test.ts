// Unit tests for the task read layer (TASK-433): the REVIEW-transition
// predicate. Writes, and the afterTaskWrite
// contract the embedding reconciler depends on, are tested with the task
// write handler (taskWrites/handler.test.ts).
//
// Prisma is mocked at the module boundary (node:test module mocks), so no DB is
// touched. Run with:
//   node --experimental-test-module-mocks --import tsx --test server/lib/taskStore.test.ts

import assert from "node:assert/strict";
import test, { mock, before, beforeEach } from "node:test";

let nextShortIdRow: { shortId: string } | null = null;

const prismaFake: any = {
  agentTask: {
    findFirst: async () => nextShortIdRow,
    findMany: async (args: any) => {
      findManyCalls.push(args);
      return textRows;
    },
  },
};
const findManyCalls: any[] = [];
let textRows: { id: string }[] = [];

// Loaded in before() once the prisma mock is registered (top-level await is
// unavailable — this package emits CJS).
let store: typeof import("./taskStore");

before(async () => {
  mock.module("./prisma", { namedExports: { prisma: prismaFake } });
  store = await import("./taskStore");
});

beforeEach(() => {
  nextShortIdRow = null;
});

// ── REVIEW-transition guard (TASK-465) ────────────────────────────────────
// Pure predicate — no prisma. Locks the rule that a task cannot enter REVIEW
// without an effective assigned bot (body agentBotId ?? current.agentBotId).

test("reviewTransitionMissingBot: unassigned → REVIEW with no bot in body is blocked", () => {
  assert.equal(
    store.reviewTransitionMissingBot(
      { status: "IN_PROGRESS", agentBotId: null },
      { status: "REVIEW" },
    ),
    true,
  );
});

test("reviewTransitionMissingBot: assign + REVIEW in one PATCH is allowed", () => {
  assert.equal(
    store.reviewTransitionMissingBot(
      { status: "IN_PROGRESS", agentBotId: null },
      { status: "REVIEW", agentBotId: "byte" },
    ),
    false,
  );
});

test("reviewTransitionMissingBot: already-assigned → REVIEW is allowed", () => {
  assert.equal(
    store.reviewTransitionMissingBot(
      { status: "IN_PROGRESS", agentBotId: "byte" },
      { status: "REVIEW" },
    ),
    false,
  );
});

test("reviewTransitionMissingBot: clearing the bot while moving to REVIEW is blocked", () => {
  // Body explicitly nulls agentBotId — effective bot is null, so it's gated.
  assert.equal(
    store.reviewTransitionMissingBot(
      { status: "IN_PROGRESS", agentBotId: "byte" },
      { status: "REVIEW", agentBotId: null },
    ),
    true,
  );
});

test("reviewTransitionMissingBot: empty-string bot counts as unassigned", () => {
  assert.equal(
    store.reviewTransitionMissingBot(
      { status: "IN_PROGRESS", agentBotId: null },
      { status: "REVIEW", agentBotId: "" },
    ),
    true,
  );
});

test("reviewTransitionMissingBot: only REVIEW is gated — FAILED without a bot passes", () => {
  assert.equal(
    store.reviewTransitionMissingBot(
      { status: "IN_PROGRESS", agentBotId: null },
      { status: "FAILED" },
    ),
    false,
  );
  assert.equal(
    store.reviewTransitionMissingBot(
      { status: "QUEUED", agentBotId: null },
      { status: "IN_PROGRESS" },
    ),
    false,
  );
});

test("reviewTransitionMissingBot: no-op REVIEW→REVIEW is not re-gated", () => {
  // status must actually change to REVIEW; re-PATCHing an existing REVIEW task
  // (e.g. editing its response) is not a transition, so it passes.
  assert.equal(
    store.reviewTransitionMissingBot(
      { status: "REVIEW", agentBotId: null },
      { status: "REVIEW" },
    ),
    false,
  );
});

test("reviewTransitionMissingBot: PATCH without a status field passes", () => {
  assert.equal(
    store.reviewTransitionMissingBot(
      { status: "IN_PROGRESS", agentBotId: null },
      { agentBotId: "byte" },
    ),
    false,
  );
});

// Creation path (POST) reuses the predicate with the birth state
// { status: "QUEUED", agentBotId: null } as `current` — a task created directly
// with status:"REVIEW" must carry agentBotId in the same body.

test("reviewTransitionMissingBot: creating a task directly in REVIEW without a bot is blocked", () => {
  assert.equal(
    store.reviewTransitionMissingBot(
      { status: "QUEUED", agentBotId: null },
      { status: "REVIEW" },
    ),
    true,
  );
});

test("reviewTransitionMissingBot: creating a task in REVIEW with a bot in the body is allowed", () => {
  assert.equal(
    store.reviewTransitionMissingBot(
      { status: "QUEUED", agentBotId: null },
      { status: "REVIEW", agentBotId: "codex" },
    ),
    false,
  );
});

test("reviewTransitionMissingBot: creating a task with default/non-REVIEW status passes", () => {
  // POST with no status (defaults to QUEUED) or any other initial status is ungated.
  assert.equal(
    store.reviewTransitionMissingBot(
      { status: "QUEUED", agentBotId: null },
      {},
    ),
    false,
  );
  assert.equal(
    store.reviewTransitionMissingBot(
      { status: "QUEUED", agentBotId: null },
      { status: "IN_PROGRESS" },
    ),
    false,
  );
});

// ── Grid full-text lookup (TASK-1346) ─────────────────────────────────────

test("findTaskIdsByText returns every match: no cap before the grid's filters", async () => {
  findManyCalls.length = 0;
  textRows = Array.from({ length: 2501 }, (_, i) => ({ id: `t${i}` }));
  const ids = await store.findTaskIdsByText("deepneedle");
  assert.equal(ids.length, 2501);
  const [args] = findManyCalls;
  assert.equal(args.take, undefined);
  assert.deepEqual(args.where.status, { not: "DELETED" });
  assert.deepEqual(args.where.OR, [
    { description: { contains: "deepneedle", mode: "insensitive" } },
    { response: { contains: "deepneedle", mode: "insensitive" } },
  ]);
  assert.deepEqual(args.select, { id: true });
});
