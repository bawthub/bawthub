import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyTenantSeed,
  createFirstBot,
  createInitialAdmin,
  createOrResumeFirstBot,
  firstBotMayExist,
  SetupRequestError,
  getAgentRuntime,
  getFirstBotDefaults,
  getSignInPosture,
  getVoiceStatus,
  providerRoutes,
  selectAddedEndpoint,
  slugify,
} from "./api";
import type { ModelAccessPath, ModelEndpointRow } from "../tools/api-types";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const FIRST_BOT = {
  endpointId: 42,
  slug: "helper",
  name: "Helper",
  systemPrompt: "You are helpful.",
  exposure: "private" as const,
  domains: ["tenant.example.com"],
  voiceEnabled: false,
};

test("creates the first administrator through the canonical profile endpoint", async () => {
  const calls: Array<[RequestInfo | URL, RequestInit | undefined]> = [];
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push([input, init]);
    return jsonResponse({ entity_id: "operator" });
  };

  await createInitialAdmin({ entityId: " Operator ", displayName: "Operator", email: "operator@example.com" }, fetcher as typeof fetch);

  assert.equal(calls[0]?.[0], "/api/chat/proxy/v1/profiles/user/operator");
  assert.equal(calls[0]?.[1]?.method, "PATCH");
  assert.deepEqual(JSON.parse(String(calls[0]?.[1]?.body)), { display_name: "Operator", email: "operator@example.com" });
});

test("rejects an invalid administrator ID before fetching", async () => {
  let called = false;
  const fetcher = async () => {
    called = true;
    return jsonResponse({});
  };

  await assert.rejects(
    () => createInitialAdmin({ entityId: "bad id", displayName: "Operator" }, fetcher as typeof fetch),
    /Administrator ID/,
  );
  assert.equal(called, false);
});

test("loads first-agent defaults from the setup route", async () => {
  const calls: Array<RequestInfo | URL> = [];
  const fetcher = async (input: RequestInfo | URL) => {
    calls.push(input);
    return jsonResponse({ default_system_prompt: "You are helpful.", bot_type: "agent", agent_backend: "claude-code" });
  };
  const defaults = await getFirstBotDefaults(fetcher as typeof fetch);
  assert.equal(calls[0], "/api/chat/proxy/v1/setup/first-bot");
  assert.equal(defaults.default_system_prompt, "You are helpful.");
  await assert.rejects(
    () => getFirstBotDefaults((async () => jsonResponse({ detail: "down" }, 502)) as typeof fetch),
    /down/,
  );
});

function accessPath(key: string, connection: ModelAccessPath["connection"]): ModelAccessPath {
  return {
    id: 1,
    key,
    vendor: "x",
    protocol: "responses",
    base_url: null,
    auth_mechanism: "oauth",
    engine_kind: null,
    system_prompt_overrides: {},
    connection,
  };
}

test("groups admin access paths by the credential that owns them", () => {
  const codex = { provider_id: "codex", label: "ChatGPT", state: "ok", detail: null, connected: true };
  const xai = { provider_id: "xai", label: "xAI", state: "unconfigured", detail: "No API key", connected: false };
  const routes = providerRoutes([
    accessPath("openai-oauth", codex),
    accessPath("ollama-local", null),
    accessPath("xai-responses", xai),
    accessPath("openai-codex", codex),
    accessPath("legacy", undefined),
  ]);
  assert.deepEqual(routes, [
    { providerId: "codex", label: "ChatGPT", state: "ok", detail: null, connected: true, accessPaths: ["openai-oauth", "openai-codex"] },
    { providerId: "xai", label: "xAI", state: "unconfigured", detail: "No API key", connected: false, accessPaths: ["xai-responses"] },
  ]);
});

test("creates the first bot with its chosen avatar and color", async () => {
  let body: Record<string, unknown> = {};
  const fetcher = async (_url: RequestInfo | URL, init?: RequestInit) => {
    body = JSON.parse(String(init?.body));
    return jsonResponse({ ok: true });
  };
  await createFirstBot({ ...FIRST_BOT, avatar: "🦊", color: "amber" }, fetcher as typeof fetch);
  assert.equal(body.avatar, "🦊");
  assert.equal(body.color, "amber");
});

test("retry matches saved identity rather than reporting an unsaved avatar", async () => {
  const input = { ...FIRST_BOT, avatar: "🦊", color: "amber" };
  const { fetcher } = existingBotBackend({ ...SAVED_PROFILE, avatar: "🦊", color: "amber" });
  assert.deepEqual(await createOrResumeFirstBot(input, "helper", fetcher), { resumed: true });
  const changed = existingBotBackend({ ...SAVED_PROFILE, avatar: "🤖", color: "amber" });
  await assert.rejects(() => createOrResumeFirstBot(input, "helper", changed.fetcher), /different settings/);
});

