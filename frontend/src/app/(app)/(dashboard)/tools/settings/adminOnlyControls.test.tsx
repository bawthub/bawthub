import assert from "node:assert/strict";
import test, { before, mock, type TestContext } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const window = new Window({ url: "http://localhost/settings" });
for (const key of ["window", "document", "navigator", "location", "HTMLElement", "HTMLInputElement", "Element", "Node", "Event", "CustomEvent",
  "MutationObserver", "localStorage", "sessionStorage", "getComputedStyle"] as const) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === "window" ? window : window[key] });
}
Object.defineProperties(globalThis, {
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  ResizeObserver: { configurable: true, value: class { observe() {} unobserve() {} disconnect() {} } },
  EventSource: { configurable: true, value: class { addEventListener() {} removeEventListener() {} close() {} } },
});
mock.module("@/app/_components/FileTypeIcon", { defaultExport: () => null }); // loads svg files
mock.module("@/app/chat/stream/useStreamingBotIds", { namedExports: { useStreamingBotIds: () => new Set<string>() } });
let createRoot: typeof import("react-dom/client").createRoot;
let McpServersPage: typeof import("./mcp-servers/page").default;
let HelperPcsPage: typeof import("./helper-pcs/page").default;
let HostAccessPage: typeof import("./host-access/page").default;
let SearchPage: typeof import("./search/page").default;
let SecretsPage: typeof import("./secrets/page").default;
let VoicesPage: typeof import("../tts/page").default;
let MemoryPage: typeof import("../memory/page").default;
let BotsPage: typeof import("../bots/page").default;
let TagsPage: typeof import("../bot-tags/page").default;
let SkillsPage: typeof import("../skills/page").default;
let PromptsPage: typeof import("../prompts/page").default;
let TuningPage: typeof import("./tuning/page").default;
let ServicesPage: typeof import("../docker/ServiceDashboard").default;
let SystemPage: typeof import("./system/page").default;
let AutomationPage: typeof import("./automation/page").default;
let UsagePage: typeof import("./quotas/page").default;
let useAppStore: typeof import("@/lib/useAppStore").useAppStore;
let IntegrationConnections: typeof import("@/app/integrations/IntegrationConnections").default;
let IntegrationDetailPage: typeof import("@/app/integrations/IntegrationDetailPage").default;
before(async () => {
  ({ createRoot } = await import("react-dom/client"));
  ({ default: McpServersPage } = await import("./mcp-servers/page"));
  ({ default: HelperPcsPage } = await import("./helper-pcs/page"));
  ({ default: HostAccessPage } = await import("./host-access/page"));
  ({ default: SearchPage } = await import("./search/page"));
  ({ default: SecretsPage } = await import("./secrets/page"));
  ({ default: VoicesPage } = await import("../tts/page"));
  ({ default: MemoryPage } = await import("../memory/page"));
  ({ default: BotsPage } = await import("../bots/page"));
  ({ default: TagsPage } = await import("../bot-tags/page"));
  ({ default: SkillsPage } = await import("../skills/page"));
  ({ default: PromptsPage } = await import("../prompts/page"));
  ({ default: TuningPage } = await import("./tuning/page"));
  ({ default: ServicesPage } = await import("../docker/ServiceDashboard"));
  ({ default: SystemPage } = await import("./system/page"));
  ({ default: AutomationPage } = await import("./automation/page"));
  ({ default: UsagePage } = await import("./quotas/page"));
  ({ useAppStore } = await import("@/lib/useAppStore"));
  ({ default: IntegrationConnections } = await import("@/app/integrations/IntegrationConnections"));
  ({ default: IntegrationDetailPage } = await import("@/app/integrations/IntegrationDetailPage"));
});

const connection = { connected: true, account: null, status: "connected" };
const memoryStatus = { on: true, can_update: true, cannot_update_reason: null, updating: false, last_saved_at: null, off_since: null,
  waiting: { messages: 4, from_you: 2 }, first_update: null, in_mind: [], problem: null, updates: [] };
