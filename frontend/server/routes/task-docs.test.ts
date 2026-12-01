import assert from "node:assert/strict";
import test, { mock } from "node:test";

test("task docs expose portable attachment references with tool guidance", async () => {
  const realStore = await import("../lib/taskStore");
  mock.module("../lib/taskStore", {
    namedExports: {
      ...realStore,
      getDocsTask: async () => ({
        id: "fixture", shortId: "TASK-1", title: "Images", status: "QUEUED", priority: "MEDIUM",
        imageUrls: ["/api/uploads/serve/fixture.png"], steps: [], project: null,
      }),
    },
  });
  const request = mock.method(globalThis, "fetch", async () =>
    Response.json({ body: "{{task_section}}" }));
  try {
    const { taskRoutes } = await import("./tasks");
    const response = await taskRoutes.request("/api/tasks/docs?task=fixture&origin=https://fixture.example");
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.match(text, /attachment_get\(ref=<listed reference>\)/);
    assert.match(text, /1\. \/api\/uploads\/serve\/fixture.png/);
    assert.doesNotMatch(text, /https:\/\/fixture\.example\/api\/uploads/);
  } finally {
    request.mock.restore();
    mock.restoreAll();
  }
});