test("creates the first bot through the setup route", async () => {
  const calls: Array<[RequestInfo | URL, RequestInit | undefined]> = [];
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push([input, init]);
    return jsonResponse({ ok: true, bot: { slug: "helper" }, preferences: {} });
  };

  const result = await createFirstBot(FIRST_BOT, fetcher as typeof fetch);

  assert.equal(calls[0]?.[0], "/api/chat/proxy/v1/setup/first-bot");
  assert.equal(calls[0]?.[1]?.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[0]?.[1]?.body)), {
    endpoint_id: 42,
    slug: "helper",
    name: "Helper",
    description: "",
    system_prompt: "You are helpful.",
    exposure: "private",
    domains: ["tenant.example.com"],
    voice_enabled: false,
  });
  assert.deepEqual(result.bot, { slug: "helper" });
});

test("the wizard's first bot carries no exposure or domains", async () => {
  let body: Record<string, unknown> = {};
  const fetcher = async (_input: RequestInfo | URL, init?: RequestInit) => {
    body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return jsonResponse({ ok: true, bot: { slug: "helper" }, preferences: {} });
  };
  await createFirstBot({ ...FIRST_BOT, exposure: undefined, domains: undefined }, fetcher as typeof fetch);
  assert.equal("exposure" in body, false);
  assert.equal("domains" in body, false);
});

test("reads the sign-in posture the server enforces", async () => {
  const fetcher = async (input: RequestInfo | URL) => {
    assert.equal(input, "/api/auth/sign-in-security");
    return jsonResponse({
      sessionMode: "on",
      signInOrigin: "http://tenant.example.test:3000",
      passkey: { domain: "tenant.example.test", origins: ["http://tenant.example.test:3000"] },
      passwordEnabled: true,
    });
  };
  assert.deepEqual(await getSignInPosture(fetcher as typeof fetch), {
    sessionMode: "on",
    signInOrigin: "http://tenant.example.test:3000",
    passkeyDomain: "tenant.example.test",
    passwordEnabled: true,
  });
});

test("an older server without the sign-in report gives no posture", async () => {
  assert.equal(await getSignInPosture((async () => jsonResponse({ error: "Not found" }, 404)) as typeof fetch), null);
  assert.equal(await getSignInPosture((async () => jsonResponse({ sessionMode: "maybe" })) as typeof fetch), null);
  assert.equal(await getSignInPosture((async () => { throw new TypeError("offline"); }) as typeof fetch), null);
});

test("validates the first-bot form before fetching", async () => {
  let called = false;
  const fetcher = async () => {
    called = true;
    return jsonResponse({});
  };
  const f = fetcher as typeof fetch;

  await assert.rejects(() => createFirstBot({ ...FIRST_BOT, slug: "Bad Slug" }, f), /Bot ID/);
  await assert.rejects(() => createFirstBot({ ...FIRST_BOT, endpointId: null }, f), /Pick a model/);
  await assert.rejects(() => createFirstBot({ ...FIRST_BOT, endpointId: 0 }, f), /Pick a model/);
  await assert.rejects(() => createFirstBot({ ...FIRST_BOT, endpointId: 1.5 }, f), /Pick a model/);
  await assert.rejects(() => createFirstBot({ ...FIRST_BOT, systemPrompt: " " }, f), /System prompt/);
  assert.equal(called, false);
});

test("surfaces backend first-bot detail", async () => {
  const fetcher = async () => jsonResponse({ detail: "Model endpoint 42 cannot run an agent" }, 422);
  await assert.rejects(() => createFirstBot(FIRST_BOT, fetcher as typeof fetch), /cannot run an agent/);
});

test("applies the idempotent tenant seed and returns its report", async () => {
  const calls: Array<[RequestInfo | URL, RequestInit | undefined]> = [];
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push([input, init]);
    return jsonResponse({ ok: true, report: { access_paths: { created: ["anthropic-oauth"] } } });
  };

  const report = await applyTenantSeed(fetcher as typeof fetch);
  assert.equal(calls[0]?.[0], "/api/chat/proxy/v1/setup/seed");
  assert.equal(calls[0]?.[1]?.method, "POST");
  assert.deepEqual(report, { access_paths: { created: ["anthropic-oauth"] } });
});

