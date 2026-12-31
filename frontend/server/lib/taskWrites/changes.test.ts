import assert from "node:assert/strict";
import test from "node:test";
import { taskFieldChanges } from "./changes";

test("re-sent unchanged values record nothing", () => {
  const row = { priority: "HIGH", title: "Same", description: "Body", planned: false, checkLinks: [{ label: "a" }] };
  assert.deepEqual(taskFieldChanges(row, { ...row, checkLinks: [{ label: "a" }] }), []);
});

test("small values carry from/to; free text only says it changed or was cleared", () => {
  const changes = taskFieldChanges(
    { priority: "MEDIUM", planned: false, description: "old secret body", outcome: "was set", title: "t" },
    { priority: "HIGH", planned: true, description: "new secret body", outcome: null },
  );
  assert.deepEqual(changes, [
    { field: "priority", from: "MEDIUM", to: "HIGH" },
    { field: "planned", from: false, to: true },
    { field: "description" },
    { field: "outcome", cleared: true },
  ]);
});

test("no body text, however large, reaches the event", () => {
  const big = "x".repeat(50_000);
  const json = JSON.stringify(taskFieldChanges({ description: "a", response: null, modelId: null }, { description: big, response: big, modelId: big }));
  assert.ok(!json.includes("secret"));
  assert.ok(json.length < 300, `event stays small (${json.length} chars)`);
});

test("images are counted, dependencies listed by short id, position only when it moved", () => {
  const changes = taskFieldChanges(
    { imageUrls: ["a", "b"], position: 2 },
    { imageUrls: ["b", "c", "d"], position: 2 },
    { added: ["TASK-9"], removed: [] },
  );
  assert.deepEqual(changes, [
    { field: "imageUrls", added: 2, removed: 1 },
    { field: "dependsOn", added: ["TASK-9"], removed: [] },
  ]);
  assert.deepEqual(taskFieldChanges({ position: 1 }, { position: 4 }), [{ field: "position", from: 1, to: 4 }]);
  assert.deepEqual(taskFieldChanges({}, {}, { added: [], removed: [] }), []);
});

test("labels record which were added and removed", () => {
  assert.deepEqual(taskFieldChanges({ labels: ["a", "b"] }, { labels: ["b", "c"] }), [{ field: "labels", added: ["c"], removed: ["a"] }]);
  assert.deepEqual(taskFieldChanges({ labels: ["a"] }, { labels: ["a"] }), []);
});
