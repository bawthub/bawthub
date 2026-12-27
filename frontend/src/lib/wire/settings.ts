/** What the Settings routes return and the Settings pages read. Types only. */

/** A connected app the user allowed (/api/auth/connected-apps). */
export interface ConnectedApp {
  clientId: string;
  name: string | null;
  scopes: string[];
  connectedAt: string | null;
}

/** Sign-in without a password on the home network. */
export interface HomeNetworkConfig {
  enabled: boolean;
  cidrs: string[];
  excludedUserIds: string[];
  allowedHosts: string[];
}

// Name service (/api/system/name-service)

export type NameStatus = "active" | "suspended" | "deleted";

export type IssuedName = {
  id: string;
  name: string;
  aliases: string[];
  status: NameStatus;
  created: number | null;
  seen: number | null;
  country: string | null;
  ip: string | null;
  reason: string | null;
  changed: number | null;
  /** TASK-3220: a deleted name the operator freed for anyone to claim. */
  released?: boolean;
};

export type NamePolicy = { blocked: string[]; reserved: string[]; disclaimer: string };

// Updates (/api/system/updates)

export type UpdateChannel = "stable" | "preview";

export type UpdateStatus =
  /** The feed was never asked. */
  | "not_checked"
  /** The feed couldn't be read. */
  | "unavailable"
  /** The feed has no eligible release for this channel. */
  | "no_eligible_release"
  /** This install doesn't know its own version (dev build or older install). */
  | "installed_unknown"
  | "update_available"
  | "up_to_date";

export type SkillBundle = { revision: string; skills: string[] };
export type BridgeSkillBundle = { slot: string; backend: string; status: string; bundle: SkillBundle | null };
export type SkillBundles = { app: SkillBundle | null; bridges: BridgeSkillBundle[] };
