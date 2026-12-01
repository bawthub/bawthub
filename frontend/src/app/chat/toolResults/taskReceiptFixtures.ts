/** Shapes sampled via pgq from tool_call_records, 2026-11-25. IDs, timestamps,
 * bot slugs, user text, paths, and cursors are replaced or omitted. */
const mcpText = (value: unknown) => JSON.stringify([{ type: "text", text: JSON.stringify(value) }]);
const task = { id: "task-sample", shortId: "TASK-42", title: "Improve search filters", status: "IN_PROGRESS", priority: "HIGH" };
const args = { task_id: task.shortId };
const review = { stage: "IMPLEMENTATION", verdict: "APPROVE", body: "The filter keeps its selection when navigating back.",
  actorId: "bot-example", createdAt: "2026-01-02T10:00:00Z", findings: [], round: 1 };

export const topTaskReceiptFixtures = [
  // MCP text-array from a compact update receipt (its saved outcome is not returned).
  { name: "tasks_update", args: { ...args, outcome: "Search filters stay selected." }, result: mcpText({
    ok: true, updated: ["outcome", "response"], task: { ...task, responseChars: 48 }, detail: "Use tasks_get for complete detail.",
  }) },
  { name: "tasks_associate_current", args, result: mcpText({ ok: true, taskRef: task.shortId, source: "AGENT",
    association: { id: "link-sample", isPrimary: true, taskId: task.id }, workingMemoryLink: { state: "linked", taskId: task.id },
  }) },
  { name: "tasks_reviews_add", args, result: mcpText(review) },
  // Older stored form is the plain result envelope containing JSON text.
  { name: "working_memory_update", args: { item_id: "note-sample", expected_revision: 2, status: "done" },
    result: JSON.stringify({ result: JSON.stringify({ changed: true, version: 3, item: { objective: "Verify remembered filters", status: "done" } }) }) },
  { name: "tasks_reviews_list", args: { ...args, limit: 1 }, result: mcpText({ reviews: [review], total: 2, nextCursor: "next-page" }) },
] as const;

export const emptyReviews = mcpText({ reviews: [], total: 0, nextCursor: null });
export const refusedStep = mcpText({ error: "Step not found" });
export const updatedSteps = { task_id: task.shortId, steps: [{ id: "step-sample", title: "Check applied filters", status: "COMPLETED" }],
  stepStatusCounts: { COMPLETED: 1, PENDING: 1 } };
export const resolvedFinding = mcpText({ title: "Keep the selected filter", severity: "BLOCKER", resolution: "FIXED",
  detail: "The filter should survive a refresh.", failureScenario: "Reload with a filter selected.",
  file: "src/filters.ts", line: 18, resolutionNote: "Restored the selection from the URL." });
