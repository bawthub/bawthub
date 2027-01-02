import type { QueryClient } from "@tanstack/react-query";
import { BOTS_QUERY_KEY, fetchBots } from "@/lib/useBots";
import { takeBootUserCount } from "@/lib/auth/bootAuth";

export interface FirstRunSnapshot {
  botCount: number | null;
  userCount: number | null;
  /** False only when someone who isn't an admin finds no bots or no user profile: setup isn't theirs to do. */
  canSetUp?: boolean;
}

export type FirstRunStatus =
  | { state: "configured"; snapshot: FirstRunSnapshot }
  | { state: "setup-required"; snapshot: FirstRunSnapshot }
  | { state: "unavailable"; snapshot: FirstRunSnapshot };

function arrayLength(value: unknown): number | null {
  return Array.isArray(value) ? value.length : null;
}

export function userProfileCount(value: unknown): number | null {
  if (!Array.isArray(value)) return null;

  return value.filter((profile) => {
    if (!profile || typeof profile !== "object") return false;
    const entityId = (profile as Record<string, unknown>).entity_id;
    return typeof entityId === "string" && entityId.length > 0 && entityId !== "default";
  }).length;
}

export function getFirstRunStatus(snapshot: FirstRunSnapshot): FirstRunStatus {
  if ((snapshot.userCount === 0 || snapshot.botCount === 0) && snapshot.canSetUp !== false) {
    return { state: "setup-required", snapshot };
  }

  if (snapshot.botCount === null || snapshot.userCount === null) {
    return { state: "unavailable", snapshot };
  }

  return { state: "configured", snapshot };
}

/** A fresh tenant must save a user; existing tenants may revisit /setup. */
/** After the first bot is created, enter the app unless setup is definitely still required. */
export function shouldLeaveSetup(status: FirstRunStatus): boolean {
  return status.state !== "setup-required";
}

export function hasInitialAdmin(savedNow: boolean, knownUserCount: number | null): boolean {
  return savedNow || (knownUserCount !== null && knownUserCount > 0);
}

/** What the last step says when a connection has to be fixed first. */
export function keptCopy(lineup: boolean): string {
  return lineup ? "Your bot selection and other choices are kept." : "Your bot name, icon, prompt and other choices are kept.";
}

async function fetchCount(
  url: string,
  key: "data" | "profiles",
  count: (value: unknown) => number | null = arrayLength,
): Promise<number | null> {
  try {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) return null;

    const payload = (await response.json()) as Record<string, unknown>;
    return count(payload[key]);
  } catch {
    return null;
  }
}

/**
 * Whether to send this person to setup when they see no bots or no user profile.
 * Every bot may be private (TASK-4325), and a member may have no profile of their
 * own (TASK-4766). With no profiles, a visitor who hasn't signed in may be the
 * first administrator, so only a signed-in member is kept out.
 */
async function maySetUp(noUsers: boolean): Promise<boolean> {
  try {
    const response = await fetch("/api/admin-access", { cache: "no-store" });
    if (!response.ok || (await response.json() as { isAdmin?: unknown }).isAdmin !== false) return true;
    if (!noUsers) return false;
    const auth = await fetch("/api/chat/auth", { cache: "no-store" });
    return !auth.ok || (await auth.json() as { sign_in?: unknown }).sign_in !== "user";
  } catch {
    return true;
  }
}

/**
 * The profiles API does not expose tenant roles yet, so the first non-default
 * user profile is the current first-admin marker. When auth gains an explicit
 * admin role, only this detector needs to change; the route gate stays the same.
 */
export async function detectFirstRun(queryClient?: QueryClient): Promise<FirstRunStatus> {
  // TASK-3197: the app gate fills the shared bots cache (useBots reuses it) and
  // takes the user count UserGate just read, so page load reads each once.
  // /setup passes no client and always reads fresh.
  const knownUsers = queryClient ? takeBootUserCount() : undefined;
  const [botCount, userCount] = await Promise.all([
    queryClient
      ? queryClient
          .fetchQuery({ queryKey: BOTS_QUERY_KEY, queryFn: fetchBots,
            // A cached empty roster may predate the first bot: never trust it.
            staleTime: (query) => ((query.state.data as unknown[] | undefined)?.length ? 5 * 60_000 : 0) })
          .then((bots) => bots.length, () => null)
      : fetchCount("/api/chat/bots", "data"),
    knownUsers !== undefined
      ? Promise.resolve(knownUsers)
      : fetchCount(
          "/api/chat/proxy/v1/profiles?entity_type=user",
          "profiles",
          userProfileCount,
        ),
  ]);

  const canSetUp = (botCount !== 0 && userCount !== 0) || await maySetUp(userCount === 0);
  return getFirstRunStatus({ botCount, userCount, canSetUp });
}
