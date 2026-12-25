/** Public surface destinations are deployment configuration, not hostname guesses. */
export const PRODUCTION_URL_KEY = "bawthub.production_url";

export function publicSurfaceUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function productionUrlFromSettings(payload: unknown): string | null {
  const rows = (payload as { settings?: unknown } | null)?.settings;
  if (!Array.isArray(rows)) return null;
  const row = rows.find((r) => r?.scope_type === "global" && r?.scope_id === "*" && r?.key === PRODUCTION_URL_KEY);
  return publicSurfaceUrl(row?.value);
}

/** Exact-key read: no bot overrides or unrelated settings are needed by the UI. */
export async function fetchProductionUrl(): Promise<string | null> {
  const params = new URLSearchParams({ scope_type: "global", scope_id: "*", key: PRODUCTION_URL_KEY });
  const res = await fetch(`/api/chat/proxy/v1/settings/all?${params}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Couldn't load production URL (${res.status})`);
  return productionUrlFromSettings(await res.json());
}
