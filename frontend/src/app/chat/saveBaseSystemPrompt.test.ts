import assert from "node:assert/strict";
import test from "node:test";

import { saveBaseSystemPrompt } from "./saveBaseSystemPrompt";

test("base system prompt save patches only the prompt field", async () => {
  const originalFetch = globalThis.fetch;
  let request: { input: string; init?: RequestInit } | undefined;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    request = { input: String(input), init };
    return new Response(JSON.stringify({
      slug: "mira",
      name: "Mira",
      description: "",
      system_prompt: "updated prompt",
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  try {
    await saveBaseSystemPrompt("mira", "updated prompt");
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.ok(request);
  assert.equal(request.input, "/api/chat/proxy/v1/bots/mira/profile");
  assert.equal(request.init?.method, "PATCH");
  assert.deepEqual(JSON.parse(String(request.init?.body)), {
    system_prompt: "updated prompt",
  });
});
