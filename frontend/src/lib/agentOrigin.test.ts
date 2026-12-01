import assert from "node:assert/strict";
import { test } from "node:test";
import { getClientOrigin, primeAgentOrigin, resetAgentOriginForTest } from "./agentOrigin";

test("agent origin comes from the server, not the browser host", async () => {
  resetAgentOriginForTest();
  const calls: string[] = [];
  const origin = await primeAgentOrigin((async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(JSON.stringify({ origin: "http://lan-host:3000/" }), { status: 200 });
  }) as typeof fetch);
  assert.deepEqual(calls, ["/api/tasks/agent-origin"]);
  assert.equal(origin, "http://lan-host:3000");
  assert.equal(getClientOrigin(), "http://lan-host:3000");
});

test("a failed lookup is retried rather than cached", async () => {
  resetAgentOriginForTest();
  const failed = await primeAgentOrigin((async () => new Response("no", { status: 401 })) as typeof fetch);
  assert.equal(failed, null);
  const ok = await primeAgentOrigin((async () => new Response(JSON.stringify({ origin: "https://agents.example" }))) as typeof fetch);
  assert.equal(ok, "https://agents.example");
});
