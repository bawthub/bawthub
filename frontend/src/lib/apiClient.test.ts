import assert from "node:assert/strict";
import test from "node:test";

import { ApiError, apiError, formatApiError, readJson, requestJson } from "./apiClient";
import { markFailureReported, serverErrorAlreadyShown } from "./requestError";

test("formatApiError renders FastAPI validation issues as readable field errors", () => {
  assert.equal(
    formatApiError({
      detail: [{
        type: "int_type",
        loc: ["body", "default_context_window"],
        msg: "Input should be a valid integer",
        input: null,
      }],
    }, 422),
    "default_context_window: Input should be a valid integer",
  );
});

test("formatApiError reads the message of a typed detail object", () => {
  assert.equal(
    formatApiError({ detail: { code: "over_cap", bots: [], message: "would exceed the cap" } }, 409),
    "would exceed the cap",
  );
});

test("formatApiError preserves string details and status fallback", () => {
  assert.equal(formatApiError({ detail: "Already exists" }, 409), "Already exists");
  assert.equal(formatApiError({}, 503), "Request failed (503)");
});

test("tools API errors share global-notifier suppression without hiding action or field errors", () => {
  assert.equal(serverErrorAlreadyShown(new ApiError("server", 503, {})), true);
  assert.equal(serverErrorAlreadyShown(new ApiError("validation", 422, {})), false);
  assert.equal(serverErrorAlreadyShown(new ApiError("conflict", 409, {})), false);
  const frozen = "system_frozen: maintenance window";
  assert.equal(serverErrorAlreadyShown(new ApiError(frozen, 503, frozen)), false);
  const network = new TypeError("offline");
  markFailureReported(network);
  assert.equal(serverErrorAlreadyShown(network), true);
});

test("a refusal shows the server's sentence and keeps its code to branch on", async (t) => {
  const error = "Only an admin can do this";
  t.mock.method(globalThis, "fetch", async () => Response.json({ error, code: "admin_required", detail: error }, { status: 403 }));
  await assert.rejects(requestJson("/api/x"), (e: unknown) => e instanceof ApiError && e.message === error && e.code === "admin_required");
  assert.equal(new ApiError("m", 409, { code: "over_cap", message: "m" }).code, "over_cap");
  assert.equal(new ApiError("m", 409, "over_cap").code, null);
});

test("a validation list names nested fields and joins its messages", () => {
  const issue = (field: string, msg: string) => ({ loc: ["body", "timing", field], msg });
  assert.equal(
    formatApiError({ detail: [issue("cron", "Five fields required"), issue("zone", "Unknown zone")] }, 422),
    "timing → cron: Five fields required; timing → zone: Unknown zone",
  );
});

test("a bare code is shown only when the server gave no sentence", () => {
  assert.equal(formatApiError({ error: "model_not_found", message: "Pick another model" }, 404), "Pick another model");
  assert.equal(formatApiError({ error: "model_not_found" }, 404), "model_not_found");
  assert.equal(formatApiError({ error: "unavailable", message: "working memory unavailable" }, 503), "working memory unavailable");
  assert.equal(formatApiError({ error: "unavailable" }, 503), "unavailable");
});

test("a text refusal is quoted; a proxy page, a long log or nothing uses the caller's words", async () => {
  const message = async (body: string | null) => (await apiError(new Response(body, { status: 502 }), "Save failed")).message;
  assert.equal(await message("db down"), "db down");
  for (const body of ["<html>Bad gateway</html>", "x".repeat(400), "", null]) {
    assert.equal(await message(body), "Save failed (502)");
  }
});

test("a success that was cut off or isn't JSON throws instead of reading as an empty object", async () => {
  const dropped = new TypeError("network error");
  let sent = false;
  const cutOff = new Response(new ReadableStream({
    pull(controller) {
      if (sent) return controller.error(dropped);
      sent = true;
      controller.enqueue(new TextEncoder().encode('{"sessions":['));
    },
  }));
  await assert.rejects(readJson(cutOff), (e: unknown) => e === dropped);
  await assert.rejects(readJson(new Response("<html>Sign in</html>"), "Load failed"),
    (e: unknown) => e instanceof ApiError && e.message === "Load failed (200)");
  assert.deepEqual(await readJson(new Response("")), {});
  assert.deepEqual(await readJson(Response.json({ ok: true })), { ok: true });
});

test("only a JSON text body is labelled as JSON",async (t) => {
  const sent: (string | null)[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    sent.push(new Headers(init.headers).get("Content-Type"));
    return new Response(null, { status: 204 });
  });
  assert.deepEqual(await requestJson("/api/x"), {});
  await requestJson("/api/x", { method: "POST", body: new FormData() });
  await requestJson("/api/x", { method: "POST", body: "{}" });
  await requestJson("/api/x", { method: "POST", body: "a,b", headers: { "Content-Type": "text/csv" } });
  assert.deepEqual(sent, [null, null, "application/json", "text/csv"]);
});
