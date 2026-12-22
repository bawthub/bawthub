import assert from "node:assert/strict";
import test from "node:test";
import { accessLaneKind, accessLaneKindText, accessLaneLabel, botRouteSummary, isProviderExpanded, loadProviderExpansion, prioritizePopulatedProviders, providersWithPendingLogin, routeLabel, saveProviderExpansion } from "./modelCatalogPresentation";

test("only a provider whose browser-login account has a pending attempt is reopened", () => {
  const accounts: Record<string, { id: string; auth_methods: string[] }[]> = {
    openai: [{ id: "openai-chatgpt", auth_methods: ["browser_oauth"] }],
    anthropic: [{ id: "claude-key", auth_methods: ["api_key"] }],
    xai: [],
  };
  const pending = new Set(["openai-chatgpt", "claude-key"]);
  const keys = ["anthropic", "openai", "xai"];
  assert.deepEqual(providersWithPendingLogin(keys, (key) => accounts[key] ?? [], (id) => pending.has(id)), ["openai"]);
  assert.deepEqual(providersWithPendingLogin(keys, (key) => accounts[key] ?? [], () => false), []);
});

const populated = { key: "openai", models: [{ key: "model" }] };
const empty = { key: "custom", models: [] };

test("providers with models open to show their accounts; empty providers stay collapsed", () => {
  assert.equal(isProviderExpanded(populated, {}), true);
  assert.equal(isProviderExpanded(empty, {}), false);
});

test("explicit collapse and expand choices survive refreshed provider objects", () => {
  const overrides = { openai: false, custom: true, local: true };
  assert.equal(isProviderExpanded({ ...populated }, overrides), false);
  assert.equal(isProviderExpanded({ ...empty }, overrides), true);
  assert.equal(isProviderExpanded({ ...populated, key: "local" }, overrides), true);
});

const lane = (key: string, extra: Record<string, unknown> = {}) => ({ key, vendor: "acme", protocol: "chat-completions", auth_mechanism: "api-key", engine_kind: null, ...extra });

test("lanes name each access as it is: API key, account, named path or engine", () => {
  const api = lane("acme-api", { billing_mode: "metered" });
  const sub = lane("acme-oauth", { auth_mechanism: "oauth" });
  const sub2 = lane("acme-oauth-2", { auth_mechanism: "oauth" });
  const accounts: Record<string, string> = { "acme-oauth": "Claude", "acme-oauth-2": "Claude account 2" };
  const all = [api, sub, sub2];
  assert.deepEqual(all.map((a) => accessLaneLabel(a, all, (k) => accounts[k])), ["API key", "Claude", "Claude account 2"]);
  assert.equal(accessLaneLabel(lane("openai-oauth", { auth_mechanism: "oauth" }), []), "Codex subscription");
  assert.equal(accessLaneLabel(lane("local-ollama", { engine_kind: "ollama", auth_mechanism: "none" }), []), "Ollama");
  assert.deepEqual(all.map(accessLaneKindText), ["Pay per use", "Subscription", "Subscription"]);
  assert.equal(accessLaneKind(lane("local-x", { engine_kind: "vllm" })), "local");
});

test("two lanes that would read the same gain the API they speak, then the key", () => {
  const chat = lane("acme-chat");
  const responses = lane("acme-responses", { protocol: "responses" });
  assert.deepEqual([chat, responses].map((a) => accessLaneLabel(a, [chat, responses])), ["API key · Chat API", "API key · Responses API"]);
  const twin = lane("acme-chat-2");
  assert.deepEqual([chat, twin].map((a) => accessLaneLabel(a, [chat, twin])), ["API key · Chat API · acme-chat", "API key · Chat API · acme-chat-2"]);
  const subA = lane("acme-oauth", { auth_mechanism: "oauth" });
  const subB = lane("acme-oauth-b", { auth_mechanism: "oauth" });
  assert.equal(accessLaneLabel(subA, [subA, subB]), "Subscription · acme-oauth");
});

test("remembered expansion round-trips and ignores bad storage", () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  saveProviderExpansion(storage, { openai: true, xai: false });
  assert.deepEqual(loadProviderExpansion(storage), { openai: true, xai: false });
  store.set("bawthub.models.providerExpansion", "{not json");
  assert.deepEqual(loadProviderExpansion(storage), {});
  store.set("bawthub.models.providerExpansion", JSON.stringify({ openai: "yes", xai: true }));
  assert.deepEqual(loadProviderExpansion(storage), { xai: true });
  assert.deepEqual(loadProviderExpansion(null), {});
});

test("populated providers come first, with alphabetical ordering inside both tiers", () => {
  const providers = [empty, populated, { ...empty, key: "kimi" }, { ...populated, key: "anthropic" }];
  const result = prioritizePopulatedProviders(providers, (a, b) => a.key.localeCompare(b.key));
  assert.deepEqual(result.map((provider) => provider.key), ["anthropic", "openai", "custom", "kimi"]);
  assert.equal(providers[0], empty, "sorting must not mutate the input");
});

const route = (auth_mechanism: string, protocol = "anthropic-messages", engine_kind: string | null = null) =>
  ({ access_vendor: "anthropic", protocol, auth_mechanism, engine_kind });

test("OAuth siblings distinguish accounts even while loading or when names coincide", () => {
  const first = { ...route("oauth"), access_path_key: "anthropic-oauth" };
  const second = { ...first, access_path_key: "anthropic-oauth-2" };
  for (const accountLabel of [undefined, "Shared"]) {
    const pair = [first, second].map(item => ({ ...item, accountLabel }));
    assert.notEqual(routeLabel(pair[0], pair).label, routeLabel(pair[1], pair).label);
  }
  const routes = [{ ...first, accountLabel: "one@example.com" }, { ...second, accountLabel: "Work" }, route("api-key")];
  assert.deepEqual(routes.map(item => routeLabel(item, routes).label), ["one@example.com", "Work", "API key"]);
});

