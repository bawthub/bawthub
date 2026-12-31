"use client";

import { failureText, requestJson } from "@/lib/apiClient";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useSystemHealth } from "@/app/system/useSystemHealth";
import { fetchSystemHealth, HEALTH_QUERY_KEY } from "@/lib/systemHealthApi";

/**
 * Provider *account connections* — the llm-bawt `/v1/providers` registry
 * (GitHub app install, Claude subscription login, Claude usage credential,
 * Codex and ChatGPT, …). This is about AUTH/credentials, not the model
 * catalog: the catalog's "provider setup" records say HOW to reach a provider;
 * these connections hold the ACCOUNT that authorizes it.
 *
 * Shared by the Models admin (manage + create hooks), the quota surfaces
 * (ClaudeUsageReconnect), and any future setup wizard. Keep all provider-connect
 * API calls in this module — do not re-implement the fetch shapes elsewhere.
 */

export interface ProviderConnection {
  provider: string;
  status: string; // connected | pending | disconnected | error
  auth_method: string | null;
  account: string | null;
  meta: Record<string, unknown>;
  connected: boolean;
  connected_at: string | null;
  updated_at: string | null;
}

export interface ProviderHealth {
  /** "offline": a self-hosted server didn't answer (e.g. its machine is off) —
   *  shown on its row, never an action item. */
  state: "ok" | "warning" | "broken" | "offline" | "unconfigured" | "unknown";
  detail: string | null;
  /** epoch ms — when the current access token dies */
  expires_at: number | null;
  /** epoch ms — last successful credential refresh */
  last_refresh_at: number | null;
  /** recovery action: "reconnect" (in-app flow) | "cli" (operator command in detail) */
  fix: string | null;
}

export interface ProviderHealthEntry extends ProviderHealth {
  id: string;
  label: string;
  /** Server-URL provider: its failures are never credential problems. */
  endpoint?: boolean;
  /** Its HealthCheck row's `critical` switch; off keeps it out of Needs you and the nav chip. */
  critical?: boolean;
  /** Its HealthCheck row is muted or in maintenance now. */
  muted?: boolean;
}

/** Entries that should raise an alert: warning/broken on a critical row that isn't muted. */
export function alertingProblems(health: readonly ProviderHealthEntry[] | null | undefined): ProviderHealthEntry[] {
  return (health ?? []).filter(
    (h) => (h.state === "warning" || h.state === "broken") && h.critical !== false && !h.muted,
  );
}

export interface ProviderDescriptor {
  id: string;
  label: string;
  auth_methods: string[]; // device_oauth | cli_oauth | api_key
  category?: "search" | "usage" | "deploy" | "git";
  description?: string;
  credential_label?: string;
  credential_help?: string;
  setup_url?: string;
  /** Installation-operator credentials (e.g. release/deploy); tenant-facing surfaces hide them. */
  operator_only?: boolean;
  /** Server-URL providers (auth method "endpoint"): field label and current effective URL. */
  endpoint_label?: string;
  endpoint_default?: string;
  /** False when the server connection takes no API key. */
  endpoint_key?: boolean;
  /** One line shown under the address box. */
  endpoint_help?: string;
  connection: ProviderConnection;
  health?: ProviderHealth;
  /** Set on providers that take several API keys: which of them this one is. */
  key?: ProviderKey;
}

/** One named API key of a provider. `id` is its provider id and never changes, whatever its name. */
export interface ProviderKey {
  id: string;
  provider: string;
  number: number;
  name: string;
  last4: string | null;
}

/** Model vendors (no category) and their billing/usage keys belong on
 *  Settings → Models; every other category is an external integration. */
/** Accounts that run models. Usage/billing keys (category "usage") never do. */
export function isInferenceAccount(descriptor: Pick<ProviderDescriptor, "category">): boolean {
  return descriptor.category == null;
}

export function isModelProviderAccount(descriptor: Pick<ProviderDescriptor, "category">): boolean {
  return descriptor.category == null || descriptor.category === "usage";
}

export function providerDisconnectEffect(descriptor: Pick<ProviderDescriptor, "category">): string {
  const base = "Its stored credential is removed.";
  return isModelProviderAccount(descriptor)
    ? `${base} Model routes are kept but hidden from the picker unless currently selected. Reconnect to show them again.`
    : base;
}

/** Settings page where a provider's credential is managed: model/usage accounts
 *  on Quotas, other categories in their Integrations group. An unknown
 *  descriptor (still loading) keeps the Quotas default. */
