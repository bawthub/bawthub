import assert from "node:assert/strict";
import test from "node:test";

import { toolsApi } from "./api";

test("rebuildProfile targets the selected entity instead of triggering the global job", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = async (input, init) => {
    requests.push({ url: String(input), init });
    return new Response(JSON.stringify({ task_id: "task-123" }), { status: 200 });
  };
  try {
    assert.deepEqual(await toolsApi.rebuildProfile("bot", "my bot"), { task_id: "task-123" });
    assert.equal(requests[0].url, "/api/chat/proxy/v1/tasks");
    assert.equal(requests[0].init?.method, "POST");
    assert.deepEqual(JSON.parse(String(requests[0].init?.body)), {
      task_type: "profile_maintenance",
      user_id: "my bot",
      payload: { entity_type: "bot", entity_id: "my bot" },
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("getProfileRebuildStatus preserves task errors and encodes task ids", async () => {
  const originalFetch = globalThis.fetch;
  let url = "";
  globalThis.fetch = async (input) => {
    url = String(input);
    return new Response(JSON.stringify({ status: "completed", result: { error: "Model unavailable" } }), { status: 200 });
  };
  try {
    assert.deepEqual(await toolsApi.getProfileRebuildStatus("task/a"), {
      status: "completed",
      result: { error: "Model unavailable" },
    });
    assert.equal(url, "/api/chat/proxy/v1/tasks/task%2Fa");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
