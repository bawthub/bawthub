import { strict as assert } from "node:assert";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { ApiError } from "@/lib/apiClient";
import { confirmPurge, parsePurgePreview, purgeRefusal, startPreviewObservation, type PreviewObservation } from "./purgePreview";
import { purgePreviewFixture } from "./purgePreview.fixture";

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

function deferred() {
  let resolve!: (value: Response) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<Response>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test("contract preserves unknown-null, measured-zero, retained operational rows and profile absence", () => {
  const fixture = purgePreviewFixture();
  assert.equal(parsePurgePreview(fixture, " FIXTURE-ALPHA ", "delete_profile_and_purge_data"), fixture);
  assert.equal(fixture.inventory[0].count, 0);
  assert.equal(fixture.inventory[3].count, null);
  fixture.profile_version = { state: "absent", fingerprint: null };
  fixture.storage_ownership.status = "unproven_profileless";
  assert.equal(parsePurgePreview(fixture, fixture.slug, "delete_profile_and_purge_data").profile_version.state, "absent");
});

for (const [label, mutate] of [
  ["wrong target", (v: Record<string, unknown>) => { v.slug = "fixture-beta"; }],
  ["unsupported schema", (v: Record<string, unknown>) => { v.schema_version = 1; }],
  ["other action's preview", (v: Record<string, unknown>) => { v.scope = "purge_data"; }],
  ["execution disabled", (v: Record<string, unknown>) => { v.execution_enabled = false; }],
  ["missing execution flag", (v: Record<string, unknown>) => { delete v.execution_enabled; }],
  ["invalid digest", (v: Record<string, unknown>) => { v.manifest_digest = "confirm-me"; }],
  ["unknown as zero", (v: Record<string, unknown>) => { (v.inventory as Record<string, unknown>[])[3].count = 0; }],
  ["negative count", (v: Record<string, unknown>) => { (v.inventory as Record<string, unknown>[])[0].count = -1; }],
  ["fractional count", (v: Record<string, unknown>) => { (v.inventory as Record<string, unknown>[])[0].count = 1.5; }],
  ["unknown disposition", (v: Record<string, unknown>) => { (v.inventory as Record<string, unknown>[])[0].disposition = "safe"; }],
  ["duplicate keys", (v: Record<string, unknown>) => { (v.inventory as Record<string, unknown>[]).push((v.inventory as Record<string, unknown>[])[0]); }],
  ["present profile without version", (v: Record<string, unknown>) => { v.profile_version = { state: "present", fingerprint: null }; }],
] as const) {
  test(`malformed/unsafe response rejected: ${label}`, () => {
    const value = structuredClone(purgePreviewFixture()) as unknown as Record<string, unknown>;
    mutate(value);
    assert.throws(() => parsePurgePreview(value, "fixture-alpha", "delete_profile_and_purge_data"), /can't read. Nothing was deleted/);
  });
}

test("ordinary preview makes exactly one GET through existing proxy, no-store and signal; no mutation", async (t) => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return json(purgePreviewFixture("fixture.a-b"));
  });
  const states: PreviewObservation[] = [];
  const stop = startPreviewObservation(" Fixture.A-B ", (value) => states.push(value));
  await setImmediate();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/chat/proxy/v1/bots/fixture.a-b/purge-preview?delete_profile=true");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.cache, "no-store");
  assert.ok(calls[0].init.signal instanceof AbortSignal);
  assert.deepEqual(states.map((s) => s.phase), ["loading", "ready"]);
  stop();
  assert.equal(calls[0].init.signal?.aborted, true);
});

for (const mode of ["unavailable", "malformed", "unsupported", "network"] as const) {
  test(`failure hides previous results: ${mode}`, async (t) => {
    t.mock.method(globalThis, "fetch", async () => {
      if (mode === "network") throw new Error("private network detail");
      if (mode === "unavailable") return json({ detail: "private SQL parameters" }, 503);
      if (mode === "malformed") return new Response("not JSON");
      return json({ ...purgePreviewFixture(), execution_enabled: false });
    });
    const states: PreviewObservation[] = [];
    const stop = startPreviewObservation("fixture-alpha", (s) => states.push(s));
    await setImmediate();
    assert.deepEqual(states.map((s) => s.phase), ["loading", "error"]);
    assert.ok(states.every((s) => !("preview" in s)));
    assert.doesNotMatch(JSON.stringify(states), /private/);
    stop();
  });
}