test("surfaces tenant seed failures", async () => {
  const fetcher = async () => jsonResponse({ detail: "catalog schema failed" }, 500);
  await assert.rejects(() => applyTenantSeed(fetcher as typeof fetch), /catalog schema failed/);
});

test("slugify produces a valid bot id from a display name", () => {
  assert.equal(slugify("  My Helper Bot! "), "my-helper-bot");
  assert.equal(slugify("Nova"), "nova");
});

test("agent runtime passes the route's verdict through", async () => {
  const calls: Array<RequestInfo | URL> = [];
  const fetcher = async (input: RequestInfo | URL) => {
    calls.push(input);
    return jsonResponse({ ready: false, backend: "claude-code", instance: null, detail: "Redis is not configured" });
  };
  const runtime = await getAgentRuntime(fetcher as typeof fetch);
  assert.equal(calls[0], "/api/chat/proxy/v1/setup/agent-runtime");
  assert.deepEqual(runtime, { ready: false, backend: "claude-code", instance: null, detail: "Redis is not configured" });
});

test("agent runtime fails closed on an error or malformed reply", async () => {
  const down = await getAgentRuntime((async () => jsonResponse({ detail: "upstream down" }, 502)) as typeof fetch);
  assert.equal(down.ready, false);
  assert.equal(down.detail, "upstream down");
  const odd = await getAgentRuntime((async () => jsonResponse({ ready: "yes" })) as typeof fetch);
  assert.equal(odd.ready, false);
});

test("voice status reports whether microphone transcription is up", async () => {
  const fetcher = (sttUp: unknown) =>
    (async (url: string) =>
      url === "/api/v1/health"
        ? jsonResponse({ stt_up: sttUp })
        : jsonResponse({ default_provider: "pocket", providers: [{ name: "pocket", healthy: true, configured: true }] })) as typeof fetch;
  assert.equal((await getVoiceStatus(fetcher(true))).microphone, true);
  assert.equal((await getVoiceStatus(fetcher(false))).microphone, false);
  assert.equal((await getVoiceStatus(fetcher("yes"))).microphone, null);
});

test("voice status reports what the installer set up", async () => {
  const providers = (body: unknown) => (async () => jsonResponse(body)) as typeof fetch;
  assert.deepEqual(
    await getVoiceStatus(providers({ default_provider: "pocket", providers: [{ name: "pocket", healthy: true, configured: true }] })),
    { mode: "pocket", degraded: false, microphone: null },
  );
  assert.deepEqual(
    await getVoiceStatus(providers({ default_provider: "pocket", providers: [{ name: "pocket", healthy: false, configured: true }] })),
    { mode: "pocket", degraded: true, microphone: null },
  );
  const pocket = { name: "pocket", healthy: true, configured: true };
  assert.deepEqual(
    await getVoiceStatus(providers({ default_provider: "pocket", providers: [pocket, { name: "moshi", healthy: true, configured: true }] })),
    { mode: "pocket", degraded: false, microphone: null, moshi: "ready" },
  );
  assert.deepEqual(
    await getVoiceStatus(providers({ default_provider: "pocket", providers: [pocket, { name: "moshi", healthy: false, configured: true }] })),
    { mode: "pocket", degraded: false, microphone: null, moshi: "starting" },
  );
  // CPU install: Moshi points at the unavailable placeholder, so it isn't installed.
  assert.deepEqual(
    await getVoiceStatus(providers({ default_provider: "pocket", providers: [pocket, { name: "moshi", healthy: false, configured: false }] })),
    { mode: "pocket", degraded: false, microphone: null },
  );
  assert.deepEqual(
    await getVoiceStatus(providers({ default_provider: "moshi", providers: [{ name: "moshi", healthy: true, configured: true }] })),
    { mode: "external", degraded: false, microphone: null },
  );
  assert.deepEqual(await getVoiceStatus((async () => jsonResponse({}, 404)) as typeof fetch), { mode: "off", degraded: false });
  assert.deepEqual(
    await getVoiceStatus((async () => jsonResponse({ error: "Voice backend not configured" }, 503)) as typeof fetch),
    { mode: "off", degraded: false },
  );
});

test("a transient voice backend failure is unknown, not off", async () => {
  assert.deepEqual(await getVoiceStatus((async () => jsonResponse({}, 502)) as typeof fetch), { mode: "unknown", degraded: true });
  assert.deepEqual(
    await getVoiceStatus((async () => jsonResponse({ error: "Voice backend unavailable" }, 503)) as typeof fetch),
    { mode: "unknown", degraded: true },
  );
  const offline = (async () => {
    throw new TypeError("fetch failed");
  }) as typeof fetch;
  assert.deepEqual(await getVoiceStatus(offline), { mode: "unknown", degraded: true });
});

