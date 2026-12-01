import assert from "node:assert/strict";
import test from "node:test";
import { GRID_TEXT_EXCERPT_CHARS, gridExcerpt, gridRowOf } from "./taskGridRows";

const long = "x".repeat(5000);

function task(over: Record<string, unknown> = {}) {
  return {
    id: "t1",
    shortId: "TASK-7",
    title: "Title",
    status: "QUEUED",
    outcome: "What changed",
    description: long,
    response: "short reply",
    imageUrls: ["/a.png", "/b.png"],
    embeddingTextHash: "hash",
    embeddingUpdatedAt: new Date(0),
    steps: [{ status: "COMPLETED" }, { status: "PENDING" }],
    _count: { steps: 2, dependsOn: 1, dependedOnBy: 0, activities: 9, uploads: 3 },
    project: {
      id: "p1", name: "Proj", color: "#fff", icon: "x", agentBotId: "snark",
      description: long, contextPrompt: long, createdAt: new Date(0), updatedAt: new Date(0),
    },
    ...over,
  };
}

test("grid rows keep only excerpts of the long text fields", () => {
  const row = gridRowOf(task());
  assert.equal(row.description?.length, GRID_TEXT_EXCERPT_CHARS + 1);
  assert.ok(row.description?.endsWith("…"));
  assert.equal(row.response, "short reply");
  assert.equal(row.outcome, "What changed");
  assert.equal(gridExcerpt(null), null);
});

test("grid rows carry a slim project and no embedding fields", () => {
  const row = gridRowOf(task()) as Record<string, unknown>;
  assert.deepEqual(row.project, {
    id: "p1", name: "Proj", color: "#fff", icon: "x", agentBotId: "snark",
    createdAt: new Date(0), updatedAt: new Date(0),
  });
  assert.ok(!("embeddingTextHash" in row));
  assert.ok(!("embeddingUpdatedAt" in row));
  assert.ok(!("steps" in row) && !("_count" in row));
  assert.ok(JSON.stringify(row).length < 1000);
});

test("grid rows keep the counts and links the grid and board show", () => {
  const row = gridRowOf(task({ project: null }));
  assert.equal(row.project, null);
  assert.equal(row.stepsTotal, 2);
  assert.equal(row.stepsDone, 1);
  assert.equal(row.dependsOnCount, 1);
  assert.equal(row.activitiesCount, 9);
  assert.equal(row.uploadsCount, 3);
  assert.equal(row.imageCount, 2);
  assert.equal(row.url, "/tasks/tasks/TASK-7");
  assert.equal(row.status, "QUEUED");
});
