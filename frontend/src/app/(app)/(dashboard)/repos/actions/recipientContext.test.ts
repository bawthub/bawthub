import assert from "node:assert/strict";
import test from "node:test";
import { fetchRecipientContext, recipientContextText, type RecipientContext } from "./recipientContext";

const data: RecipientContext = {
  bot_id: "fixture-agent", user_id: "fixture-user", session_id: "current-session", state: "healthy",
  resident_prompt_tokens: 125000, effective_ceiling_tokens: 1000000, remaining_tokens: 875000,
  usage_ratio: 0.125, usage_observed_at: "2026-09-29T01:00:00Z",
};

test("context request uses selected bot, frozen user, no cache and abort signal", async () => {
  const controller = new AbortController();
  const request: typeof fetch = async (url, init) => {
    const parsed = new URL(String(url), "https://fixture.invalid");
    assert.equal(parsed.pathname, "/api/chat/proxy/v1/agent-context/health");
    assert.equal(parsed.searchParams.get("bot_id"), data.bot_id);
    assert.equal(parsed.searchParams.get("user"), data.user_id);
    assert.equal(init?.cache, "no-store");
    assert.equal(init?.signal, controller.signal);
    return Response.json(data);
  };
  assert.deepEqual(await fetchRecipientContext(data.bot_id, data.user_id, controller.signal, request), data);
});

test("reported usage includes limit, percentage, and remaining tokens", () => {
  assert.deepEqual(recipientContextText(data), {
    usage: "125k / 1.00M tokens · 13% used", detail: "875k tokens remaining",
  });
});

test("unknown usage never becomes a fabricated zero percent", () => {
  const text = recipientContextText({ ...data, state: "unknown", resident_prompt_tokens: null, usage_ratio: null, remaining_tokens: null });
  assert.equal(text.usage, "Usage not reported");
  assert.equal(text.detail, "1.00M token limit");
});

test("missing conversation does not show previous usage", () => {
  assert.equal(recipientContextText({ ...data, session_id: null }).usage, "No active conversation");
});

test("unknown limit does not invent headroom", () => {
  assert.deepEqual(recipientContextText({ ...data, effective_ceiling_tokens: null, remaining_tokens: null, usage_ratio: null }), {
    usage: "125k tokens", detail: "Context limit unknown",
  });
});

test("over-limit usage is not clamped to a misleading healthy value", () => {
  assert.match(recipientContextText({ ...data, resident_prompt_tokens: 1100000, usage_ratio: 1.1, remaining_tokens: 0 }).usage, /110% used/);
});

for (const [name, payload] of [
  ["wrong recipient", { ...data, bot_id: "different" }],
  ["wrong user", { ...data, user_id: "different" }],
  ["negative usage", { ...data, resident_prompt_tokens: -1 }],
  ["missing fields", {}],
  ["null response", null],
] as const) {
  test(`${name} is unavailable rather than plausible-looking context`, async () => {
    await assert.rejects(fetchRecipientContext(data.bot_id, data.user_id, undefined, async () => Response.json(payload)), /Context unavailable/);
  });
}

test("failed endpoint cannot display stale success data", async () => {
  await assert.rejects(fetchRecipientContext(data.bot_id, data.user_id, undefined, async () => new Response("offline", { status: 503 })), /Context unavailable/);
});
