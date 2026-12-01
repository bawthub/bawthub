import assert from "node:assert/strict";
import test from "node:test";
import { buildDispatchRequestContent, buildProjectDetails, buildTaskPlanningChatMessage } from "./taskDispatchPrompt";
import type { AgentProject, AgentTask } from "./api";

const description = "UNIQUE-DESCRIPTION-MARKER: make the thing work";
const task = {
  id: "t1", shortId: "TASK-1", title: "Thing", description, steps: [], imageUrls: [],
  project: { id: "p1", name: "Proj" },
} as unknown as AgentTask;

test("dispatch request carries the task description once, plus only the note (TASK-1969)", () => {
  const systemPrompt = `# TASK-1: Thing\n\n${description}\n\n## Planning mode`;
  assert.ok(buildTaskPlanningChatMessage(task, "focus on X", "https://x").includes(description));
  const request = buildDispatchRequestContent(systemPrompt, "focus on X");
  assert.equal(request.split(description).length - 1, 1);
  assert.ok(request.endsWith("## Additional instructions\n\nfocus on X"));
});

test("dispatch request is the bare system prompt without a note", () => {
  assert.equal(buildDispatchRequestContent("SP", "  "), "SP");
});

test("project plan details report closed statuses instead of queued", () => {
  const task = (shortId: string, status: string) => ({ shortId, status, title: shortId, priority: "MEDIUM", steps: [] });
  const project = {
    tasks: [task("TASK-1", "CANCELLED"), task("TASK-2", "BUG"), task("TASK-3", "DELETED"), task("TASK-4", "QUEUED"), task("TASK-5", "COMPLETED")],
  } as unknown as AgentProject;
  const details = buildProjectDetails(project);
  assert.match(details, /\[cancelled\] TASK-1/);
  assert.match(details, /\[bug\] TASK-2/);
  assert.match(details, /\[deleted\] TASK-3/);
  assert.match(details, /\[queued\] TASK-4/);
  assert.match(details, /\[done\] TASK-5/);
});

// ── TASK-1548: registry templates only, no URLs or legacy finish text ──

function serveTemplates(bodies: Record<string, string>) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const key = decodeURIComponent(String(input).split("/v1/prompts/")[1]?.split("?")[0] ?? "");
    return key in bodies
      ? new Response(JSON.stringify({ body: bodies[key] }), { status: 200 })
      : new Response("{}", { status: 503 });
  }) as typeof fetch;
  return () => { globalThis.fetch = original; };
}

test("a prompt that cannot load fails the dispatch instead of using a hand-kept copy", async () => {
  const { buildSpecPrompt } = await import("./taskDispatchPrompt");
  const restore = serveTemplates({});
  try {
    await assert.rejects(buildSpecPrompt(task, "https://x"), /agents\.task_spec prompt \(HTTP 503\)/);
  } finally {
    restore();
  }
});

test("chat, planning, execution, spec and review all expose portable attachment tool references", async () => {
  const builders = await import("./taskDispatchPrompt");
  builders.clearPromptTemplateCache();
  const restore = serveTemplates({
    "agents.task_spec": "{task_context}",
    "agents.task_execution": "{task_context}",
    "agents.review": "{task_context}",
  });
  const attached = { ...task, imageUrls: ["/api/uploads/serve/fixture.png"] };
  try {
    const prompts = [
      builders.buildTaskChatMessage(attached, undefined, "https://fixture.example"),
      builders.buildTaskPlanningChatMessage(attached, undefined, "https://fixture.example"),
      await builders.buildSpecPrompt(attached, "https://fixture.example"),
      await builders.buildTaskExecutionPrompt(attached, "https://fixture.example"),
      await builders.buildReviewDispatchPrompt(attached, "Check images", "https://fixture.example"),
    ];
    for (const prompt of prompts) {
      assert.match(prompt, /attachment_get\(ref=<listed reference>\)/);
      assert.match(prompt, /1\. \/api\/uploads\/serve\/fixture.png/);
      assert.doesNotMatch(prompt, /https:\/\/fixture\.example/);
    }
  } finally {
    restore();
    builders.clearPromptTemplateCache();
  }
});

test("execution and review prompts carry no URLs, raw placeholders or finish hint", async () => {
  const { buildTaskExecutionPrompt, buildReviewDispatchPrompt } = await import("./taskDispatchPrompt");
  const restore = serveTemplates({
    "agents.task_execution": "{task_context}\n\nExecute.",
    // The pre-TASK-1548 review default, as a tenant row may still carry it.
    "agents.review": "{task_context}\n\nReview feedback: {review_comment}\nPrevious result: {previous_response}\n\nReference: {task_url}\nLegacy dispatcher hint (current skill rules take precedence): {finish_instruction}",
  });
  try {
    const execution = await buildTaskExecutionPrompt(task, "https://x");
    assert.equal(execution.split(description).length - 1, 1);
    assert.doesNotMatch(execution, /https?:\/\/|\{\w+\}/);

    const review = await buildReviewDispatchPrompt({ ...task, response: "did it" } as AgentTask, "fix Y", "https://x");
    assert.match(review, /Review feedback: fix Y/);
    assert.match(review, /Reference: TASK-1\n/);
    assert.doesNotMatch(review, /https?:\/\/|\{\w+\}|GET |PATCH /);
  } finally {
    restore();
  }
});
