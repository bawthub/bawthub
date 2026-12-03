import { messageTimestampToEpochSeconds } from "../chatTimestamps";

type SdkTtl = "5m" | "1h" | "unset" | "not_applicable";

/** Anthropic's prompt-cache default when the SDK option was left unset. */
const DEFAULT_TTL_MS = 300_000;
const TTL_MS: Record<"5m" | "1h", number> = { "5m": 300_000, "1h": 3_600_000 };

/**
 * End of a turn's prompt-cache reuse window from its recorded SDK TTL:
 * the bridge's native estimate when present, else turn end + TTL ("unset"
 * means the 5-minute default). Proxy routes and turns without a recorded
 * TTL have no window (null).
 */
export function cacheReuseUntilMs(promptCache: unknown, completedAt?: string | number): number | null {
  const cache = parsePromptCache(promptCache);
  if (!cache || cache.ttl === "not_applicable") return null;
  if (cache.estimateMs != null) return cache.estimateMs;
  const endSeconds = messageTimestampToEpochSeconds(completedAt);
  if (endSeconds == null) return null;
  return Math.round(endSeconds * 1000) + (cache.ttl === "unset" ? DEFAULT_TTL_MS : TTL_MS[cache.ttl]);
}

export function parsePromptCache(value: unknown): { ttl: SdkTtl; estimateMs: number | null } | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const ttl = raw.sdk_ttl;
  if (ttl !== "5m" && ttl !== "1h" && ttl !== "unset" && ttl !== "not_applicable") return null;
  if ((ttl === "not_applicable") !== (raw.route === "proxy")) return null;
  if (raw.route !== "proxy" && raw.route !== "native" && raw.route !== "legacy_native") return null;
  const until = raw.estimated_reuse_until_ms;
  const observed = raw.observed_at_ms;
  const ttlMs = ttl === "5m" ? 300_000 : ttl === "1h" ? 3_600_000 : 0;
  const estimateMs = raw.route === "native" && ttlMs > 0 && typeof until === "number"
    && Number.isSafeInteger(until) && until > 0 && until <= 8_640_000_000_000_000
    && typeof observed === "number" && Number.isSafeInteger(observed) && observed > 0
    && until - observed === ttlMs ? until : null;
  return { ttl, estimateMs };
}