export function providerSettingsPath(descriptor: Pick<ProviderDescriptor, "category"> | null | undefined): string {
  if (!descriptor || isModelProviderAccount(descriptor)) return "/ops/limits";
  return `/settings/integrations#integration-accounts-${descriptor.category}`;
}

/** Settings → Integrations groups for non-model provider accounts, in display order. */
export const INTEGRATION_PROVIDER_GROUPS: ReadonlyArray<{ category: string; title: string; blurb: string }> = [
  { category: "deploy", title: "Releases & deploy", blurb: "Release dispatch and container registry access" },
  { category: "git", title: "Code hosting", blurb: "Repository access" },
  { category: "search", title: "Search", blurb: "Web, news and social search APIs" },
];

/** Group non-model provider accounts by purpose; unknown categories land in "Other". */
export function groupIntegrationProviders(
  providers: readonly ProviderDescriptor[],
): Array<{ category: string; title: string; blurb: string; providers: ProviderDescriptor[] }> {
  const rest = providers.filter((p) => !isModelProviderAccount(p));
  const known = new Set(INTEGRATION_PROVIDER_GROUPS.map((g) => g.category));
  const groups = INTEGRATION_PROVIDER_GROUPS.map((g) => ({ ...g, providers: rest.filter((p) => p.category === g.category) }));
  groups.push({ category: "other", title: "Other accounts", blurb: "", providers: rest.filter((p) => !known.has(p.category ?? "")) });
  return groups.filter((g) => g.providers.length > 0);
}

/** Model accounts belonging to a catalog provider, in registry order. */
export function accountsForVendor(vendor: string, accounts: readonly ProviderDescriptor[]): ProviderDescriptor[] {
  const ids = adaptersForVendor(vendor);
  return accounts.filter((account) => adapterWanted(ids, account.id) && isModelProviderAccount(account));
}

/** Model accounts no listed catalog provider claims, so none goes missing. */
export function unclaimedModelAccounts(vendors: readonly string[], accounts: readonly ProviderDescriptor[]): ProviderDescriptor[] {
  const claimed = vendors.flatMap((vendor) => adaptersForVendor(vendor));
  return accounts.filter((account) => isModelProviderAccount(account) && !adapterWanted(claimed, account.id));
}

export type AccountsState = "none" | "broken" | "warning" | "offline" | "connected" | "disconnected";

/** Worst-first roll-up of a provider's accounts for its collapsed header. */
export function accountsState(accounts: readonly ProviderDescriptor[]): AccountsState {
  if (!accounts.length) return "none";
  if (accounts.some((a) => a.health?.state === "broken" || a.connection.status === "error")) return "broken";
  if (accounts.some((a) => a.health?.state === "warning")) return "warning";
  // An unreachable endpoint (e.g. a switched-off Ollama host) is not healthy, but not a credential problem either.
  if (accounts.some((a) => a.health?.state === "offline")) return "offline";
  return accounts.some((a) => a.connection.connected) ? "connected" : "disconnected";
}

/** "6h 12m" / "42m" / "moments" until an epoch-ms deadline; null if absent/past. */
export function formatTimeUntil(expiresAt: number | null | undefined): string | null {
  if (!expiresAt) return null;
  const ms = expiresAt - Date.now();
  if (ms <= 0) return null;
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return "moments";
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  if (h < 48) return `${h}h ${mins % 60}m`;
  return `${Math.floor(h / 24)}d`;
}

export interface CliLoginStart {
  session_id: string;
  verification_uri: string;
  instructions: string | null;
}

export interface DeviceFlowStart {
  user_code: string;
  verification_uri: string;
  device_code: string;
  interval: number;
  expires_in: number;
}

export interface DevicePollResult {
  status: string; // pending | authorized | denied | slow_down | expired | error
  detail: string | null;
  connection?: ProviderConnection;
}

/** Model-catalog vendor key → connect adapter ids relevant to that vendor.
 *  Drives the "connect account" hook inside the provider-setup editor. */