for (const late of ["success", "failure"] as const) {
  test(`target switch/close ignores late ${late} even when mocked fetch ignores AbortSignal`, async (t) => {
    const alpha = deferred();
    t.mock.method(globalThis, "fetch", (url: string) => url.includes("fixture-alpha") ? alpha.promise : Promise.resolve(json(purgePreviewFixture("fixture-beta"))));
    const states: PreviewObservation[] = [];
    const publish = (s: PreviewObservation) => states.push(s);
    const closeAlpha = startPreviewObservation("fixture-alpha", publish);
    closeAlpha();
    const closeBeta = startPreviewObservation("fixture-beta", publish);
    await setImmediate();
    if (late === "success") alpha.resolve(json(purgePreviewFixture("fixture-alpha")));
    else alpha.reject(new Error("late stale response"));
    await setImmediate();
    assert.deepEqual(states.map((s) => [s.slug, s.phase]), [["fixture-alpha", "loading"], ["fixture-beta", "loading"], ["fixture-beta", "ready"]]);
    closeBeta();
  });
}

test("refresh/reopen resets to loading rather than retaining the previous observation", async (t) => {
  const newer = deferred();
  let count = 0;
  t.mock.method(globalThis, "fetch", () => ++count === 1 ? Promise.resolve(json(purgePreviewFixture())) : newer.promise);
  let current: PreviewObservation | null = null;
  const first = startPreviewObservation("fixture-alpha", (s) => { current = s; });
  await setImmediate();
  assert.equal(current!.phase, "ready");
  first();
  const second = startPreviewObservation("fixture-alpha", (s) => { current = s; });
  assert.deepEqual(current, { slug: "fixture-alpha", phase: "loading" });
  second();
  newer.resolve(json(purgePreviewFixture()));
  await setImmediate();
  assert.deepEqual(current, { slug: "fixture-alpha", phase: "loading" });
});

test("a failed BawtHub cleanup reaches the page with its retry (TASK-3403)", async (t) => {
  const receipt = { slug: "fixture-alpha", action: "delete_profile_and_purge_data", manifest_digest: "d".repeat(64), profile_deleted: true, deleted_rows: {}, retained: [] };
  const answer = (cleanup: unknown) => t.mock.method(globalThis, "fetch", async () =>
    json({ success: true, slug: "fixture-alpha", purge: receipt, bawthub_cleanup: cleanup }));
  answer({ status: "failed", error: "HTTP 503", retry: "POST /v1/bots/fixture-alpha/bawthub-cleanup?before=t" });
  assert.deepEqual((await confirmPurge(purgePreviewFixture())).bawthub_cleanup,
    { status: "failed", retry: "POST /v1/bots/fixture-alpha/bawthub-cleanup?before=t" });
  answer({ status: "done", removed: {} });
  assert.deepEqual((await confirmPurge(purgePreviewFixture())).bawthub_cleanup, { status: "done" });
  answer({ status: "weird" });
  assert.deepEqual((await confirmPurge(purgePreviewFixture())).bawthub_cleanup, { status: "failed" });
});

test("delete confirms the exact previewed digest with one DELETE", async (t) => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const receipt = { slug: "fixture-alpha", action: "delete_profile_and_purge_data", manifest_digest: "d".repeat(64), profile_deleted: true, deleted_rows: { sessions: 2 }, retained: [] };
  // The route's real envelope (settings.delete_bot_profile).
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => { calls.push({ url, init }); return json({ success: true, slug: "fixture-alpha", purge: receipt }); });
  assert.deepEqual(await confirmPurge(purgePreviewFixture()), { ...receipt, bawthub_cleanup: null });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, "DELETE");
  assert.equal(calls[0].url, `/api/chat/proxy/v1/bots/fixture-alpha/profile?purge=true&manifest_digest=${"d".repeat(64)}`);
});

