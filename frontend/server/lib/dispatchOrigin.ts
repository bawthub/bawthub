export const DISPATCH_URL_OVERRIDE_KEY = "agent.dispatch_url_override";

type RuntimeSettingsResponse = {
  settings?: Array<{ key?: unknown; value?: unknown }>;
};

type ResolveDispatchOriginOptions = {
  llmUrl: string;
  fallbackOrigin: string;
  fetchImpl?: typeof fetch;
};

export function normalizeDispatchOrigin(value: unknown): string | null {
  if (typeof value !== "string") return null;

  const trimmed = value.trim();
  if (!trimmed) return null;

  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password || url.search || url.hash) return null;
    if (!/^\/*$/.test(url.pathname)) return null;

    return url.origin;
  } catch {
    return null;
  }
}

export async function resolveDispatchOrigin({
  llmUrl,
  fallbackOrigin,
  fetchImpl = fetch,
}: ResolveDispatchOriginOptions): Promise<string> {
  const normalizedFallback = normalizeDispatchOrigin(fallbackOrigin) ?? fallbackOrigin;

  try {
    const response = await fetchImpl(`${llmUrl}/v1/settings?scope_type=global`, {
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) return normalizedFallback;

    const payload = (await response.json()) as RuntimeSettingsResponse;
    const override = payload.settings?.find(
      (item) => item.key === DISPATCH_URL_OVERRIDE_KEY,
    )?.value;

    return normalizeDispatchOrigin(override) ?? normalizedFallback;
  } catch {
    return normalizedFallback;
  }
}

export function buildDispatchUrl(origin: string, path: string): string {
  const normalizedOrigin = normalizeDispatchOrigin(origin) ?? origin.replace(/\/+$/, "");
  return `${normalizedOrigin}/${path.replace(/^\/+/, "")}`;
}
