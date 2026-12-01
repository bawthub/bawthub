import assert from "node:assert/strict";
import test from "node:test";

import {
  buildDispatchUrl,
  DISPATCH_URL_OVERRIDE_KEY,
  normalizeDispatchOrigin,
  resolveDispatchOrigin,
} from "./dispatchOrigin";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("normalizeDispatchOrigin accepts HTTP(S), trims whitespace, and removes trailing slashes", () => {
  assert.equal(
    normalizeDispatchOrigin("  https://dev.bawthub.com///  "),
    "https://dev.bawthub.com",
  );
  assert.equal(normalizeDispatchOrigin("http://example.test/"), "http://example.test");
});

test("normalizeDispatchOrigin rejects unsafe or ambiguous override values", () => {
  assert.equal(normalizeDispatchOrigin(""), null);
  assert.equal(normalizeDispatchOrigin("dev.bawthub.com"), null);
  assert.equal(normalizeDispatchOrigin("ftp://dev.bawthub.com"), null);
  assert.equal(normalizeDispatchOrigin("https://user:fixture-user@dispatch.example.test"), null);
  assert.equal(normalizeDispatchOrigin("https://dev.bawthub.com?x=1"), null);
  assert.equal(normalizeDispatchOrigin("https://dev.bawthub.com#fragment"), null);
  assert.equal(normalizeDispatchOrigin("https://dev.bawthub.com/base"), null);
});

test("resolveDispatchOrigin uses the configured global override", async () => {
  const origin = await resolveDispatchOrigin({
    llmUrl: "http://app:8642",
    fallbackOrigin: "https://app.bawthub.com",
    fetchImpl: async (input) => {
      assert.equal(String(input), "http://app:8642/v1/settings?scope_type=global");
      return jsonResponse({
        settings: [{ key: DISPATCH_URL_OVERRIDE_KEY, value: "https://dev.bawthub.com/" }],
      });
    },
  });

  assert.equal(origin, "https://dev.bawthub.com");
});

test("resolveDispatchOrigin preserves current fallback when override is unset, blank, or invalid", async () => {
  const payloads = [
    { settings: [] },
    ...["", "not-a-url", null, 42].map((value) => ({
      settings: [{ key: DISPATCH_URL_OVERRIDE_KEY, value }],
    })),
  ];

  for (const payload of payloads) {
    const origin = await resolveDispatchOrigin({
      llmUrl: "http://app:8642",
      fallbackOrigin: "https://app.bawthub.com/",
      fetchImpl: async () => jsonResponse(payload),
    });
    assert.equal(origin, "https://app.bawthub.com");
  }
});

test("resolveDispatchOrigin preserves current fallback when settings cannot be read", async () => {
  const unavailable = await resolveDispatchOrigin({
    llmUrl: "http://app:8642",
    fallbackOrigin: "https://app.bawthub.com",
    fetchImpl: async () => jsonResponse({ error: "down" }, 503),
  });
  assert.equal(unavailable, "https://app.bawthub.com");

  const failed = await resolveDispatchOrigin({
    llmUrl: "http://app:8642",
    fallbackOrigin: "https://app.bawthub.com",
    fetchImpl: async () => {
      throw new Error("ECONNREFUSED");
    },
  });
  assert.equal(failed, "https://app.bawthub.com");
});

test("buildDispatchUrl safely joins normalized origins and paths", () => {
  assert.equal(
    buildDispatchUrl("https://dev.bawthub.com/", "/api/tasks/tasks/abc"),
    "https://dev.bawthub.com/api/tasks/tasks/abc",
  );
});
