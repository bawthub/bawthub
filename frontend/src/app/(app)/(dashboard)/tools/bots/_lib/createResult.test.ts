import { strict as assert } from "node:assert";
import { test } from "node:test";
import { ApiError, toolsApi, type BotCreateRequest, type BotProfileDetail } from "@/app/tools/api";
import { createFailureMessage, mergeCreatedBot, submitBotDraft } from "./createResult";

const payload: BotCreateRequest = { slug: "new-bot", name: "New", system_prompt: "Prompt", endpoint_id: 17, tags: [], runtime_settings: { history_scope: "none" } };
const created: BotProfileDetail = { ...payload, settings: { history_scope: "none" } };

test("TASK-1889: complete create uses exactly one atomic POST, no follow-up settings write", async (t) => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(created), { status: 200, headers: { "content-type": "application/json" } });
  });
  assert.deepEqual(await submitBotDraft(payload, toolsApi.createBot), created);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/chat/proxy/v1/bots");
  assert.equal(calls[0].init?.method, "POST");
  assert.equal(calls[0].init?.cache, "no-store");
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), payload);
});

for (const status of [400, 409, 422]) {
  test(`TASK-1889: ${status} rejects once and leaves submitted draft unchanged`, async (t) => {
    let calls = 0;
    const before = structuredClone(payload);
    t.mock.method(globalThis, "fetch", async () => {
      calls++;
      return new Response(JSON.stringify({ detail: { code: "create_rejected", message: "Rejected draft" } }), { status });
    });
    await assert.rejects(submitBotDraft(payload), (error) => {
      assert(error instanceof ApiError);
      assert.equal(error.status, status);
      assert.match(createFailureMessage(error), /Rejected draft.*draft is kept.*no changes/i);
      return true;
    });
    assert.equal(calls, 1);
    assert.deepEqual(payload, before);
  });
}

test("TASK-1889: uncertain network/server/malformed success never retries or promises rollback", async () => {
  for (const error of [new TypeError("Lost response"), new ApiError("Server failed", 503, null)]) {
    let calls = 0;
    await assert.rejects(submitBotDraft(payload, async () => { calls++; throw error; }));
    assert.equal(calls, 1);
    assert.match(createFailureMessage(error), /could not be confirmed.*draft is kept.*before retrying.*may have saved/i);
  }
  await assert.rejects(submitBotDraft(payload, async () => ({} as BotProfileDetail)), /complete created profile/);
  await assert.rejects(submitBotDraft(payload, async () => ({ ...created, slug: "other-bot" })), /complete created profile/);
});

test("TASK-1889: created profile joins a missing roster, increments once and replaces stale row", () => {
  const initial = mergeCreatedBot(null, created);
  assert.deepEqual(initial, { profiles: [created], total_count: 1 });
  const next = mergeCreatedBot({ profiles: [{ ...created, name: "Stale" }], total_count: 5 }, created);
  assert.equal(next.total_count, 5);
  assert.deepEqual(next.profiles, [created]);
  assert.deepEqual(mergeCreatedBot({ profiles: [{ ...created, slug: "existing" }], total_count: 5 }, created), {
    profiles: [{ ...created, slug: "existing" }, created], total_count: 6,
  });
});
