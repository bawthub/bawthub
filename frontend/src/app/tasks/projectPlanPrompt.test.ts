import assert from "node:assert/strict";
import test from "node:test";
import { buildProjectDetails, buildProjectPlanPrompt } from "./projectPlanPrompt";
import type { AgentTask } from "./api";

const project = { id: "p1", name: "Proj", description: "Ship the thing", contextPrompt: "", tasks: [] };

test("project plan details report closed statuses instead of queued", () => {
  const task = (shortId: string, status: string, stepsTotal = 0) =>
    ({ shortId, status: status as AgentTask["status"], title: shortId, priority: "MEDIUM" as const, stepsTotal });
  const details = buildProjectDetails({
    description: null, contextPrompt: "",
    tasks: [task("TASK-1", "CANCELLED"), task("TASK-2", "BUG"), task("TASK-3", "DELETED"), task("TASK-4", "QUEUED", 3), task("TASK-5", "COMPLETED")],
  });
  assert.match(details, /TASK-4: TASK-4 \[MEDIUM\] \(3 steps\)/);
  assert.doesNotMatch(details, /\(0 steps\)/);
  assert.match(details, /\[cancelled\] TASK-1/);
  assert.match(details, /\[bug\] TASK-2/);
  assert.match(details, /\[deleted\] TASK-3/);
  assert.match(details, /\[queued\] TASK-4/);
  assert.match(details, /\[done\] TASK-5/);
});

test("a project plan that can't load its prompt fails; loaded, it carries the details once and the person's note", async () => {
  const original = globalThis.fetch;
  try {
    // First: a loaded template is cached for the rest of the process.
    globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;
    await assert.rejects(buildProjectPlanPrompt(project, "https://x"), /agents\.project_plan prompt \(HTTP 503\)/);

    globalThis.fetch = (async () => Response.json({ body: "Plan {project_name}\n{project_details}" })) as typeof fetch;
    const prompt = await buildProjectPlanPrompt(project, "https://x", undefined, " focus on X ");
    assert.equal(prompt.split("Ship the thing").length - 1, 1);
    assert.ok(prompt.endsWith("## Additional instructions\n\nfocus on X"));
    assert.doesNotMatch(await buildProjectPlanPrompt(project, "https://x", undefined, "  "), /Additional instructions/);
  } finally { globalThis.fetch = original; }
});
