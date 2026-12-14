import type { QueryClient } from "@tanstack/react-query";
import { BOTS_QUERY_KEY, fetchBots } from "@/lib/useBots";
import { takeBootUserCount } from "@/lib/auth/bootAuth";

export interface FirstRunSnapshot {
  botCount: number | null;
  userCount: number | null;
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
  if (snapshot.botCount === 0 || snapshot.userCount === 0) {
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

/**
 * What the Welcome step reports. Bots are what make an install "set up": an
 * install whose only state is its administrator (often created by the
 * installer just before /setup opens) is still a first run.
 */
export type WelcomeKind = "existing" | "admin-ready" | "clean" | "checking";

export function welcomeKind(users: number | null, bots: number | null): WelcomeKind {
  if ((bots ?? 0) > 0) return "existing";
  if (bots === 0) return (users ?? 0) > 0 ? "admin-ready" : users === 0 ? "clean" : "checking";
  return (users ?? 0) > 0 ? "existing" : "checking";
}

/**
 * Finalize copy for a single custom bot versus the starter lineup. The setup
 * backend picks which lineup bot opens the guided chat, so lineup copy never
 * names or counts bots.
 */
export function finalizeCopy(lineup: boolean): { guide: string; kept: string } {
  return lineup
    ? {
        guide: "One of your new bots will start the first chat and ask what you want to do. No repo needed.",
        kept: "Your bot selection and other choices are kept.",
      }
    : {
        guide: "Your bot will start the first chat and ask what you want to do. No repo needed.",
        kept: "Your bot name, icon, prompt and other choices are kept.",
      };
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

  return getFirstRunStatus({ botCount, userCount });
}