export const VENDOR_ADAPTERS: Record<string, string[]> = {
  // TASK-635: single `claude` login (full scope) feeds bridge inference AND
  // the usage panel — supersedes the old claude-sub / claude-usage dual flow.
  // TASK-825: `anthropic-api` is the raw-API-key alternative for users
  // without a Claude subscription.
  anthropic: ["claude", "anthropic-api", "anthropic-admin"],
  // TASK-825: raw platform API key, plus the Codex and app-authorized
  // ChatGPT subscription logins.
  openai: ["openai-api", "codex", "chatgpt-app"],
  // TASK-825: xAI API key powering the Grok clients (DB-first, env retired).
  // xai-management is its read-only balance key.
  xai: ["xai", "xai-management"],
  local: ["ollama", "llama-server"],
  github: ["github"],
  // TASK-822: API-key connection powering the claude-code bridge proxy.
  openrouter: ["openrouter"],
  // TASK-1476: bridge-proxy API keys stored encrypted instead of env.
  zai: ["zai"],
  kimi: ["kimi-coding"],
  moonshot: ["moonshot"],
};

/** `<base>-N` is a provider's Nth account or key; the first keeps the plain id. */
export function splitNumbered(id: string): { base: string; number: number } {
  const match = /^(.+)-([1-9][0-9]*)$/.exec(id);
  return match ? { base: match[1], number: Number(match[2]) } : { base: id, number: 1 };
}

/** The catalog vendor an account or key belongs to: `claude-2` → `anthropic`. */
export function vendorForAccount(id: string): string | undefined {
  const base = splitNumbered(id).base.replaceAll("_", "-");
  return Object.keys(VENDOR_ADAPTERS).find((vendor) => VENDOR_ADAPTERS[vendor].includes(base));
}

/** `claude`, or `claude-N` for a later Claude subscription (TASK-3033). */
export function isClaudeAccountId(id: string | null | undefined): boolean {
  return !!id && splitNumbered(id).base === "claude";
}

/** Catalog access path → the account that signs it in, for providers that can have several. */
const ACCESS_PATH_ACCOUNTS: Record<string, string> = {
  "anthropic-oauth": "claude",
  "anthropic-api": "anthropic-api",
  "openai-api": "openai-api",
  "openai-responses": "openai-api",
  "openrouter-anthropic": "openrouter",
  "openrouter-chat": "openrouter",
  "xai-chat": "xai",
  "xai-responses": "xai",
  "zai-anthropic": "zai",
  "kimi-coding-chat": "kimi-coding",
  "moonshot-anthropic": "moonshot",
};

/** The account a route signs in with, when its provider can have several. */
export function accountForAccessPath<T extends Pick<ProviderDescriptor, "id">>(
  accessPathKey: string | null | undefined, providers: readonly T[],
): T | undefined {
  const { base, number } = splitNumbered(accessPathKey ?? "");
  const account = ACCESS_PATH_ACCOUNTS[base];
  if (!account) return undefined;
  const id = number > 1 ? `${account}-${number}` : account;
  return providers.find((provider) => provider.id === id);
}

/**
 * Which account a route uses, in words: a Claude subscription's signed-in email
 * when it reads, else its label ("Claude account 2") (TASK-3103); an API key's
 * name once it has one or its provider has several. Undefined for a provider's
 * only, unnamed key, and for routes that can have one account.
 */
export function accountLabel(
  accessPathKey: string | null | undefined,
  providers: readonly Pick<ProviderDescriptor, "id" | "label" | "connection" | "key">[],
): string | undefined {
  const descriptor = accountForAccessPath(accessPathKey, providers);
  if (!descriptor) return undefined;
  const { key } = descriptor;
  if (key) {
    const several = providers.some((other) => other.key?.provider === key.provider && other.id !== descriptor.id);
    return several || key.name !== `Account ${key.number}` ? key.name : undefined;
  }
  if (!isClaudeAccountId(descriptor.id)) return undefined;
  const account = descriptor.connection?.account?.trim();
  // `account` may be an id or a plan tier ("max") shared by every account;
  // only an email identifies one.
  return account && account.includes("@") ? account : descriptor.label;
}

/** Whether provider `id` belongs in a vendor-scoped list of `wanted` adapters. */
export function adapterWanted(wanted: readonly string[], id: string): boolean {
  return wanted.includes(id) || wanted.includes(splitNumbered(id).base);
}

export function adaptersForVendor(vendor: string | null | undefined): string[] {
  if (!vendor) return [];
  return VENDOR_ADAPTERS[vendor.toLowerCase()] ?? [];
}

const BASE = "/api/chat/proxy/v1/providers";

const request = (path: string, init?: RequestInit) => requestJson<Record<string, unknown>>(`${BASE}${path}`, init);

function post(path: string, body?: unknown) {
  return request(path, {
    method: "POST",
    body: body ? JSON.stringify(body) : undefined,
  });
}

const askedBy = (botId?: string) => botId ? `?bot_id=${encodeURIComponent(botId)}` : "";