let memoryNow: Record<string, unknown> = {};
let profileNow: Record<string, unknown> = {};
/** Requests that fail, by a part of their address. */
let down: string[] = [];
const samplePlan = { provider: "sample-plan", display_name: "Sample plan", backend: null, kind: "subscription_windows", available: true, status: "ok", error: null,
  fetched_at: 1, cached: false, balance: null, balance_supported: false,
  limits: [{ id: "seven_day", label: "Weekly", used_pct: 20, resets_at: null, window: "7d", severity: "normal", active: true }] };
/** Credit the provider reports itself, before its first figure arrives. */
const sampleCredit = { ...samplePlan, provider: "sample-credit", display_name: "Sample credit", kind: "balance", limits: [], balance_supported: true, manual_balance_supported: false };
const samplePrompt = { key: "sample.prompt", title: "Sample prompt", body: "Say hello.", category: "", format: "plain_text", scope_type: "global", scope_id: "*",
  source: "db_override", required_vars: [], placeholders: [], metadata: {}, updated_at: "2026-01-01T00:00:00Z" };
const ANSWERS: [string, unknown][] = [
  ["/api/chat/bots", { data: [{ slug: "helper", name: "Helper", agent_backend: null, uses_tools: false },
    { slug: "second", name: "Second", agent_backend: null, uses_tools: false }] }],
  ["/v1/memory/companion/moments", { bot_id: "helper", moments: [], retired: [], get status() { return { ...memoryStatus, ...memoryNow }; } }],
  ["/v1/history/summaries", { bot_id: "helper", total_count: 1, summaries: [{ id: "s1", content: "Tomato notes", message_count: 12, timestamp: 1 }] }],
  ["/v1/history/summarize/preview", { bot_id: "helper", total_messages: 3, sessions: [{ session_id: "p1", message_count: 3, first_message: "Hello" }] }],
  ["/v1/integrations/mcp-servers", { servers: [{ slug: "docs", name: "Sample docs", url: "https://mcp.example.com/mcp", transport: "sse",
    auth_kind: "oauth", enabled: true, connected: true, grants: [{ scope_type: "tag", scope_id: "coder" }] }], built_in: [] }],
  ["/ops/helper-pcs", { as_of: 1, helpers: [{ id: 1, name: "Studio PC", enabled: true, suites: ["focused"], memory_limit_mb: null, system: "Sample OS", cpus: 8,
    memory_mb: 32768, answering: true, answering_since: null, running: [] }] }],
  ["/ops/host-access", { bot_key: null, hosts: [{ id: 1, label: "sample-host", host: "host.example.com", port: 22, login_user: "deploy", status: "unverified",
    passwordless_sudo: null, last_op: null, last_job_id: null, last_checked_at: null, known_host_keys: ["ssh-ed25519 AAAA"], last_result: null }] }],
  ["/api/chat/auth", { sign_in: "required", entity_id: "alice" }],
  ["bot-secrets", { secrets: [{ name: "sample-key", updated_at: "2026-01-01T00:00:00Z", expires_at: null }] }],
  ["/bot-tags", { data: [
    { slug: "coder", name: "Coder", kind: "role", description: "Writes code", capabilities: [], system: false, used_by: [{ bot: "helper", has_profile: true }] },
    { slug: "reviewer", name: "Reviewer", kind: "role", description: "", capabilities: [], system: false, used_by: [] },
  ] }],
  ["/bots/helper/ready-tools", { bot: "helper", kind: "chat", supported: true, reason: null, local_model: false, max: 10, left_out: [], changed: false,
    tools: [{ name: "web_search", title: "Web search", summary: null, sources: ["default"], on: true }] }],
  ["/bots/helper/tools", { supported: true, reason: null, servers: [], off: {}, lookup_days: 30 }],
  ["/v1/ready-tools", { max: 10, tags: {}, defaults: { chat: { tools: ["web_search"], changed: false }, claude: { tools: [], changed: false } } }],
  ["/bots/helper/profile", { slug: "helper", name: "Helper", description: "Answers questions", system_prompt: "You are Helper.", default_model: "sample-model",
    harness: "chat", endpoint_id: 1, requires_memory: true, tags: ["coder"], default_voice: "voice-1", agent_backend: null, agent_backend_config: null, uses_tools: true,
    toJSON() { return { ...this, ...profileNow, toJSON: undefined }; } }],
  ["harness=claude-code", { endpoints: [{ id: 9, model_key: "sample-backup", display_name: "Sample backup", access_path_key: "sample" }] }],
  ["/v1/narrator-model", { model: "sample-fast@anthropic-api-2", source: "haiku", why_none: null }],
  ["job=narrator", { endpoints: [{ id: 4, model_key: "sample-fast", display_name: "Sample fast", access_path_key: "anthropic-api-2", access_vendor: "anthropic" }] }],
  ["harness=background", { endpoints: [{ id: 3, model_key: "sample-model", display_name: "Sample model", access_path_key: "sample", access_vendor: "sample" }] }],
  ["/api/system/ops/services", { inventoryObservedAt: "2026-01-01T00:00:00Z", catalogFresh: true, services: [{ id: "sample.app", project: "sample", service: "app",
    instances: [{ instanceId: "0123456789abcdef", state: "running", health: null, startedAt: null, restartCount: 0 }],
    capabilities: [{ operation: "sample.restart-app", action: "restart", args: {} }] }] }],
  ["/api/system/health", { status: "ok", checkedAt: "2026-01-01T00:00:00Z", summary: { ok: 1, degraded: 0, down: 0 }, checks: [{ id: null, slug: "sample.backup",
    name: "Sample backup check", group: "Home", kind: "http", critical: false, status: "ok", reason: null, latencyMs: 4, since: null }] }],
  ["/v1/message-routing/config", { candidates: ["helper", "second"].map((bot_id) => ({ bot_id, enabled: bot_id === "helper", configurable: true, eligible: true,
    available: true, last_message_at: null, pending_routes: 0, exclusion_reasons: [] })) }],
  ["/v1/jobs", { total_count: 1, jobs: [{ id: "j1", job_type: "media_gc", bot_id: "*", enabled: true, interval_minutes: 30, last_run_at: null, next_run_at: null,
    last_status: null, last_duration_ms: null, last_error: null }] }],
  ["/v1/search/settings", { default_depth: "deep", x_mode: "asked", sort_model: "", sort_model_in_use: "sample-model@sample", providers: [
    { id: "sample", label: "Sample search", description: "", needs_key: true, paid: true, connected: true, enabled: true, working: true, last_error: null },
    { id: "x", label: "X", description: "", needs_key: true, paid: true, connected: true, enabled: true, working: null, last_error: null }] }],
  ["/v1/usage/", {}],
  ["/v1/usage", { fetched_at: 1, providers: [samplePlan, sampleCredit, { ...samplePlan, provider: "late-plan", display_name: "Late plan", status: "stale" }] }],
  ["/v1/profiles/bot/helper", { entity_type: "bot", entity_id: "helper", display_name: "Helper", avatar: "H", description: "Answers questions", summary: "A helper.",
    attributes: [{ id: 1, category: "fact", key: "tone", value: "plain", confidence: 1 }] }],
  ["/v1/skills/sources", { bundled: [], sources: [{ id: "team", label: "Team skills", kind: "git", url: "https://example.com/skills.git", ref: null, subdir: null,
    builtin: false, active_revision: "aaaaaaaaa", previous_revision: "bbbbbbbbb", latest_revision: null, update_available: false, last_error: null, skills: ["alpha"], shadowed: [] }] }],
  ["/v1/skills/assignments", { data: [{ scope_type: "tag", scope_id: "coder", skill_ref: "alpha", mode: "inject", position: 0, updated_by: null }] }],
  ["/v1/skills/bots/helper", { slug: "helper", locked: false, harness: "chat", bundle: null, caps: { per_skill: 1000, total: 10000 }, tags: ["coder"],
    capabilities: { harness: "chat", supported: true, injection: "persistent", listing: "allow_list", reinject_on_resume: "yes" }, injected_tokens: 100,
    catalog_unreadable: false, manifest: null, entries: [{ ref: "alpha", mode: "inject", origin: "tag:coder", position: 0, source: "team", applied: true,
      reason: null, tokens: 100, content_sha: null }] }],
  ["/v1/skills/bots", { caps: { per_skill: 1000, total: 10000 }, tags_available: true, bots: [] }],
  ["/v1/skills/catalog", { ref: "alpha", files: [], provenance: null }],
  ["/v1/skills", { data: [{ ref: "alpha", name: "Alpha", description: "Sample skill", source: "team", token_estimate: 100, content_sha: null, file_count: 1,
    global_mode: "inject", assignments: { bot: 0, tag: 1 } }] }],
  ["/versions", { versions: [{ version: 1, body: "Older text", created_at: "2026-01-01T00:00:00Z" }], total_count: 1 }],
  ["/overrides", { prompts: [], total_count: 0 }],
  ["/v1/prompts/sample.prompt", samplePrompt],
  ["/v1/prompts", { prompts: [samplePrompt], total_count: 1 }],
  ["/v1/config/schema", { groups: ["Sample"], settings: { sample_limit: { storage: "runtime_setting", applies_to: ["chat"], type: "int", default: 5, group: "Sample",
    help: "", label: "Sample limit" },
    ...Object.fromEntries([["maintenance_model", "Default job model", "sample-model@sample"], ["summarization_model", "Summary model", null], ["narrator_model", "Narrator model", null]].map(([key, label, value]) => [
      key, { storage: "runtime_setting", applies_to: ["chat"], type: "str", default: value, group: "Sample", help: "", label, ui_widget: "model" }])) } }],
  ["/v1/settings", { settings: [{ scope_type: "global", scope_id: "*", key: "sample_limit", value: 7 },
    { scope_type: "bot", scope_id: "helper", key: "sample_limit", value: 9 }] }],
  ["/v1/integrations", { integrations: [{ id: "email", label: "Email", description: "", auth_method: "credentials", configured: true, connection,
    fields: [{ name: "host", label: "Server", kind: "text", required: true, value: "mail.example.com" }] }] }],
  ["/v1/providers", { providers: [
    ...["Home", "Work"].map((name, i) => { const id = i ? "anthropic-api-2" : "anthropic-api";
      return { id, label: name, auth_methods: ["api_key"], category: "llm", connection, key: { id, provider: "anthropic-api", number: i + 1, name, last4: "0000" } }; }),
    { id: "sample", label: "Sample search", auth_methods: ["api_key"], category: "search", connection },
    { id: "sample-plan", label: "Sample plan", auth_methods: ["device_oauth"], category: "llm", connection }] }],
];

