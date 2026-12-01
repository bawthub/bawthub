import assert from "node:assert/strict";
import test from "node:test";
import { runRelayDispatch, sendRelayDirective, submitRelayAnswer } from "./relayActions";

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

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const answer = { questionId: "tu_1", botId: "nova", userId: "operator", skip: false, responses: [{ a: 1 }] };

test("answer: non-2xx is reported with the server detail and no continuation is sent", async () => {
  const calls: Call[] = [];
  const result = await submitRelayAnswer(answer, fakeFetch([json(409, { ok: false, detail: "already answered" })], calls));
  assert.deepEqual(result, { ok: false, error: "already answered" });
  assert.equal(calls.length, 1);
});

test("answer: 2xx without ok:true is a failure", async () => {
  const result = await submitRelayAnswer(answer, fakeFetch([json(200, {})], []));
  assert.equal(result.ok, false);
});

test("answer: network error is reported, not swallowed", async () => {
  const result = await submitRelayAnswer(answer, fakeFetch([new Error("offline")], []));
  assert.deepEqual(result, { ok: false, error: "offline" });
});

test("answer: success dispatches the continuation for the same user", async () => {
  const calls: Call[] = [];
  const result = await submitRelayAnswer(
    answer,
    fakeFetch([json(200, { ok: true, continuation_prompt: "go", parent_turn_id: "t1" }), new Response("")], calls),
  );
  assert.deepEqual(result, { ok: true });
  assert.equal(calls[1].url, "/api/chat");
  assert.equal(calls[1].body.user, "operator");
  assert.equal(calls[1].body.parent_turn_id, "t1");
});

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
