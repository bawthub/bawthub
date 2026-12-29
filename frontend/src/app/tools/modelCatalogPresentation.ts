import { accessPathQualifier, endpointVendor, isLocalAccess, isOllamaAccess, LLAMA_SERVER_ACCESS, namedAccessPathLabel, OLLAMA_AGENT_ACCESS, OLLAMA_CHAT_ACCESS, OLLAMA_CLOUD, providerDisplayName } from "@/app/models/modelProviders";

/** Tells one Ollama server's two routes apart where both are listed. */
const OLLAMA_ROUTE_LABELS: Record<string, string> = {
  [OLLAMA_CHAT_ACCESS]: "Ollama · Chat bots",
  [OLLAMA_AGENT_ACCESS]: "Ollama · Agents",
};

type ProviderGroup = { key: string; models: readonly unknown[] };

type RouteLike = { accountLabel?: string; access_path_key?: string; access_vendor: string; protocol: string; auth_mechanism?: string | null; engine_kind?: string | null; upstream_model_id?: string | null; model_key?: string };

/** Keep model-bearing providers first without losing alphabetical order within each tier. */
export function prioritizePopulatedProviders<T extends ProviderGroup>(
  providers: readonly T[],
  compareNames: (a: T, b: T) => number,
): T[] {
  return [...providers].sort((a, b) =>
    Number(b.models.length > 0) - Number(a.models.length > 0) || compareNames(a, b),
  );
}

/** A provider with models opens to show its accounts and their models as they
 *  are (TASK-3709); one still to set up stays a summary line. Explicit user
 *  toggles win and survive query refreshes. */
export function isProviderExpanded(
  provider: ProviderGroup,
  overrides: Readonly<Record<string, boolean>>,
): boolean {
  return overrides[provider.key] ?? provider.models.length > 0;
}

type LaneAccess = {
  key: string;
  vendor: string;
  protocol: string;
  auth_mechanism?: string | null;
  engine_kind?: string | null;
  billing_mode?: "subscription" | "metered" | "unknown";
};

export type AccessLaneKind = "subscription" | "metered" | "local" | "keyless" | "api-key";

/** What pays for one access: drives the lane's icon, subline and the billing note on a move. */
export function accessLaneKind(access: LaneAccess): AccessLaneKind {
  if (isLocalAccess(access)) return "local";
  if (access.auth_mechanism === "oauth" || access.billing_mode === "subscription") return "subscription";
  if (access.auth_mechanism === "none") return "keyless";
  if (access.billing_mode === "metered") return "metered";
  return "api-key";
}

const LANE_KIND_TEXT: Record<AccessLaneKind, string> = {
  subscription: "Subscription",
  metered: "Pay per use",
  local: "Local",
  keyless: "No key",
  "api-key": "API key",
};

/** `routes` are the models on this access: an Ollama connection can hold local and cloud ones. */
export function accessLaneKindText(access: LaneAccess, routes: readonly RouteLike[] = []): string {
  const own = LANE_KIND_TEXT[accessLaneKind(access)];
  const cloud = routes.filter((route) => endpointVendor(route) === OLLAMA_CLOUD).length;
  if (!cloud) return own;
  return cloud === routes.length ? providerDisplayName(OLLAMA_CLOUD) : `${own} and ${providerDisplayName(OLLAMA_CLOUD)}`;
}

function baseLaneLabel(access: LaneAccess, accountLabel?: string): string {
  if (accountLabel) return accountLabel;
  const named = namedAccessPathLabel(access.key);
  if (named) return named;
  if (access.engine_kind) return accessPathQualifier(access);
  if (access.auth_mechanism === "oauth") return "Subscription";
  if (access.auth_mechanism === "api-key") return "API key";
  return accessPathQualifier(access);
}

/**
 * Names one access of a provider as its lane heading (TASK-3709): the signed-in
 * account ("Claude account 2"), a named path ("Codex subscription"), the local
 * engine, or what it uses ("API key", "Subscription"). Two lanes that would
 * read the same gain the API they speak ("API key · Responses API"), and as a
 * last resort the access key, so no two lanes of a provider share a name.
 */
export function accessLaneLabel(
  access: LaneAccess,
  siblings: readonly LaneAccess[],
  accountLabelOf: (key: string) => string | undefined = () => undefined,
): string {
  const own = baseLaneLabel(access, accountLabelOf(access.key));
  const clashes = siblings.filter((item) => item.key !== access.key && baseLaneLabel(item, accountLabelOf(item.key)) === own);
  if (!clashes.length) return own;
  if (OLLAMA_ROUTE_LABELS[access.key]) return OLLAMA_ROUTE_LABELS[access.key];
  const qualifier = accessPathQualifier(access);
  const qualified = qualifier === own ? own : `${own} · ${qualifier}`;
  const stillClashes = clashes.some((item) => {
    const other = accessPathQualifier(item);
    return (other === own ? own : `${own} · ${other}`) === qualified;
  });
  return stillClashes ? `${qualified} · ${access.key}` : qualified;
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

/** The program a bot runs in, in plain words. */
export function harnessName(bot: { harness?: string | null; agent_backend?: string | null }): string {
  const key = bot.harness || bot.agent_backend || "chat";
  return HARNESS_NAMES[key] ?? key;
}

const LOCAL_ENGINES: Record<string, string> = { "llama-cpp": "llama.cpp", vllm: "vLLM", ollama: "Ollama" };

/**
 * How a bot reaches its model, in plain words (TASK-2594): the program that
 * runs it plus what pays for the call. "Codex subscription",
 * "Claude Code · Anthropic subscription", "Chat · ChatGPT app sign-in",
 * "Claude Code · OpenRouter API key", "Chat · Ollama (local)", "Chat · Ollama Cloud". `metered`
 * comes only from the route's billing_mode, never from auth: a subscription
 * plan key reads "<provider> plan key", and an unknown one stays a neutral
 * "API key". `harness` alone is shown when the route is unknown.
 */
export function botRouteSummary(
  bot: { harness?: string | null; agent_backend?: string | null },
  route: (RouteLike & { access_path_key?: string }) | null | undefined,
  /** The route's provider-owned billing capability; only "metered" is highlighted. */
  billingMode?: "subscription" | "metered" | "unknown",
  /** Which account or API key the route uses, when there can be several (TASK-3103). */
  accountLabel?: string,
): { label: string; metered: boolean } {
  const harness = harnessName(bot);
  if (!route) return { label: harness, metered: false };
  const provider = providerDisplayName(route.access_vendor);
  const account = accountLabel ? ` · ${accountLabel}` : "";
  let credential: string;
  let metered = false;
  if (endpointVendor(route) === OLLAMA_CLOUD) credential = providerDisplayName(OLLAMA_CLOUD);
  else if (route.engine_kind) credential = `${LOCAL_ENGINES[route.engine_kind] ?? route.engine_kind} (local)`;
  else if (isOllamaAccess({ key: route.access_path_key })) credential = "Ollama (local)";
  else if (route.access_path_key === LLAMA_SERVER_ACCESS) credential = "llama.cpp (local)";
  else if (route.access_path_key === "openai-oauth") credential = "Codex subscription";
  else if (route.access_path_key === "openai-chatgpt-app") credential = "ChatGPT app sign-in";
  else if (route.auth_mechanism === "oauth") credential = `${provider} subscription${account}`;
  else if (route.auth_mechanism === "none") credential = `${provider}, no key`;
  else if (billingMode === "subscription") credential = `${provider} plan key${account}`;
  else { credential = `${provider} API key${account}`; metered = billingMode === "metered"; }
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
