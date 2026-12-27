/**
 * Sign-in settings (TASK-1467 §4): the AuthSettings singleton, or its
 * defaults when the row doesn't exist yet. `revision` changes whenever an
 * owner/admin edits the row; getAuth() rebuilds its instance on a change.
 *
 * Read through a short cache so a request doesn't cost a query; an edit
 * takes effect within CACHE_TTL_MS on every process.
 */

import type { HomeNetworkConfig } from "@/lib/wire/settings";
import type { PrismaClient } from "@prisma/client";
import { parseOidcProviders, type OidcProvider } from "./oidc";
import { HOME_NETWORK_OFF, storedHomeNetwork } from "./homeNetwork";

export interface AuthSettingsSnapshot {
  revision: number;
  passwordEnabled: boolean;
  trustedProxies: string[];
  oidcProviders?: OidcProvider[];
  homeNetwork?: HomeNetworkConfig;
}

export const DEFAULT_AUTH_SETTINGS: AuthSettingsSnapshot = {
  revision: 0,
  passwordEnabled: true,
  trustedProxies: [],
  oidcProviders: [],
  homeNetwork: HOME_NETWORK_OFF,
};

const CACHE_TTL_MS = 5_000;

type SettingsDb = Pick<PrismaClient, "authSettings">;

function storedOidcProviders(value: unknown): OidcProvider[] {
  try { return parseOidcProviders(value ?? []); } catch {
    // A legacy/manual bad federation setting must not lock out local recovery.
    // Configuration PUTs still use the strict parser and reject the same input.
    console.warn("[auth] Invalid OIDC metadata ignored; local sign-in remains enabled");
    return [];
  }
}

export function createSettingsReader(db: () => SettingsDb, now: () => number = Date.now) {
  let cached: { value: AuthSettingsSnapshot; at: number } | null = null;

  return {
    async get(): Promise<AuthSettingsSnapshot> {
      if (cached && now() - cached.at < CACHE_TTL_MS) return cached.value;
      const row = await db().authSettings.findUnique({ where: { id: "singleton" } });
      const value: AuthSettingsSnapshot = row
        ? {
          revision: row.revision,
          passwordEnabled: row.passwordEnabled,
          trustedProxies: [...(row.trustedProxies ?? [])],
          oidcProviders: storedOidcProviders(row.oidcProviders),
          homeNetwork: storedHomeNetwork(row.homeNetwork),
        }
        : DEFAULT_AUTH_SETTINGS;
      cached = { value, at: now() };
      return value;
    },
    invalidate() {
      cached = null;
    },
  };
}
