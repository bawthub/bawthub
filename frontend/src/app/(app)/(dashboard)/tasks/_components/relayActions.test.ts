import assert from "node:assert/strict";
import test from "node:test";
import { runRelayDispatch, sendRelayDirective } from "./relayActions";

type Call = { url: string; body: Record<string, unknown> };

function fakeFetch(responses: Array<Response | Error>, calls: Call[]): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
    const next = responses.shift();
    if (!next) throw new Error("unexpected fetch");
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
}

test("directive: non-2xx and network errors are failures; 2xx succeeds", async () => {
  const input = { botId: "nova", userId: "operator", content: "do it" };
  assert.equal((await sendRelayDirective(input, fakeFetch([new Response("", { status: 503 })], []))).ok, false);
  assert.deepEqual(await sendRelayDirective(input, fakeFetch([new Error("offline")], [])), { ok: false, error: "offline" });
  assert.deepEqual(await sendRelayDirective(input, fakeFetch([new Response("")], [])), { ok: true });
});

test("dispatch: a rejected dispatch is reported", async () => {
  assert.deepEqual(await runRelayDispatch(async () => { throw new Error("409 busy"); }), { ok: false, error: "409 busy" });
  assert.deepEqual(await runRelayDispatch(async () => ({})), { ok: true });
});
