// Presentation metadata for the model-provider buckets that ModelSelect groups
// on. The provider KEYS + derivation live in agentHarness.ts (providerForModel)
// — the single source of truth; this module only decides how each bucket LOOKS
// (label, sort order, accent, icon). Keep the two in sync: every ModelProvider
// key must have an entry here.

import type { ModelProvider } from "@/lib/agentHarness";
import BrandProviderIcon from "@/app/models/ProviderIcon";

export interface ProviderMeta {
  /** Group header label. */
  label: string;
  /** Sort order — native Anthropic first, then the proxied upstreams, then local. */
  order: number;
  /** Brand-ish accent (used for the icon chip + header tint). */
  accent: string;
  /** Compact glyph shown in the icon chip. Plain unicode → renders in any font. */
  glyph: string;
}

export const PROVIDER_META: Record<ModelProvider, ProviderMeta> = {
  anthropic: { label: "Claude", order: 0, accent: "#D97757", glyph: "✳" },
  zai: { label: "z.ai", order: 1, accent: "#6366F1", glyph: "Z" },
  kimi: { label: "Kimi", order: 2, accent: "#38BDF8", glyph: "K" },
  openai: { label: "OpenAI", order: 3, accent: "#10A37F", glyph: "◎" },
  grok: { label: "Grok", order: 4, accent: "#9CA3AF", glyph: "X" },
  codex: { label: "Codex", order: 5, accent: "#10A37F", glyph: "»" },
  google: { label: "Google", order: 6, accent: "#4285F4", glyph: "G" },
  openrouter: { label: "OpenRouter", order: 7, accent: "#818CF8", glyph: "◈" },
  local: { label: "Local", order: 8, accent: "#64748B", glyph: "▦" },
  "ollama-cloud": { label: "Ollama Cloud", order: 9, accent: "#64748B", glyph: "▦" },
  other: { label: "Other", order: 10, accent: "#64748B", glyph: "•" },
};

/**
 * Display name for an access-path VENDOR key (`access_paths.vendor` /
 * `models.vendor`). This is the company/service name — distinct from the
 * PROVIDER_META bucket labels above, which name picker groups ("Claude").
 * Single source of truth: every surface that shows a vendor key to the user
 * (catalog admin headers, Add Model tiles, the bot editor routing cascade)
 * must go through this instead of hand-rolling its own map.
 */
const VENDOR_LABELS: Record<string, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  xai: "xAI",
  zai: "z.ai",
  kimi: "Kimi For Coding",
  moonshot: "Moonshot",
  openrouter: "OpenRouter",
  google: "Google",
  local: "Local",
  "ollama-cloud": "Ollama Cloud",
  custom: "Custom",
};

export function providerDisplayName(vendor: string | null | undefined): string {
  const key = (vendor ?? "").trim();
  return VENDOR_LABELS[key.toLowerCase()] ?? key;
}

/** The shape all access-path label helpers need (subset of ModelAccessPath). */
export interface AccessPathLike {
  key?: string;
  vendor: string;
  protocol: string;
  auth_mechanism?: string | null;
  engine_kind?: string | null;
  /** Provider-owned billing capability; never inferred from auth or model prices. */
  billing_mode?: "subscription" | "metered" | "unknown";
}

const ENGINE_LABELS: Record<string, string> = {
  "llama-cpp": "llama.cpp",
  vllm: "vLLM",
  ollama: "Ollama",
};

/** One Ollama server has a route for chat bots and one for agents; the backend keeps their models in step. */
export const OLLAMA_CHAT_ACCESS = "ollama";
export const OLLAMA_AGENT_ACCESS = "ollama-anthropic";

export function isOllamaAccess(access: { key?: string | null; engine_kind?: string | null }): boolean {
  return access.engine_kind === "ollama" || access.key === OLLAMA_CHAT_ACCESS || access.key === OLLAMA_AGENT_ACCESS;
}

/** A llama.cpp server the user runs, connected by address. */
export const LLAMA_SERVER_ACCESS = "llama-server";

/** Models on the user's own hardware: a local engine, Ollama or a llama.cpp server. */
export function isLocalAccess(access: { key?: string | null; engine_kind?: string | null }): boolean {
  return Boolean(access.engine_kind) || isOllamaAccess(access) || access.key === LLAMA_SERVER_ACCESS;
}

/** An Ollama "-cloud" version is reached through the user's Ollama but runs, and is billed, on Ollama's servers. */
export function isOllamaCloudModel(model: string | null | undefined): boolean {
  return /[:-]cloud(@|$)/i.test(model ?? "");
}