export const providersApi = {
  list: async (): Promise<ProviderDescriptor[]> =>
    (await request("")).providers as ProviderDescriptor[],

  // TASK-3033: another Claude subscription slot; connect it like the first.
  addClaudeAccount: () =>
    post("/claude/accounts") as Promise<{ provider_id: string; access_path: string; label: string }>,

  // CLI-driven OAuth (claude): start → paste code → complete.
  startCliLogin: (id: string) =>
    post(`/${id}/login/start`) as Promise<CliLoginStart & Record<string, unknown>>,
  completeCliLogin: (id: string, sessionId: string, code: string) =>
    post(`/${id}/login/complete`, { session_id: sessionId, code }),

  // Own-app browser OAuth: callback stays in the protected connection form.
  startBrowserLogin: (id: string) =>
    post(`/${id}/browser/start`) as Promise<CliLoginStart & Record<string, unknown>>,
  completeBrowserLogin: (id: string, sessionId: string, callbackUrl: string) =>
    post(`/${id}/browser/complete`, { session_id: sessionId, callback_url: callbackUrl }),
  cancelBrowserLogin: (id: string, sessionId: string) =>
    post(`/${id}/browser/cancel`, { session_id: sessionId }),

  // Device OAuth (github): start → user enters code on the provider site → poll.
  startDeviceFlow: (id: string) =>
    post(`/${id}/connect/start`) as Promise<DeviceFlowStart & Record<string, unknown>>,
  pollDeviceFlow: (id: string, deviceCode: string, userCode?: string) =>
    post(`/${id}/connect/poll`, { device_code: deviceCode, ...(userCode ? { user_code: userCode } : {}) }) as Promise<
      DevicePollResult & Record<string, unknown>
    >,

  // API key (openrouter, any future api_key adapter): validate + persist.
  // `botId`: the bot whose form asked for the key, for the server's record.
  setApiKey: (id: string, apiKey: string, botId?: string) =>
    post(`/${id}/connect/api-key${askedBy(botId)}`, { api_key: apiKey }),
  // TASK-4548: another key of the same provider, with its own name, credit and spend.
  addKey: (id: string, key: { name: string; api_key: string; credits?: { amount_usd: number; expires_at: number | null }[] }, botId?: string) =>
    post(`/${splitNumbered(id).base}/keys${askedBy(botId)}`, key) as Promise<{ provider_id: string; key: ProviderKey; background_model: string | null }>,
  renameKey: (id: string, name: string) =>
    request(`/${id}/key`, { method: "PATCH", body: JSON.stringify({ name }) }),

  // Server URL (+ optional key) for self-hosted providers (auth method "endpoint").
  setEndpoint: (id: string, url: string, apiKey?: string) =>
    post(`/${id}/connect/endpoint`, apiKey ? { url, api_key: apiKey } : { url }),

  disconnect: (id: string) => request(`/${id}`, { method: "DELETE" }),
};

/**
 * Provider credential health (TASK-637), read from the one system-health
 * query (TASK-2104): provider accounts are HealthCheck rows of kind
 * `provider`, run on the server's timer. There is no separate poll; the nav
 * chip, Needs you, quota surfaces and chat error cards all read this.
 */
export function useProviderHealth() {
  const { data } = useSystemHealth();
  const client = useQueryClient();
  const health = useMemo<ProviderHealthEntry[] | null>(() => data
    ? data.checks.flatMap((check) => check.provider
      ? [{ ...check.provider, label: check.name || check.provider.label, critical: check.critical, muted: check.muted }]
      : [])
    : null, [data]);
  const problems = alertingProblems(health);
  /** Explicit refresh (e.g. after a reconnect): ask the server to run now. */
  const refresh = useCallback(async () => {
    try {
      client.setQueryData(HEALTH_QUERY_KEY, await fetchSystemHealth(true));
    } catch {
      // The shared poll picks it up on its next tick.
    }
  }, [client]);
  return {
    health,
    problems,
    worst: problems.some((p) => p.state === "broken")
      ? ("broken" as const)
      : problems.length
        ? ("warning" as const)
        : null,
    refresh,
  };
}

/** Fetch all provider connection descriptors once per mount + manual refresh. */
export function useProviders() {
  const [providers, setProviders] = useState<ProviderDescriptor[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setProviders(await providersApi.list());
    } catch (e) {
      setError(failureText(e) ?? "failed to load providers");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void refresh(), 0);
    return () => clearTimeout(t);
  }, [refresh]);

  return { providers, loading, error, refresh };
}
