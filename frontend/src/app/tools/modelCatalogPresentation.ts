import { accessPathQualifier, namedAccessPathLabel, providerDisplayName } from "@/lib/ui/modelProviders";

type ProviderGroup = { key: string; models: readonly unknown[] };

type RouteLike = { accountLabel?: string; access_path_key?: string; access_vendor: string; protocol: string; auth_mechanism?: string | null; engine_kind?: string | null };

function baseRouteLabel(route: RouteLike, byCredential: boolean): { label: string; metered: boolean } {
  const named = route.accountLabel || namedAccessPathLabel(route.access_path_key);
  if (named) return { label: named, metered: false };
  if (byCredential && route.auth_mechanism === "oauth") return { label: "Subscription", metered: false };
  if (byCredential && route.auth_mechanism === "api-key") return { label: "API key", metered: true };
  return {
    label: accessPathQualifier({ vendor: route.access_vendor, protocol: route.protocol, auth_mechanism: route.auth_mechanism, engine_kind: route.engine_kind }),
    metered: false,
  };
}

/**
 * Names one of a model's routes against its siblings (TASK-1424). When the
 * routes differ by credential, the useful fact is what pays for the call:
 * "API key" vs "Subscription". `metered` marks that choice only (the API key
 * beside a subscription), not every api-key route: a model reachable only by
 * API keys has nothing cheaper to point at. Otherwise the access-path
 * qualifier ("Chat API", "Ollama") tells them apart, and a label that still
 * repeats across vendors gains the vendor ("API key · OpenRouter").
 */
export function routeLabel(route: RouteLike, siblings: readonly RouteLike[]): { label: string; metered: boolean } {
  const byCredential = new Set(siblings.map((item) => item.auth_mechanism ?? null)).size > 1;
  const own = baseRouteLabel(route, byCredential);
  const clashes = siblings.filter((item) => baseRouteLabel(item, byCredential).label === own.label);
  if (route.auth_mechanism === "oauth" && route.access_path_key) {
    const keys = [...new Set(clashes.map(item => item.access_path_key).filter(Boolean))].sort();
    if (keys.length > 1) return { ...own, label: `${own.label} · ${keys.indexOf(route.access_path_key) + 1}` };
  }
  const vendors = new Set(clashes.map((item) => item.access_vendor));
  return vendors.size > 1 ? { ...own, label: `${own.label} · ${providerDisplayName(route.access_vendor)}` } : own;
}

/** Keep model-bearing providers first without losing alphabetical order within each tier. */
export function prioritizePopulatedProviders<T extends ProviderGroup>(
  providers: readonly T[],
  compareNames: (a: T, b: T) => number,
): T[] {
  return [...providers].sort((a, b) =>
    Number(b.models.length > 0) - Number(a.models.length > 0) || compareNames(a, b),
  );
}

/** Providers start collapsed to one summary line each, so the page reads as an
 *  index; a lone populated provider opens since there is nothing to choose.
 *  Explicit user toggles win and survive query refreshes. */
export function isProviderExpanded(
  provider: ProviderGroup,
  overrides: Readonly<Record<string, boolean>>,
  populatedCount: number,
): boolean {
  return overrides[provider.key] ?? (provider.models.length > 0 && populatedCount === 1);
}

/** Providers holding a browser-login account with a pending attempt in this tab,
 * so a reload can open the group and show the recovered sign-in form. */
export function providersWithPendingLogin(
  providerKeys: readonly string[],
  accountsOf: (providerKey: string) => readonly { id: string; auth_methods: readonly string[] }[],
  isPending: (accountId: string) => boolean,
): string[] {
  return providerKeys.filter((key) =>
    accountsOf(key).some((account) => account.auth_methods[0] === "browser_oauth" && isPending(account.id)));
}

const HARNESS_NAMES: Record<string, string> = {
  codex: "Codex",
  "claude-code": "Claude Code",
  "claude-proxy": "Claude Code",
  chat: "Chat",
};

const LOCAL_ENGINES: Record<string, string> = { "llama-cpp": "llama.cpp", vllm: "vLLM", ollama: "Ollama" };

/**
 * How a bot reaches its model, in plain words (TASK-2594): the program that
 * runs it plus what pays for the call. "Codex subscription",
 * "Claude Code · Anthropic subscription", "Chat · ChatGPT app sign-in",
 * "Claude Code · OpenRouter API key", "Chat · Ollama (local)". `metered`
 * comes only from the route's billing_mode, never from auth: a subscription
 * plan key reads "<provider> plan key", and an unknown one stays a neutral
 * "API key". `harness` alone is shown when the route is unknown.
 */
export function botRouteSummary(
  bot: { harness?: string | null; agent_backend?: string | null },
  route: (RouteLike & { access_path_key?: string }) | null | undefined,
  /** The route's provider-owned billing capability; only "metered" is highlighted. */
  billingMode?: "subscription" | "metered" | "unknown",
  /** Which subscription account the route signs in as, when there can be several (TASK-3103). */
  accountLabel?: string,
): { label: string; metered: boolean } {
  const harnessKey = bot.harness || bot.agent_backend || "chat";
  const harness = HARNESS_NAMES[harnessKey] ?? harnessKey;
  if (!route) return { label: harness, metered: false };
  const provider = providerDisplayName(route.access_vendor);
  let credential: string;
  let metered = false;
  if (route.engine_kind) credential = `${LOCAL_ENGINES[route.engine_kind] ?? route.engine_kind} (local)`;
  else if (route.access_path_key === "openai-oauth") credential = "Codex subscription";
  else if (route.access_path_key === "openai-chatgpt-app") credential = "ChatGPT app sign-in";
  else if (route.auth_mechanism === "oauth") credential = accountLabel ? `${provider} subscription · ${accountLabel}` : `${provider} subscription`;
  else if (route.auth_mechanism === "none") credential = `${provider}, no key`;
  else if (billingMode === "subscription") credential = `${provider} plan key`;
  else { credential = `${provider} API key`; metered = billingMode === "metered"; }
  return { label: credential.startsWith(`${harness} `) ? credential : `${harness} · ${credential}`, metered };
}

const EXPANSION_KEY = "bawthub.models.providerExpansion";

/** Remembered open/closed choices per provider (best effort; storage may be unavailable). */
export function loadProviderExpansion(storage: Pick<Storage, "getItem"> | null): Record<string, boolean> {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(EXPANSION_KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"));
  } catch {
    return {};
  }
}

export function saveProviderExpansion(storage: Pick<Storage, "setItem"> | null, value: Readonly<Record<string, boolean>>): void {
  try { storage?.setItem(EXPANSION_KEY, JSON.stringify(value)); } catch { /* storage full or blocked */ }
}
