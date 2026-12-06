/**
 * Live avatar service URL (TASK-2825).
 *
 * Stored as the global runtime setting `avatarServiceUrl` (the same llm-bawt
 * settings store the Settings pages edit through /api/llm/settings), with env
 * AVATAR_SERVICE_URL as the fallback for installs that never saved one.
 *
 * Precedence: a saved setting wins over env, and a saved empty value turns the
 * feature off even when env is set. When the setting store can't be read, env
 * applies. Read through a short cache so proxied requests don't each cost a
 * settings round trip.
 */
import { resolveLlmUrl } from "./llmUrl";

export const AVATAR_SERVICE_URL_KEY = "avatar.service_url";

const CACHE_TTL_MS = 5_000;

type RuntimeSettingsResponse = { settings?: Array<{ key?: unknown; value?: unknown }> };

/** `undefined` = no saved setting (or the store is unreachable); string = saved value. */
export type SettingReader = () => Promise<string | undefined>;

export function normalizeServiceUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password || url.search || url.hash) return null;
  } catch {
    return null;
  }
  return trimmed.replace(/\/+$/, "");
}

/** Pure precedence rule: saved setting (even empty) beats env. */
export function pickServiceUrl(setting: string | undefined, env: string | undefined): string | null {
  if (setting !== undefined) return normalizeServiceUrl(setting);
  return normalizeServiceUrl(env);
}

export function llmSettingReader(fetchImpl: typeof fetch = fetch, llmUrl: () => Promise<string> = resolveLlmUrl): SettingReader {
  return async () => {
    try {
      const base = await llmUrl();
      const res = await fetchImpl(`${base}/v1/settings?scope_type=global`, {
        cache: "no-store",
        signal: AbortSignal.timeout(3_000),
      });
      if (!res.ok) return undefined;
      const body = (await res.json()) as RuntimeSettingsResponse;
      const hit = body.settings?.find((s) => s.key === AVATAR_SERVICE_URL_KEY);
      if (!hit) return undefined;
      return typeof hit.value === "string" ? hit.value : "";
    } catch {
      return undefined;
    }
  };
}

export function createServiceUrlResolver(
  read: SettingReader = llmSettingReader(),
  env: () => string | undefined = () => process.env.AVATAR_SERVICE_URL,
  now: () => number = Date.now,
) {
  let cached: { value: string | null; at: number } | null = null;
  return {
    async get(): Promise<string | null> {
      if (cached && now() - cached.at < CACHE_TTL_MS) return cached.value;
      const value = pickServiceUrl(await read(), env());
      cached = { value, at: now() };
      return value;
    },
    clear(): void {
      cached = null;
    },
  };
}