/** One page, opened by someone the server says is, or isn't, an admin. */
async function open(t: TestContext, page: React.ReactNode, isAdmin: boolean, at = "/") {
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: unknown) => {
    const url = String(input);
    asked.push(url);
    if (down.some((part) => url.includes(part))) return new Response("{}", { status: 500 });
    const body = url.endsWith("/api/admin-access") ? { isAdmin } : ANSWERS.find(([part]) => url.includes(part))?.[1] ?? {};
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  t.after(async () => { await act(async () => root.unmount()); host.remove(); client.clear(); });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[at]}>{page}</MemoryRouter></QueryClientProvider>));
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((done) => setTimeout(done, 5)); });
  const named = (within: Element) => [...within.querySelectorAll("button, input, select, textarea")]
    .map((el) => [el.getAttribute("aria-label") ?? el.textContent?.trim() ?? "", el] as const);
  /** Presses each in turn, then reads the page, or the dialog when one is open. */
  const press = async (...names: string[]) => {
    const front = () => [...document.querySelectorAll('[role="dialog"]')].at(-1) ?? host;
    for (const name of names) {
      const target = named(front()).find(([label]) => label.startsWith(name))?.[1] as HTMLElement | undefined;
      assert.ok(target, `no "${name}" control among ${named(front()).map(([label]) => label).join(", ")}`);
      await act(async () => target.click());
      for (let i = 0; i < 4; i++) await act(async () => { await new Promise((done) => setTimeout(done, 5)); });
    }
    return { text: front().textContent ?? "", controls: named(front()).map(([label]) => label) };
  };
  return { text: host.textContent ?? "", controls: named(host).map(([label]) => label), asked, press,
    links: [...host.querySelectorAll("a")].map((el) => el.getAttribute("aria-label") ?? el.textContent ?? ""),
    close: () => act(async () => root.unmount()) };
}

