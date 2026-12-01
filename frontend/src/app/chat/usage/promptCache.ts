type SdkTtl = "5m" | "1h" | "unset" | "not_applicable";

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
