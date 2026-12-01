import assert from "node:assert/strict";
import test from "node:test";
import { accountsForVendor, accountsState, groupIntegrationProviders, isModelProviderAccount, providerSettingsPath, unclaimedModelAccounts, type ProviderDescriptor } from "./useProviders";

function provider(id: string, category?: string): ProviderDescriptor {
  return {
    id, label: id, auth_methods: ["api_key"], category: category as ProviderDescriptor["category"],
    connection: { provider: id, status: "disconnected", connected: false, auth_method: "api_key",
      account: null, meta: {}, connected_at: null, updated_at: null },
  };
}

const live = [
  provider("claude"), provider("openrouter"), provider("anthropic-admin", "usage"),
  provider("x", "search"), provider("brave", "search"), provider("github", "git"),
  provider("github-release", "deploy"), provider("github-release-dispatch", "deploy"), provider("ghcr-pull", "deploy"),
];

test("Models keeps model vendors and usage keys only", () => {
  assert.deepEqual(live.filter(isModelProviderAccount).map((p) => p.id), ["claude", "openrouter", "anthropic-admin"]);
});

test("credential fixes route to the page that manages the provider (TASK-2157)", () => {
  const byId = Object.fromEntries(live.map((p) => [p.id, p]));
  assert.equal(providerSettingsPath(byId["github-release-dispatch"]), "/settings/integrations#integration-accounts-deploy");
  assert.equal(providerSettingsPath(byId.github), "/settings/integrations#integration-accounts-git");
  assert.equal(providerSettingsPath(byId.brave), "/settings/integrations#integration-accounts-search");
  assert.equal(providerSettingsPath(byId.openrouter), "/ops/usage");
  assert.equal(providerSettingsPath(byId["anthropic-admin"]), "/ops/usage");
  assert.equal(providerSettingsPath(undefined), "/ops/usage");
});

test("Integrations groups the rest by purpose in display order", () => {
  const groups = groupIntegrationProviders(live);
  assert.deepEqual(groups.map((g) => [g.title, g.providers.map((p) => p.id)]), [
    ["Releases & deploy", ["github-release", "github-release-dispatch", "ghcr-pull"]],
    ["Code hosting", ["github"]],
    ["Search", ["x", "brave"]],
  ]);
});

test("Models puts each model account inside its provider and keeps unclaimed ones", () => {
  const accounts = [...live, provider("xai"), provider("xai-management", "usage"), provider("ollama"), provider("mystery")];
  assert.deepEqual(accountsForVendor("anthropic", accounts).map((p) => p.id), ["claude", "anthropic-admin"]);
  assert.deepEqual(accountsForVendor("xai", accounts).map((p) => p.id), ["xai", "xai-management"]);
  assert.deepEqual(accountsForVendor("local", accounts).map((p) => p.id), ["ollama"]);
  assert.deepEqual(accountsForVendor("github", accounts), [], "integration accounts never appear under a model provider");
  const vendors = ["anthropic", "xai", "local", "openrouter"];
  assert.deepEqual(unclaimedModelAccounts(vendors, accounts).map((p) => p.id), ["mystery"]);
});

test("provider account roll-up reports the worst state", () => {
  const ok = { ...provider("a"), connection: { ...provider("a").connection, connected: true, status: "connected" } };
  assert.equal(accountsState([]), "none");
  assert.equal(accountsState([provider("a")]), "disconnected");
  assert.equal(accountsState([provider("a"), ok]), "connected");
  assert.equal(accountsState([ok, { ...ok, health: { state: "warning", detail: null, expires_at: null, last_refresh_at: null, fix: null } }]), "warning");
  assert.equal(accountsState([ok, { ...ok, connection: { ...ok.connection, status: "error" } }]), "broken");
  const offline = { ...ok, health: { state: "offline" as const, detail: null, expires_at: null, last_refresh_at: null, fix: null } };
  assert.equal(accountsState([ok, offline]), "offline", "an unreachable endpoint is never rolled up as connected");
  assert.equal(accountsState([offline, { ...ok, health: { ...offline.health, state: "warning" as const } }]), "warning");
});

test("an unknown future category is shown under Other, not dropped", () => {
  const groups = groupIntegrationProviders([provider("claude"), provider("pager", "alerts")]);
  assert.deepEqual(groups.map((g) => [g.category, g.providers.map((p) => p.id)]), [["other", ["pager"]]]);
});

test("tenant surfaces drop operator-only accounts by the catalog flag; the operator view keeps them", () => {
  const flagged = live.map((p) => (p.category === "deploy" ? { ...p, operator_only: true } : p));
  const ids = (groups: ReturnType<typeof groupIntegrationProviders>) => groups.flatMap((g) => g.providers.map((p) => p.id));
  assert.deepEqual(ids(groupIntegrationProviders(flagged, { includeOperatorOnly: false })), ["github", "x", "brave"]);
  assert.ok(ids(groupIntegrationProviders(flagged)).includes("ghcr-pull"));
  // The flag, not the category, decides: an unflagged deploy account still shows.
  assert.ok(ids(groupIntegrationProviders(live, { includeOperatorOnly: false })).includes("ghcr-pull"));
});
