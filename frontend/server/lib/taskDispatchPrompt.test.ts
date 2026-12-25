import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { buildDispatchPrompt, renderDispatchPrompt } from "./taskDispatchService";

const task = {
  shortId: "TASK-1", title: "Fixture", description: "Do the work",
  imageUrls: ["/api/chat/uploads/fixture"], project: { name: "Fixture project" },
  steps: [{ id: "step-1", title: "Verify", type: "REVIEW", status: "PENDING" }],
} as unknown as Parameters<typeof buildDispatchPrompt>[0]["task"];

// Runs first: a successful load is cached for the rest of the process.
test("dispatch prompt is null when the registry template cannot load", async () => {
  const request = mock.method(globalThis, "fetch", async () => new Response("down", { status: 503 }));
  try {
    const prompt = await buildDispatchPrompt({ mode: "execute", task, origin: "https://fixture.test", llmUrl: "http://llm.test" });
    assert.equal(prompt, null);
  } finally { request.mock.restore(); }
});

test("the dispatch prompt uses registry instructions, attachments and project context", async () => {
  const requests: string[] = [];
  const request = mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    requests.push(String(input));
    return Response.json({ body: "REGISTRY INSTRUCTION\n{{task_context}}" });
  });
  try {
    const prompt = await buildDispatchPrompt({
      mode: "execute", task, projectContext: "Project policy", origin: "https://fixture.test", llmUrl: "http://llm.test",
    });
    assert.ok(prompt);
    assert.match(prompt, /REGISTRY INSTRUCTION/);
    assert.match(prompt, /1\. \/api\/chat\/uploads\/fixture/);
    assert.match(prompt, /attachment_get\(ref=<listed reference>\)/);
    assert.doesNotMatch(prompt, /https:\/\/fixture.test/);
    assert.match(prompt, /Project policy/);
    assert.match(prompt, /Verify \(REVIEW\).*step-1/);
    // TASK-1548: the task is sent once, with no task URL.
    assert.equal(prompt.split("Do the work").length - 1, 1);
    assert.doesNotMatch(prompt, /\/api\/tasks\/tasks\//);
    assert.deepEqual(requests, ["http://llm.test/v1/prompts/agents.task_execution?scope_type=global"]);
  } finally { request.mock.restore(); }
});

const render = (mode: "execute" | "plan" | "review", over: object = {}, note?: string) =>
  renderDispatchPrompt("{task_context}", mode, { ...task, ...over }, "https://fixture.test", undefined, note);

test("a person's note follows an execute or plan prompt once; blank adds nothing", () => {
  for (const mode of ["execute", "plan"] as const) {
    assert.ok(render(mode, {}, " focus on X ").endsWith("\n\n## Additional instructions\n\nfocus on X"));
    assert.equal(render(mode, {}, "  "), render(mode));
  }
});

test("a plan has the description and attachments, not the steps it is about to write", () => {
  const prompt = render("plan");
  assert.match(prompt, /Do the work/);
  assert.match(prompt, /1\. \/api\/chat\/uploads\/fixture/);
  assert.doesNotMatch(prompt, /step-1/);
});

test("a review carries the feedback and the previous result, and shortens a long description", () => {
  // The review default before TASK-1548, as a tenant row may still carry it.
  const prompt = renderDispatchPrompt(
    "{task_context}\n\nReview feedback: {review_comment}\nPrevious result: {previous_response}\n\nReference: {task_url}\nHint: {finish_instruction}",
    "review", { ...task, description: "d".repeat(500), response: "did it", status: "REVIEW", priority: "HIGH" },
    "https://fixture.test", undefined, "fix Y",
  );
  assert.match(prompt, /Status: REVIEW \| Priority: HIGH/);
  assert.match(prompt, /Review feedback: fix Y\nPrevious result: did it/);
  assert.equal(prompt.split("fix Y").length, 2);
  assert.match(prompt, /Reference: TASK-1\n/);
  assert.match(prompt, new RegExp(`${"d".repeat(200)}…`));
  assert.doesNotMatch(prompt, /d{201}|https?:\/\/|\{\w+\}/);
});