const NOTE = /Only an admin can /;

test("MCP servers: only an admin gets the form and the buttons; others see what is there", async (t) => {
  const admin = await open(t, <McpServersPage />, true);
  assert.ok(admin.controls.includes("Add server") && admin.controls.includes("Remove") && admin.controls.includes("#reviewer"));
  assert.doesNotMatch(admin.text, NOTE);
  const other = await open(t, <McpServersPage />, false);
  assert.deepEqual(other.controls, []);
  assert.match(other.text, NOTE);
  assert.match(other.text, /Sample docs/);
  assert.match(other.text, /Who can use it#coder/);
  assert.doesNotMatch(other.text, /#reviewer/, "a tag without access isn't listed as if it had it");
});

test("Host access: only an admin gets Add, Edit, Delete and the checks", async (t) => {
  const admin = await open(t, <HostAccessPage />, true);
  for (const name of ["Add host", "Edit sample-host", "Delete sample-host"]) assert.ok(admin.controls.includes(name), name);
  const other = await open(t, <HostAccessPage />, false);
  assert.deepEqual(other.controls, []);
  assert.match(other.text, /sample-host/);
  assert.match(other.text, NOTE);
  assert.doesNotMatch(other.text, /Host checks are available/);
});

test("Helper PCs: only an admin gets the switch", async (t) => {
  assert.ok((await open(t, <HelperPcsPage />, true)).controls.includes("New work on Studio PC"));
  const other = await open(t, <HelperPcsPage />, false);
  assert.ok(!other.controls.includes("New work on Studio PC"));
  assert.match(other.text, /Studio PC/);
  assert.match(other.text, NOTE);
});

test("Host access: Update key shows only on a computer that still uses the bots' previous key", async (t) => {
  const host = (id: number, error: string) => ({ id, label: `host-${id}`, host: "host.example.com", port: 22, login_user: "deploy", status: "login_failed",
    passwordless_sudo: null, last_op: "verify", last_job_id: null, last_checked_at: null, known_host_keys: ["ssh-rsa AAAA"], last_result: { state: "failed", error } });
  const botKey = { public_key: `ecdsa-sha2-nistp384 ${"A".repeat(182)}== bots`, fingerprint: "SHA256:new" };
  const show = (...hosts: unknown[]) => {
    ANSWERS.unshift(["/ops/host-access", { bot_key: botKey, hosts }], ["/api/chat/auth", { sign_in: "user", entity_id: "alice" }]);
    return () => { ANSWERS.splice(0, 2); };
  };
  let restore = show(host(1, "login check failed: old_key_in_use"));
  try {
    const previous = await open(t, <HostAccessPage />, true);
    assert.ok(previous.controls.includes("Update key"));
    assert.match(previous.text, /still uses the bots' previous key/);
  } finally { restore(); }
  restore = show(host(2, "login check failed: key_refused"));
  try {
    const refused = await open(t, <HostAccessPage />, true);
    assert.ok(refused.controls.includes("Test SSH login") && !refused.controls.includes("Update key"));
  } finally { restore(); }
  // Passed before the update, or switched off since: nothing has failed, but it still has the old key.
  for (const [login, shown] of [["SHA256:old", true], ["SHA256:new", false]] as const) {
    restore = show({ ...host(3, ""), status: "verified", login_key_fingerprint: login, last_result: {} });
    try {
      const passed = await open(t, <HostAccessPage />, true);
      assert.equal(passed.controls.includes("Update key"), shown);
      assert.equal(/Still on the bots’ previous key/.test(passed.text), shown);
    } finally { restore(); }
  }
});

test("Bot secrets and Voices: someone else is told why, not shown an error", async (t) => {
  assert.ok((await open(t, <SecretsPage />, true)).controls.includes("Delete sample-key"));
  for (const page of [<SecretsPage key="s" />, <VoicesPage key="v" />]) {
    const other = await open(t, page, false);
    // Dictation is each user's own choice, not an admin setting.
    assert.deepEqual(other.controls, page.key === "s" ? [] : ["Send after I stop speaking"]);
    assert.match(other.text, NOTE);
    assert.match(other.text, page.key === "s" ? /^Bot secrets.*your bots can use/ : /^Voices/, "the page still says what it is");
  }
});

test("Search: someone else reads each choice and source", async (t) => {
  const admin = await open(t, <SearchPage />, true);
  const other = await open(t, <SearchPage />, false);
  for (const name of ["Deep search", "Use utility model", "Test Sample search", "Use Sample search", "Also for news"]) {
    assert.ok(admin.controls.some((label) => label.startsWith(name)), `admin has no "${name}": ${admin.controls.join(" | ")}`);
  }
  assert.deepEqual(other.controls, []);
  assert.match(other.text, NOTE);
  assert.match(other.text, /Deep search.*Utility model.*Sample model.*Sample searchConnected.*On.*X.*Only when asked/);
});

test("Integrations: someone else sees what is connected, without the forms or Disconnect", async (t) => {
  const admin = await open(t, <IntegrationConnections />, true);
  assert.ok(admin.controls.includes("Reconnect") && admin.controls.includes("Disconnect Sample search"));
  const other = await open(t, <IntegrationConnections />, false);
  assert.deepEqual(other.controls, []);
  assert.match(other.text, /Sample search/);
  assert.match(other.text, NOTE);

  const detail = <Routes><Route path="/:integrationId" element={<IntegrationDetailPage />} /></Routes>;
  assert.ok((await open(t, detail, true, "/email")).controls.length > 2);
  const closed = await open(t, detail, false, "/email");
  assert.deepEqual(closed.controls, []);
  assert.match(closed.text, NOTE);
});

/** Controls the admin has and nobody else does. */
const onlyFor = (admin: { controls: string[] }, other: { controls: string[]; text: string }, names: string[]) => {
  for (const name of names) {
    assert.ok(admin.controls.some((label) => label.startsWith(name)), `admin has no "${name}": ${admin.controls.join(" | ")}`);
    assert.ok(!other.controls.some((label) => label.startsWith(name)), `someone else has "${name}"`);
  }
};

test("Tuning: someone else reads each value and which bots differ", async (t) => {
  const admin = await open(t, <TuningPage />, true);
  const other = await open(t, <TuningPage />, false);
  onlyFor(admin, other, ["Edit sample_limit", "Reset", "Set for a bot", "Remove Helper's own value"]);
  assert.match(other.text, NOTE);
  assert.match(other.text, /Sample limit.*7.*Changed.*Default 5.*Helper: 9/);
});

test("Tags: someone else sees each tag and its bots", async (t) => {
  const admin = await open(t, <TagsPage />, true);
  const other = await open(t, <TagsPage />, false);
  onlyFor(admin, other, ["New tag", "Remove Coder from Helper", "Delete"]);
  assert.match(other.text, NOTE);
  assert.match(other.text, /Coder/);
  assert.match(other.text, /Helper/);
});

test("Skills: someone else sees the modes in words, in the list, the sources and the dialog", async (t) => {
  const at = "/bots/skills?skill=alpha";
  const admin = await open(t, <SkillsPage />, true, at);
  const adminDialog = await admin.press("Assignments");
  await admin.close();
  const other = await open(t, <SkillsPage />, false, at);
  const dialog = await other.press("Assignments");
  await other.close();
  onlyFor(admin, other, ["Reset"]);
  assert.match(other.text, /All bots: Injected/);
  assert.match(other.text, NOTE);
  onlyFor(adminDialog, dialog, ["Reset", "Remove the coder rule", "Add tag rule"]);
  assert.match(dialog.text, /Every bot.*Injected.*Coder.*Injected/);
  assert.match(dialog.text, NOTE);

  const [mine, theirs] = [await open(t, <SkillsPage />, true), await open(t, <SkillsPage />, false)];
  const adminSources = await mine.press("Sources"), sources = await theirs.press("Sources");
  onlyFor(adminSources, sources, ["Check", "Roll back", "Remove", "Add Git source"]);
  assert.match(sources.text, /Team skills/);
});

test("Prompts: someone else is told why there are none, not shown an empty list", async (t) => {
  const admin = await open(t, <PromptsPage />, true);
  const edit = await admin.press("Sample prompt");
  await admin.close();
  assert.match(edit.text, /Say hello\./);
  const other = await open(t, <PromptsPage />, false);
  assert.match(other.text, NOTE);
  assert.doesNotMatch(other.text, /Sample prompt|0 prompts/);
});

test("Bots: someone else reads a bot's profile, and is told what only an admin sees", async (t) => {
  const admin = await open(t, <BotsPage />, true, "/bots?bot=helper");
  const other = await open(t, <BotsPage />, false, "/bots?bot=helper");
  onlyFor(admin, other, ["Change avatar", "Upload", "+ Insert", "Talk like a companion", "Summary count", "Add tools", "Web search for Helper",
    "Edit the Coder tag", "Add skill", "sample-model", "Normal voice"]);
  assert.match(other.text, /Normal voice.*Live callsOnly an admin can see this\./);
  assert.match(other.text, /Only an admin can see this bot's instructions\./);
  assert.match(other.text, /Summary countAdmin only/);
  assert.doesNotMatch(other.text, /You are Helper\./);
  assert.match(other.text, /Answers questions/);
  assert.match(other.text, /sample-model/);
  assert.match(other.text, /Web search/);
  assert.match(other.text, /Alpha/);
  assert.match(other.text, NOTE);
  const details = await other.press("Profile summary");
  assert.match(details.text, /Only an admin can see this bot's summary and attributes\./);
  assert.doesNotMatch(details.text, /A helper\./);
  onlyFor(await admin.press("Profile summary"), details, ["Rebuild profile", "Add attribute", "Edit tone", "Delete tone"]);
});

test("Bots: a voice picked in chat is the one named, until it is cleared", async (t) => {
  const { PreferencesContext } = await import("@/lib/preferences");
  function Prefs({ children }: { children: React.ReactNode }) {
    const [saved, setSaved] = React.useState<Record<string, unknown>>({ "chat-voice-override": { helper: "picked-voice", second: "kept" } });
    const cleared = JSON.stringify(saved["chat-voice-override"]);
    return (
      <PreferencesContext.Provider value={{
        get: <T,>(key: string, fallback: T) => (saved[key] as T) ?? fallback, set: () => {}, remove: () => {}, owner: "alice", loadError: false, loading: false,
        initialize: async () => null,
        setEntry: (key, entry, value) => setSaved((prev) => {
          const map = { ...(prev[key] as Record<string, unknown>) };
          if (value === null) delete map[entry]; else map[entry] = value;
          return { ...prev, [key]: map };
        }),
      }}>{children}<output>{cleared}</output></PreferencesContext.Provider>
    );
  }
  for (const isAdmin of [true, false]) {
    const page = await open(t, <Prefs><BotsPage /></Prefs>, isAdmin, "/bots?bot=helper");
    assert.match(page.text, /You hear picked-voice, because you picked it for this bot in chat/);
    assert.match(page.text, isAdmin ? /reads its whole reply aloud in the normal voice \(picked-voice, your chat voice\)\./ : /Live callsOnly an admin can see this\./);
    const after = await page.press("Clear my chat voice");
    assert.doesNotMatch(after.text, /picked-voice/);
    assert.match(after.text, /\{"second":"kept"\}/, "other bots keep theirs");
    await page.close();
  }
});

test("Bots: a fallback model that can't be looked up says so", async (t) => {
  t.after(() => { profileNow = {}; down = []; });
  profileNow = { harness: "claude-code", agent_backend: "claude-code", secondary_endpoint_id: 9 };
  const named = await open(t, <BotsPage />, false, "/bots?bot=helper");
  assert.match(named.text, /Fallback modelSample backup/);
  down = ["harness=claude-code"];
  const failed = await open(t, <BotsPage />, false, "/bots?bot=helper");
  assert.match(failed.text, /Fallback modelCouldn't be loaded/);
});

test("Services: someone else sees what runs, without the actions", async (t) => {
  const link = (host: { links: string[] }) => host.links.includes("Review sample.restart-app for sample.app");
  const admin = await open(t, <ServicesPage />, true);
  assert.ok(link(admin));
  const other = await open(t, <ServicesPage />, false);
  assert.ok(!link(other));
  assert.match(other.text, /sample\.app.*1\/1 running/);
  assert.match(other.text, NOTE);
});

test("System: someone else sees the checks, without Edit monitors or Maintenance", async (t) => {
  const admin = await open(t, <SystemPage />, true);
  const other = await open(t, <SystemPage />, false);
  onlyFor(admin, other, ["Edit monitors", "Maintenance"]);
  assert.ok(other.controls.includes("Check now"));
  assert.match(other.text, /Sample backup check/);
  assert.match(other.text, NOTE);
});

test("System jobs: someone else reads each job, its model and its routing", async (t) => {
  await act(async () => useAppStore.setState({ selectedUser: "alice" }));
  const admin = await open(t, <AutomationPage />, true);
  const other = await open(t, <AutomationPage />, false);
  onlyFor(admin, other, ["Edit job settings", "Trigger now", "Stop auto-routing to Helper", "Allow auto-routing to another bot"]);
  assert.ok(other.controls.includes("View runs"));
  assert.match(other.text, /Default job modelSample model/);
  assert.match(other.text, /Summary modelinherits defaultSample model/);
  // Unset, Narrator names the model it will use and whose key that is (TASK-4751).
  assert.match(other.text, /Narrator modelDefault: Sample fast · Work/);
  assert.ok(admin.controls.some((label) => label === "Default: Sample fast · Work"));
  assert.match(other.text, /Every 30 minutes/);
  assert.match(other.text, NOTE);
});

test("Usage: someone else reads each account, without reconnecting, hiding or setting it", async (t) => {
  const admin = await (await open(t, <UsagePage />, true)).press("Details for Sample plan");
  for (const name of ["Hide from Limits", "Reconnect"]) assert.ok(admin.controls.includes(name), name);
  await act(async () => { document.querySelectorAll('[role="dialog"]').forEach((el) => el.remove()); });
  const page = await open(t, <UsagePage />, false);
  assert.match(page.text, /Sample plan.*Weekly/);
  const other = await page.press("Details for Sample plan");
  onlyFor(admin, other, ["Hide from Limits", "Reconnect"]);
  assert.match(other.text, NOTE);
});

test("Usage: anyone may refresh credit the provider reports, and an expired sign-in says who can fix it", async (t) => {
  for (const isAdmin of [true, false]) {
    const credit = await (await open(t, <UsagePage />, isAdmin)).press("Details for Sample credit");
    assert.ok(credit.controls.includes("Refresh balance"), `admin: ${isAdmin}`);
    assert.equal(credit.text.includes("Only an admin can see this balance"), !isAdmin);
    await act(async () => { document.querySelectorAll('[role="dialog"]').forEach((el) => el.remove()); });
  }
  const reconnect = "Reconnect Late plan";
  assert.ok((await open(t, <UsagePage />, true)).controls.includes(reconnect));
  const other = await open(t, <UsagePage />, false);
  assert.ok(!other.controls.includes(reconnect));
  const late = await other.press("Details for Late plan");
  assert.match(late.text, /Only an admin can reconnect this account\./);
});

test("Memory: someone else keeps their own controls, without the ones that change the bot for everyone", async (t) => {
  t.after(() => { memoryNow = {}; });
  await act(async () => useAppStore.setState({ selectedBot: "helper", selectedUser: "alice" }));
  const adminOnly = ["Memory for Helper", "Summarize", "Rebuild Summaries"];
  const admin = await open(t, <MemoryPage />, true);
  for (const name of adminOnly) assert.ok(admin.controls.includes(name), name);

  const other = await open(t, <MemoryPage />, false);
  for (const name of adminOnly) assert.ok(!other.controls.includes(name), name);
  assert.ok(other.controls.includes("Update now"), "an update reads only this person's chats");
  assert.ok(other.controls.includes("Delete"), "these are summaries of this person's own chats");
  assert.match(other.text, /Helper’s memory is on/);
  assert.match(other.text, /Tomato notes/);
  assert.match(admin.text, /Preview \(1 session/);
  assert.doesNotMatch(other.text, /Preview/, "it only says what Summarize would cover");
  assert.match(other.text, /No memories yet/);
  assert.doesNotMatch(other.text, /tell Helper to remember/, "a bot without tools can't save one when asked");

  const troubles: [Record<string, unknown>, RegExp][] = [
    [{ on: false }, /Only an admin can turn it on/],
    [{ can_update: false, cannot_update_reason: "Its model can’t do this." }, /Only an admin can choose another model/],
    [{ problem: { kind: "failed", update_id: "u1", nights: 3, since: null, tried_at: null, retry_at: null, detail: null, held: null } },
      /ask an admin to check Helper’s model/],
  ];
  for (const [status, said] of troubles) {
    memoryNow = status;
    assert.match((await open(t, <MemoryPage />, false)).text, said);
    assert.doesNotMatch((await open(t, <MemoryPage />, true)).text, said);
  }
});
