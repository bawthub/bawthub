/**
 * The one place BawtHub learns how to reach the Unraid GraphQL API
 * (TASK-1476): the llm-bawt `integration/unraid` connection, or, only when
 * llm-bawt has none configured, the deprecated UNRAID_URL / UNRAID_API_KEY
 * env vars. A connection that exists but is unusable throws
 * ConnectionUnavailable and never falls back to env.
 */

import { noteLegacyEnv, requireField, resolveConnection, type ConnectionClient } from "./connections";

const KEY = "integration/unraid" as const;
/** Generic local default when nothing names the server (pre-existing behavior). */
export const DEFAULT_UNRAID_URL = "http://127.0.0.1";

export interface UnraidConfig {
  url: string;
  /** null when no key is configured anywhere: the feature reports "not configured". */
  apiKey: string | null;
}

export async function resolveUnraidConfig(
  opts: { client?: ConnectionClient; env?: NodeJS.ProcessEnv } = {},
): Promise<UnraidConfig> {
  const env = opts.env ?? process.env;
  const resolved = await resolveConnection<UnraidConfig>(KEY, {
    client: opts.client,
    fromConnection: (conn) => ({
      url: requireField(KEY, conn, "meta", "url"),
      apiKey: requireField(KEY, conn, "secret", "api_key"),
    }),
    fromEnv: () => {
      noteLegacyEnv(KEY, ["UNRAID_URL", "UNRAID_API_KEY"], env);
      return { url: env.UNRAID_URL?.trim() || DEFAULT_UNRAID_URL, apiKey: env.UNRAID_API_KEY?.trim() || null };
    },
  });
  return resolved ?? { url: DEFAULT_UNRAID_URL, apiKey: null };
}

export const UNRAID_NOT_CONFIGURED = "Unraid is not configured";