test("first-bot failures before the write never mark the bot as possibly saved", () => {
  assert.equal(firstBotMayExist(new SetupRequestError("Agent runtime not ready: no consumer", 503)), false);
  assert.equal(firstBotMayExist(new SetupRequestError("Bot 'helper' already exists", 409)), false);
  assert.equal(firstBotMayExist(new SetupRequestError("Model endpoint 42 cannot run an agent", 422)), false);
  assert.equal(firstBotMayExist(new SetupRequestError("bad domain", 400)), false);
  assert.equal(firstBotMayExist(new Error("Pick a model for the agent")), false);
  // After the bot row: preferences store down, server error, or a lost response.
  assert.equal(firstBotMayExist(new SetupRequestError("Runtime settings DB unavailable", 503)), true);
  assert.equal(firstBotMayExist(new SetupRequestError("First bot setup failed", 500)), true);
  assert.equal(firstBotMayExist(new TypeError("Failed to fetch")), true);
});

test("first-bot create sends explicit consent or refusal without naming a user", async () => {
  for (const guideMe of [true, false, undefined]) {
    await createFirstBot({ ...FIRST_BOT, guideMe }, (async (_input, init) => {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.guide_me, guideMe);
      assert.equal(Object.hasOwn(body, "guide_me"), guideMe !== undefined);
      assert.equal(Object.hasOwn(body, "user_id"), false);
      return jsonResponse({ ok: true, bot: {}, preferences: {} });
    }) as typeof fetch);
  }
});

test("createFirstBot reports the HTTP status", async () => {
  const fetcher = async () => jsonResponse({ detail: "Runtime settings DB unavailable" }, 503);
  await assert.rejects(
    () => createFirstBot(FIRST_BOT, fetcher as typeof fetch),
    (error: unknown) => error instanceof SetupRequestError && error.status === 503,
  );
});

/** The profile an earlier attempt saved for FIRST_BOT (what llm-bawt stores). */
const SAVED_PROFILE = {
  slug: "helper",
  name: "Helper",
  description: "",
  system_prompt: "You are helpful.",
  endpoint_id: 42,
  harness: "claude-code",
};

/**
 * A backend where the bot already exists: create answers 409, the profile
 * route answers with `saved` (or 404 when null), the seed records preferences.
 */
function existingBotBackend(saved: Record<string, unknown> | null, seed = () => jsonResponse({ ok: true, report: {}, preferences: {} })) {
  const calls: Array<[string, RequestInit | undefined]> = [];
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push([url, init]);
    if (url.endsWith("/setup/first-bot")) return jsonResponse({ detail: "Bot 'helper' already exists" }, 409);
    if (url.endsWith("/bots/helper/profile")) return saved ? jsonResponse(saved) : jsonResponse({ detail: "not found" }, 404);
    if (url.endsWith("/setup/seed")) return seed();
    throw new Error(`unexpected ${url}`);
  };
  return { calls, fetcher: fetcher as typeof fetch };
}

test("a 409 for the pending slug resumes and re-applies preferences", async () => {
  const { calls, fetcher } = existingBotBackend(SAVED_PROFILE);

  const outcome = await createOrResumeFirstBot({ ...FIRST_BOT, slug: " Helper " }, "helper", fetcher);

  assert.deepEqual(outcome, { resumed: true });
  assert.equal(calls[1]?.[0], "/api/chat/proxy/v1/bots/helper/profile");
  assert.equal(calls[2]?.[0], "/api/chat/proxy/v1/setup/seed");
  assert.equal(calls[2]?.[1]?.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[2]?.[1]?.body)), {
    exposure: "private",
    domains: ["tenant.example.com"],
    voice_enabled: false,
  });
});

test("a 409 without a matching pending slug is a real conflict", async () => {
  const calls: string[] = [];
  const fetcher = async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return String(input).endsWith("/first-bot")
      ? jsonResponse({ detail: "Bot 'helper' already exists" }, 409)
      : jsonResponse({ ok: true, report: {}, preferences: {} });
  };
  const f = fetcher as typeof fetch;
  await assert.rejects(() => createOrResumeFirstBot(FIRST_BOT, null, f), /already exists/);
  await assert.rejects(() => createOrResumeFirstBot(FIRST_BOT, "other", f), /already exists/);
  // Never falls through to the preferences write.
  assert.deepEqual(calls, ["/api/chat/proxy/v1/setup/first-bot", "/api/chat/proxy/v1/setup/first-bot"]);
});

