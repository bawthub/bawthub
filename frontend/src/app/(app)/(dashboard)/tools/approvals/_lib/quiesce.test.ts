import assert from "node:assert/strict";
import test from "node:test";

import { cancelOutcome, untilLabel } from "./quiesce";
import { ApiError } from "@/lib/apiClient";
import { api, operationBody, type Operation } from "@/lib/opsApi";
import { ops } from "./useGovernance";

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function withFetch(handler: typeof fetch, run: () => Promise<void>) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  try { await run(); } finally { globalThis.fetch = original; }
}

test("an edit PATCHes only changed writable fields; read-only row fields never go back", () => {
  const loaded = {
    slug: "a.restart", title: "A", created_by: "seed", updated_by: "operator", version: 3,
    quiesce_enabled: false, quiesce_timeout_seconds: 600, quiesce_scope_json: null,
  } as unknown as Operation;
  const draft = { ...loaded, quiesce_timeout_seconds: 120, quiesce_scope_json: '{"bots":["byte"]}' };
  assert.deepEqual(operationBody(draft, loaded), { quiesce_timeout_seconds: 120, quiesce_scope_json: '{"bots":["byte"]}' });
  assert.deepEqual(operationBody(loaded, loaded), {});
  const created = operationBody({ slug: "b.new", title: "B", created_by: "x" } as unknown as Operation);
  assert.deepEqual(created, { slug: "b.new", title: "B" });
});

test("API errors keep status and detail.code; 422 lists name the field", async () => {
  await withFetch(async () => reply({ detail: { code: "not_cancellable", state: "running", message: "only a quiescing job that has not dispatched can be cancelled" } }, 409), async () => {
    const error = await api("/x").catch((e: unknown) => e);
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 409);
    assert.equal(error.code, "not_cancellable");
    assert.equal(cancelOutcome(error), "Not cancellable — job is running: only a quiescing job that has not dispatched can be cancelled");
  });
  await withFetch(async () => reply({ detail: [{ type: "extra_forbidden", loc: ["body", "created_by"], msg: "Extra inputs are not permitted" }] }, 422), async () => {
    await assert.rejects(api("/x"), /created_by: Extra inputs are not permitted/);
  });
  await withFetch(async () => reply({ detail: { code: "quiesce_unavailable", message: "quiesce requires PostgreSQL" } }, 503), async () => {
    assert.equal(cancelOutcome(await api("/x").catch((e: unknown) => e)), "Quiesce unavailable: quiesce requires PostgreSQL");
  });
});

test("cancel posts the operator as actor to the job's cancel route", async () => {
  let url = "";
  let body: Record<string, unknown> = {};
  await withFetch(async (input, init) => {
    url = String(input);
    body = JSON.parse(String(init?.body));
    return reply({ job: { id: "j/1", state: "cancelled" }, cancelled: true });
  }, async () => {
    const res = await ops.cancel("j/1", "operator");
    assert.equal(res.cancelled, true);
    assert.equal(url, "/api/chat/proxy/v1/ops/jobs/j%2F1/cancel");
    assert.deepEqual(body, { actor: "operator" });
  });
});

test("deadline labels count down and then report how long ago they passed", () => {
  const now = Date.parse("2026-10-22T12:00:00Z");
  assert.equal(untilLabel("2026-10-22T12:04:10Z", now), "in 4m 10s");
  assert.equal(untilLabel("2026-10-22T11:59:48Z", now), "passed 12s ago");
  assert.equal(untilLabel(null, now), "—");
});