/** Display vendor of an Ollama Cloud model. Never stored: its access path stays "local". */
export const OLLAMA_CLOUD = "ollama-cloud";

/** The vendor to show for a model on an access path: the stored one, except that Ollama's cloud models aren't local. */
export function displayVendor(
  access: { key?: string | null; vendor: string; engine_kind?: string | null },
  model: string | null | undefined,
): string {
  return isOllamaAccess(access) && isOllamaCloudModel(model) ? OLLAMA_CLOUD : access.vendor;
}

/** `displayVendor` for a catalog endpoint. */
export function endpointVendor(endpoint: {
  access_path_key?: string | null; access_vendor: string; engine_kind?: string | null;
  upstream_model_id?: string | null; model_key?: string | null;
}): string {
  return displayVendor(
    { key: endpoint.access_path_key, vendor: endpoint.access_vendor, engine_kind: endpoint.engine_kind },
    endpoint.upstream_model_id || endpoint.model_key,
  );
}

/** Eligibility as shown for a vendor: a cloud model on a working Ollama is connected, not local. */
export function shownEligibility<T extends { state: string }>(eligibility: T | null | undefined, vendor: string): T | null {
  return eligibility && vendor === OLLAMA_CLOUD && eligibility.state === "local" ? { ...eligibility, state: "ok" } : eligibility ?? null;
}

/** The key both routes of the one Ollama server share; any other access is its own connection. */
export function connectionKey<T extends string | null | undefined>(accessKey: T): T | typeof OLLAMA_CHAT_ACCESS {
  return accessKey === OLLAMA_AGENT_ACCESS ? OLLAMA_CHAT_ACCESS : accessKey;
}

/** The same connection, counting one Ollama server's two routes as one. */
export function isSameConnection(a: string | null | undefined, b: string | null | undefined): boolean {
  return connectionKey(a) === connectionKey(b);
}

/** Routes whose access-path key, not auth/protocol, names them. */
const NAMED_ACCESS_PATHS: Record<string, string> = {
  "openai-chatgpt-app": "ChatGPT app",
  "openai-oauth": "Codex subscription",
  [OLLAMA_CHAT_ACCESS]: "Ollama",
  [OLLAMA_AGENT_ACCESS]: "Ollama",
  [LLAMA_SERVER_ACCESS]: "llama.cpp server",
};

export function namedAccessPathLabel(key: string | null | undefined): string | null {
  return (key && NAMED_ACCESS_PATHS[key]) || null;
}

/**
 * Short qualifier distinguishing multiple routes of the same vendor:
 * local runtime > subscription auth > wire protocol. Never leaks the raw
 * access-path key (that's how "Openrouter Anthropic" happened).
 */
export function accessPathQualifier(access: AccessPathLike): string {
  if (access.engine_kind) return ENGINE_LABELS[access.engine_kind] ?? access.engine_kind;
  const named = namedAccessPathLabel(access.key);
  if (named) return named;
  if (access.auth_mechanism === "oauth") return "Subscription";
  if (access.protocol === "responses") return "Responses API";
  if (access.protocol === "anthropic-messages") return "Messages API";
  return "Chat API";
}

/** Full route label: "OpenRouter · Messages API", "Anthropic · Subscription", or just "Ollama Cloud". */
export function accessPathDisplay(access: AccessPathLike): string {
  if (access.vendor === OLLAMA_CLOUD) return providerDisplayName(OLLAMA_CLOUD);
  return `${providerDisplayName(access.vendor)} · ${accessPathQualifier(access)}`;
}

/** Sort key for a provider bucket (unknown → last). */
export function providerOrder(provider: ModelProvider): number {
  return PROVIDER_META[provider]?.order ?? 99;
}

/**
 * A small accent-tinted chip carrying the provider's glyph. Purely decorative
 * (`aria-hidden`) — the header/trigger text carries the real label.
 */
export function ProviderIcon({
  provider,
  size = 15,
}: {
  provider: ModelProvider;
  size?: number;
}) {
  const meta = PROVIDER_META[provider] ?? PROVIDER_META.other;
  const brandProvider = provider === "grok" ? "xai" : provider === "codex" ? "openai" : provider;
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center justify-center rounded-[5px] font-semibold leading-none"
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.62),
        color: meta.accent,
        background: `color-mix(in srgb, ${meta.accent} 18%, transparent)`,
        boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${meta.accent} 34%, transparent)`,
      }}
    >
      <BrandProviderIcon provider={brandProvider} className="h-[68%] w-[68%]" />
    </span>
  );
}