test("a fresh create does not touch preferences separately", async () => {
  const calls: string[] = [];
  const fetcher = async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return jsonResponse({ ok: true, bot: { slug: "helper" }, preferences: {} });
  };
  assert.deepEqual(await createOrResumeFirstBot(FIRST_BOT, "helper", fetcher as typeof fetch), { resumed: false });
  assert.deepEqual(calls, ["/api/chat/proxy/v1/setup/first-bot"]);
});

test("resume surfaces a preferences failure", async () => {
  const { fetcher } = existingBotBackend(SAVED_PROFILE, () => jsonResponse({ detail: "Runtime settings DB unavailable" }, 503));
  await assert.rejects(() => createOrResumeFirstBot(FIRST_BOT, "helper", fetcher), /Runtime settings DB unavailable/);
});

test("resume refuses when the form was revised after the bot was saved", async () => {
  const revisions: Array<Partial<typeof FIRST_BOT> & { description?: string }> = [
    { endpointId: 43 },
    { name: "Helper Two" },
    { description: "Now with a description" },
    { systemPrompt: "You are terse." },
  ];
  for (const revision of revisions) {
    const { calls, fetcher } = existingBotBackend(SAVED_PROFILE);
    await assert.rejects(
      () => createOrResumeFirstBot({ ...FIRST_BOT, ...revision }, "helper", fetcher),
      (error: unknown) =>
        error instanceof SetupRequestError && error.status === 409 && /different settings/.test(error.message),
      JSON.stringify(revision),
    );
    // Preferences are never recorded for a bot that doesn't match the submission.
    assert.ok(!calls.some(([url]) => url.endsWith("/setup/seed")), JSON.stringify(revision));
  }
});

test("resume rethrows the conflict when the saved bot can't be found", async () => {
  const { calls, fetcher } = existingBotBackend(null);
  await assert.rejects(() => createOrResumeFirstBot(FIRST_BOT, "helper", fetcher), /already exists/);
  assert.ok(!calls.some(([url]) => url.endsWith("/setup/seed")));
});

test("the wizard selects the route it just created, not the first listed", () => {
  // A model with an older API-key route (7) and the new subscription route (9).
  const listed = [
    { id: 7, model_key: "opus", harness: "claude-code" },
    { id: 9, model_key: "opus", harness: "claude-code" },
  ];
  assert.deepEqual(selectAddedEndpoint(9, listed, "claude-code"), {
    kind: "selected",
    selection: { harness: "claude-code", endpointId: 9, modelKey: "opus" },
  });
});

test("the wizard takes the harness the server stamped on the row", () => {
  // A non-Anthropic route the claude-code runtime reaches through its proxy.
  const listed = [{ id: 11, model_key: "gpt-5", harness: "claude-proxy" }];
  assert.deepEqual(selectAddedEndpoint(11, listed, "claude-code"), {
    kind: "selected",
    selection: { harness: "claude-proxy", endpointId: 11, modelKey: "gpt-5" },
  });
  // An older server without the field falls back to the runtime's harness.
  assert.deepEqual(selectAddedEndpoint(11, [{ id: 11, model_key: "gpt-5" }], "claude-code"), {
    kind: "selected",
    selection: { harness: "claude-code", endpointId: 11, modelKey: "gpt-5" },
  });
});

test("the wizard takes the model key from the list row, not the raw PUT row", () => {
  // Exactly what PUT /v1/models/catalog/endpoints/{model}/{access} returns (RETURNING *).
  const created: ModelEndpointRow = {
    id: 9,
    model_id: 3,
    access_path_id: 2,
    upstream_model_id: "claude-opus-5",
    serving_config: {},
    context_window_override: null,
    tool_support_override: null,
    pricing: null,
  };
  assert.equal("model_key" in created, false);
  const result = selectAddedEndpoint(created.id, [{ id: 9, model_key: "opus", harness: "claude-code" }], "claude-code");
  assert.equal(result.kind === "selected" && result.selection.modelKey, "opus");
});

test("the wizard refuses a route the server marks ineligible, with its reason", () => {
  const listed = [
    {
      id: 5,
      model_key: "opus",
      harness: "claude-code",
      eligibility: { eligible: false, state: "unconfigured", reason: "Anthropic API key is not connected." },
    },
  ];
  assert.deepEqual(selectAddedEndpoint(5, listed, "claude-code"), {
    kind: "refused",
    reason: "Anthropic API key is not connected.",
  });
});

test("the wizard selects nothing when the runtime can't run the new route", () => {
  assert.deepEqual(selectAddedEndpoint(5, [{ id: 7, model_key: "opus" }], "claude-code"), { kind: "unavailable" });
});