test("app-authorized ChatGPT and Codex routes stay visibly distinct", () => {
  const app = { ...route("oauth", "responses"), access_vendor: "openai", access_path_key: "openai-chatgpt-app" };
  const codex = { ...app, access_path_key: "openai-oauth" };
  assert.deepEqual(routeLabel(app, [app, codex]), { label: "ChatGPT app", metered: false });
  assert.deepEqual(routeLabel(codex, [app, codex]), { label: "Codex subscription", metered: false });
});

test("routes that differ by credential are named by what pays for them", () => {
  const api = route("api-key");
  const sub = route("oauth");
  assert.deepEqual(routeLabel(api, [api, sub]), { label: "API key", metered: true });
  assert.deepEqual(routeLabel(sub, [api, sub]), { label: "Subscription", metered: false });
});

test("routes sharing a credential fall back to the access-path qualifier", () => {
  const chat = route("api-key", "chat-completions");
  const responses = route("api-key", "responses");
  assert.deepEqual(routeLabel(chat, [chat, responses]), { label: "Chat API", metered: false });
  assert.deepEqual(routeLabel(responses, [chat, responses]), { label: "Responses API", metered: false });
  const ollama = route("none", "chat-completions", "ollama");
  assert.equal(routeLabel(ollama, [ollama, route("none")]).label, "Ollama");
});

test("only an API key beside a subscription is flagged as metered", () => {
  const chat = route("api-key", "chat-completions");
  const responses = route("api-key", "responses");
  assert.equal(routeLabel(chat, [chat, responses]).metered, false);
});

test("a label that repeats across vendors gains the vendor", () => {
  const direct = route("api-key");
  const relay = { ...route("api-key"), access_vendor: "openrouter" };
  const sub = route("oauth");
  const siblings = [direct, relay, sub];
  assert.deepEqual(routeLabel(direct, siblings), { label: "API key · Anthropic", metered: true });
  assert.deepEqual(routeLabel(relay, siblings), { label: "API key · OpenRouter", metered: true });
  assert.deepEqual(routeLabel(sub, siblings), { label: "Subscription", metered: false });
});

test("bot routes read as the program plus what pays for the call", () => {
  const route = (access_vendor: string, auth_mechanism: string, access_path_key = "", engine_kind: string | null = null) =>
    ({ access_vendor, auth_mechanism, access_path_key, engine_kind, protocol: "chat-completions" });
  assert.deepEqual(botRouteSummary({ harness: "codex" }, route("openai", "oauth", "openai-oauth")), { label: "Codex subscription", metered: false });
  assert.deepEqual(botRouteSummary({ harness: "chat" }, route("openai", "oauth", "openai-chatgpt-app")), { label: "Chat · ChatGPT app sign-in", metered: false });
  assert.deepEqual(botRouteSummary({ harness: "claude-code" }, route("anthropic", "oauth", "anthropic-oauth")), { label: "Claude Code · Anthropic subscription", metered: false });
  assert.deepEqual(botRouteSummary({ harness: "claude-proxy" }, route("openrouter", "api-key"), "metered"), { label: "Claude Code · OpenRouter API key", metered: true });
  // Billing comes from the access path, not the auth mechanism.
  assert.deepEqual(botRouteSummary({ harness: "chat" }, route("kimi", "api-key", "kimi-coding-chat"), "subscription"), { label: "Chat · Kimi For Coding plan key", metered: false });
  assert.deepEqual(botRouteSummary({ harness: "chat" }, route("zai", "api-key"), "unknown"), { label: "Chat · z.ai API key", metered: false });
  assert.deepEqual(botRouteSummary({ harness: "chat" }, route("xai", "api-key")), { label: "Chat · xAI API key", metered: false });
  assert.deepEqual(botRouteSummary({ harness: null }, route("local", "none", "local-ollama", "ollama")), { label: "Chat · Ollama (local)", metered: false });
  assert.deepEqual(botRouteSummary({ harness: null, agent_backend: "codex" }, null), { label: "Codex", metered: false });
});

test("TASK-3103: a Claude route names its subscription account", async () => {
  const { claudeAccountLabel } = await import("../providers/useProviders");
  const providers = [
    { id: "claude", label: "Claude", connection: { account: "first@example.com" } },
    { id: "claude-2", label: "Claude account 2", connection: { account: "3f2a9c1e-1b2c-4d5e-8f90-123456789abc" } },
  ] as never;
  assert.equal(claudeAccountLabel("anthropic-oauth", providers), "first@example.com");
  assert.equal(claudeAccountLabel("anthropic-oauth-2", providers), "Claude account 2");
  // A plan tier ("max") is shared by every account, so the label wins.
  assert.equal(claudeAccountLabel("anthropic-oauth",
    [{ id: "claude", label: "Claude", connection: { account: "max" } }] as never), "Claude");
  assert.equal(claudeAccountLabel("anthropic-oauth-3", providers), undefined);
  assert.equal(claudeAccountLabel("openrouter", providers), undefined);
  const route = { access_vendor: "anthropic", auth_mechanism: "oauth", access_path_key: "anthropic-oauth-2" } as never;
  assert.equal(botRouteSummary({ harness: "claude-code" }, route, "subscription", "Claude account 2").label,
    "Claude Code · Anthropic subscription · Claude account 2");
});