for (const [label, body] of [
  ["a bare receipt", { slug: "fixture-alpha", action: "delete_profile_and_purge_data", manifest_digest: "d".repeat(64), profile_deleted: true, deleted_rows: {}, retained: [] }],
  ["an envelope without a receipt", { success: true, slug: "fixture-alpha" }],
  ["a receipt for another digest", { success: true, purge: { slug: "fixture-alpha", action: "delete_profile_and_purge_data", manifest_digest: "e".repeat(64), profile_deleted: true, deleted_rows: {}, retained: [] } }],
] as const) {
  test(`a 2xx with ${label} is an unknown outcome, never "nothing was deleted"`, async (t) => {
    t.mock.method(globalThis, "fetch", async () => json(body));
    const error = await confirmPurge(purgePreviewFixture()).then(() => null, (e: unknown) => e);
    const why = purgeRefusal(error, "delete_profile_and_purge_data");
    assert.equal(why.code, "unknown");
    assert.doesNotMatch(why.message, /Nothing was deleted/);
    assert.match(why.message, /may or may not have been deleted/);
  });
}

test("typed refusals keep the server's code and reason; lost replies are unknown outcomes", () => {
  assert.deepEqual(purgeRefusal(new ApiError("x", 423, { code: "active", message: "fixture-alpha has 1 running turn(s). Nothing was deleted." }), "purge_data"),
    { status: 423, code: "active", message: "fixture-alpha has 1 running turn(s). Nothing was deleted." });
  for (const error of [new Error("network"), new ApiError("x", 500, "Internal Server Error")]) {
    const unknown = purgeRefusal(error, "delete_profile_and_purge_data");
    assert.equal(unknown.code, "unknown");
    assert.doesNotMatch(unknown.message, /Nothing was deleted/);
  }
});

test("a non-admin is told nothing was deleted, not that the outcome is unknown", async (t) => {
  t.mock.method(globalThis, "fetch", async () => json({ error: "Only an admin can do this", code: "admin_required", detail: "Only an admin can do this" }, 403));
  for (const preview of [purgePreviewFixture(), purgeOnly()]) {
    const error = await confirmPurge(preview).then(() => null, (e: unknown) => e);
    assert.deepEqual(purgeRefusal(error, preview.scope),
      { status: 403, code: "admin_required", message: "Only an admin can do this. Nothing was deleted." });
  }
});

const purgeOnly = () => ({ ...purgePreviewFixture(), scope: "purge_data" as const });
const bareReceipt = { slug: "fixture-alpha", action: "purge_data", manifest_digest: "d".repeat(64), profile_deleted: false, deleted_rows: { sessions: 2 }, retained: [] };

test("keeping the bot previews and confirms the data-only purge, never the delete route", async (t) => {
  const calls: Array<{ url: string; method?: string }> = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method });
    return json(init.method === "GET" ? purgeOnly() : bareReceipt);
  });
  const states: PreviewObservation[] = [];
  const stop = startPreviewObservation("fixture-alpha", (s) => states.push(s), "purge_data");
  await setImmediate();
  stop();
  const ready = states.at(-1);
  assert.equal(ready?.phase, "ready");
  assert.deepEqual(await confirmPurge((ready as { preview: ReturnType<typeof purgeOnly> }).preview), { ...bareReceipt, bawthub_cleanup: null });
  assert.deepEqual(calls, [
    { url: "/api/chat/proxy/v1/bots/fixture-alpha/purge-preview", method: "GET" },
    { url: `/api/chat/proxy/v1/bots/fixture-alpha/purge-data?manifest_digest=${"d".repeat(64)}`, method: "POST" },
  ]);
});

test("a data-only purge that reports the bot deleted is an unknown outcome about the data", async (t) => {
  t.mock.method(globalThis, "fetch", async () => json({ ...bareReceipt, profile_deleted: true }));
  const error = await confirmPurge(purgeOnly()).then(() => null, (e: unknown) => e);
  assert.match(purgeRefusal(error, "purge_data").message, /data may or may not have been purged/);
});
