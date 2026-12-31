import test from "node:test";
import assert from "node:assert/strict";
import type { AgentStep, AgentTask } from "@/app/tasks/api";
import { buildAgentPrompt, renderTaskCopyPolicy, STEP_OUTPUT_PREVIEW_CHARS } from "./taskAgentPrompt";

function step(over: Partial<AgentStep> = {}): AgentStep {
  return {
    id: "step-1", taskId: "cuid-1", orderIndex: 0, title: "Edit thing", status: "PENDING",
    type: "EDIT_FILE", output: null, filePath: null, startedAt: null, completedAt: null,
    createdAt: "2026-10-18T00:00:00.000Z", updatedAt: "2026-10-18T00:00:00.000Z", ...over,
  };
}

function task(over: Partial<AgentTask> = {}): AgentTask {
  return {
    id: "cuid-1", shortId: "TASK-9", title: "Do the thing", description: "Spec text",
    outcome: null, imageUrls: [], labels: [], status: "QUEUED", priority: "HIGH", response: null,
    modelId: null, planned: true, projectId: null, project: null, agentBotId: null,
    createdAt: "2026-10-18T00:00:00.000Z", updatedAt: "2026-10-18T01:00:00.000Z",
    steps: [], position: 0, dependsOn: [], ...over,
  };
}

const at = new Date("2026-10-18T02:00:00.000Z");

test("MCP-only: no REST/curl instructions", () => {
  const p = buildAgentPrompt(task(), { copiedAt: at });
  assert.doesNotMatch(p, /curl|PATCH |\/api\/tasks/);
  assert.match(p, /tasks_update\(task_id="TASK-9"/);
});

test("state snapshot carries IDs, status, owner, deps, and step ids", () => {
  const p = buildAgentPrompt(task({
    status: "IN_PROGRESS", agentBotId: "nova", modelId: "m-1",
    project: { id: "proj-1", name: "BawtHub", color: "", icon: "" }, projectId: "proj-1",
    dependsOn: [{ id: "d", shortId: "TASK-2", title: "Prereq", status: "COMPLETED" }],
    steps: [step({ id: "s2", orderIndex: 1, title: "Second" }), step({ id: "s1", orderIndex: 0, status: "COMPLETED" })],
  }), { copiedAt: at, projectContext: "# BawtHub\n\n## Context\n\nRules here" });
  assert.match(p, /snapshot 2026-10-18T02:00:00.000Z/);
  assert.match(p, /TASK-9 \(id `cuid-1`\)/);
  assert.match(p, /Status: IN_PROGRESS/);
  assert.match(p, /Owner bot: nova · Model: m-1/);
  assert.match(p, /project_id `proj-1`/);
  assert.match(p, /TASK-2 "Prereq" \[COMPLETED\]/);
  assert.match(p, /Checklist \(1\/2 done\)/);
  assert.ok(p.indexOf("step_id: `s1`") < p.indexOf("step_id: `s2`"), "steps ordered by orderIndex");
  assert.match(p, /^### BawtHub$/m, "embedded context headings are demoted");
  assert.match(p, /tasks_associate_current\(task_id="TASK-9"\)/);
  assert.doesNotMatch(p, /status="IN_PROGRESS"/, "no re-claim for in-progress work");
});

test("REVIEW and closed tasks are not told to claim", () => {
  for (const status of ["REVIEW", "COMPLETED", "CANCELLED"] as const) {
    const p = buildAgentPrompt(task({ status }), { copiedAt: at });
    const guidance = p.slice(p.indexOf("## What to do"), p.indexOf("## Updating this task"));
    assert.doesNotMatch(guidance, /status="IN_PROGRESS"/, status);
  }
});

test("REVIEW is the coordinator's to check; NEEDS_USER is the user's", () => {
  const review = (coordinatorBotId: string | null) => buildAgentPrompt(task({ status: "REVIEW", coordinatorBotId }), { copiedAt: at });
  assert.match(review("lead"), /lead checks it and closes it COMPLETED/);
  assert.match(review(null), /A coordinator checks it/);
  assert.match(buildAgentPrompt(task({ status: "NEEDS_USER" }), { copiedAt: at }), /Waiting on the user/);
});

test("the review/closure policy comes from the registry, verbatim", () => {
  const policy = "- registry policy line\n- second line";
  const p = buildAgentPrompt(task(), { copiedAt: at, policy });
  assert.ok(p.includes(policy));
  const missing = buildAgentPrompt(task(), { copiedAt: at, policy: null });
  assert.match(missing, /agents\.task_copy_policy/);
});

test("renderTaskCopyPolicy posts the task id and returns the rendered text, or null", async () => {
  let body: unknown = null;
  const ok = (async (_url: string, init: RequestInit) => {
    body = JSON.parse(String(init.body));
    return new Response(JSON.stringify({ valid: true, rendered_preview: " rendered \n" }), { status: 200 });
  }) as unknown as typeof fetch;
  assert.equal(await renderTaskCopyPolicy("TASK-7", ok), "rendered");
  assert.deepEqual(body, { required_vars: ["task_id"], variables: { task_id: "TASK-7" } });
  const bad = (async () => new Response("{}", { status: 404 })) as unknown as typeof fetch;
  assert.equal(await renderTaskCopyPolicy("TASK-7", bad), null);
});

test("queued task gets a claim with association", () => {
  const p = buildAgentPrompt(task({ status: "QUEUED" }), { copiedAt: at });
  assert.match(p, /status="IN_PROGRESS".*associate_current_turn=true/);
});

test("missing project context falls back to projects_get_context", () => {
  const p = buildAgentPrompt(task({ project: { id: "proj-1", name: "X", color: "", icon: "" } }), { copiedAt: at });
  assert.match(p, /projects_get_context\(project_id="proj-1"\)/);
});

test("long step output is clipped", () => {
  const p = buildAgentPrompt(task({ steps: [step({ output: "x".repeat(STEP_OUTPUT_PREVIEW_CHARS + 50) })] }), { copiedAt: at });
  assert.match(p, /clipped; tasks_get for full output/);
});
