import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { buildDispatchPrompt } from "./taskDispatchService";

const task = {
  shortId: "TASK-1", title: "Fixture", description: "Do the work",
  imageUrls: ["/api/chat/uploads/fixture"], project: { name: "Fixture project" },
  steps: [{ id: "step-1", title: "Verify", type: "REVIEW", status: "PENDING" }],
} as unknown as Parameters<typeof buildDispatchPrompt>[0]["task"];

// Runs first: a successful load is cached for the rest of the process.
test("dispatch prompt is null when the registry template cannot load", async () => {
  const request = mock.method(globalThis, "fetch", async () => new Response("down", { status: 503 }));
  try {
    const prompt = await buildDispatchPrompt({ task, origin: "https://fixture.test", llmUrl: "http://llm.test" });
    assert.equal(prompt, null);
  } finally { request.mock.restore(); }
});

test("shared manual/cron dispatch prompt uses registry instructions, attachments and project context", async () => {
  const requests: string[] = [];
  const request = mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    requests.push(String(input));
    return Response.json({ body: "REGISTRY INSTRUCTION\n{{task_context}}" });
  });
  try {
    const prompt = await buildDispatchPrompt({
      task, projectContext: "Project policy", origin: "https://fixture.test", llmUrl: "http://llm.test",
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
