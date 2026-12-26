/**
 * Selected user — the ONE client reader/writer of "who am I acting as"
 * (TASK-1337).
 *
 * dev.bawthub.com has no identity proxy, so the client names its user. That
 * choice is persisted as a versioned record and is never trusted as-is: every
 * load re-validates it against the live `entity_type=user` profile list, and
 * an unknown, malformed or deleted id is cleared so UserGate asks again.
 *
 * Writes go three places, all from here:
 *   - localStorage `bawthub-selected-user` → `{"v":1,"id":"<entity_id>"}`
 *   - the `bawthub-subject` cookie, so every same-origin request (fetch,
 *     EventSource, <img>) carries the subject the Hono user guard validates
 *   - the zustand `selectedUser` mirror that existing components read
 *
 * An authenticated identity (prod Authelia → /api/chat/auth entity_id)
 * always wins; it is adopted without a stored record.
 */

import { useAppStore } from "@/lib/useAppStore";
import { dropDeviceSubscription } from "@/lib/notifications/webPush";
import { noteGateAuth, primeBootUserCount, takeBootAuthForGate } from "@/lib/auth/bootAuth";
import { RequestError } from "@/lib/requestError";

export const SELECTED_USER_KEY = "bawthub-selected-user";
export const SELECTED_USER_VERSION = 1;
export const SUBJECT_COOKIE = "bawthub-subject";
/** Shared with server/lib/identity/userDirectory.ts USER_ID_RE. */
export const USER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
/** llm-bawt's built-in profiles (placeholder + background-job owner); never
 * pickable people. Mirrored by the server guard. */
export const RESERVED_USER_IDS: ReadonlySet<string> = new Set(["default", "system"]);
/** Response header the Hono guard sets on its 401 (server/lib/identity/userGuard.ts). */
export const USER_REQUIRED_HEADER = "x-bawthub-user-required";
export const USER_PROFILES_URL = "/api/chat/proxy/v1/profiles?entity_type=user";

export interface UserProfileSummary {
  id: string;
  displayName: string;
  email: string | null;
  avatar: string | null;
  avatarRender: string | null;
  color: string | null;
}

export type StoredSelection =
  | { kind: "none" }
  | { kind: "candidate"; id: string; legacy: boolean }
  | { kind: "invalid" };

const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

export function isValidUserId(value: unknown): value is string {
  return typeof value === "string" && USER_ID_RE.test(value) && !RESERVED_USER_IDS.has(value);
}

/** Parse a `/v1/profiles?entity_type=user` payload into pickable users. */
export function parseUserProfiles(payload: unknown): UserProfileSummary[] | null {
  const rows = (payload as { profiles?: unknown } | null)?.profiles;
  if (!Array.isArray(rows)) return null;
  const seen = new Set<string>();
  const users: UserProfileSummary[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const p = row as Record<string, unknown>;
    if (p.entity_type !== undefined && p.entity_type !== "user") continue;
    // Older backends omit the flag. Explicit service/malformed flags are not people.
    if (p.is_service !== undefined && p.is_service !== false) continue;
    const id = p.entity_id;
    if (!isValidUserId(id) || seen.has(id)) continue;
    seen.add(id);
    users.push({
      id,
      displayName: str(p.display_name) ?? id,
      email: str(p.email),
      avatar: str(p.avatar),
      avatarRender: str(p.avatar_render),
      color: str(p.color),
    });
  }
  return users;
}

/**
 * Parse the persisted record. A bare id string is the pre-TASK-1337 format and
 * is accepted only as a migration candidate (still validated against the
 * profile list); anything else that isn't a v1 record is invalid.
 */
export function parseStoredSelection(raw: string | null | undefined): StoredSelection {
  if (raw === null || raw === undefined || raw === "") return { kind: "none" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return isValidUserId(raw) ? { kind: "candidate", id: raw, legacy: true } : { kind: "invalid" };
  }
  if (typeof parsed === "string") {
    return isValidUserId(parsed) ? { kind: "candidate", id: parsed, legacy: true } : { kind: "invalid" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { kind: "invalid" };
  const record = parsed as Record<string, unknown>;
  if (record.v !== SELECTED_USER_VERSION || Object.keys(record).length !== 2) return { kind: "invalid" };
  return isValidUserId(record.id) ? { kind: "candidate", id: record.id, legacy: false } : { kind: "invalid" };
}

export function serializeSelection(id: string): string {
  return JSON.stringify({ v: SELECTED_USER_VERSION, id });
}

/** The profile for `id`, or null when it is not a live, pickable user. */
export function validateSelection(
  id: string | null | undefined,
  profiles: readonly UserProfileSummary[],
): UserProfileSummary | null {
  if (!isValidUserId(id)) return null;
  return profiles.find((p) => p.id === id) ?? null;
}

/** True for the Hono guard's 401, the signal to drop the selection. */
export function isUserRequiredResponse(res: Pick<Response, "status" | "headers">): boolean {
  return res.status === 401 && res.headers.get(USER_REQUIRED_HEADER) === "1";
}

export async function fetchUserProfiles(fetcher: typeof fetch = fetch): Promise<UserProfileSummary[]> {
  const res = await fetcher(USER_PROFILES_URL, { cache: "no-store", credentials: "same-origin" });
  if (!res.ok) throw new RequestError(`Couldn't load users (HTTP ${res.status})`, res.status);
  const users = parseUserProfiles(await res.json());
  if (!users) throw new Error("Couldn't load users (unexpected response)");
  return users;
}

export type SessionUser =
  /** Identity proxy named the user (prod); it wins over any stored pick. */
  | { kind: "authenticated"; id: string }
  /** Stored pick is a live user. */
  | { kind: "selected"; profile: UserProfileSummary }
  /** Nothing valid stored: the gate must ask. `discarded` = a stored value was rejected. */
  | { kind: "pick"; users: UserProfileSummary[]; discarded: boolean }
  /** No users exist yet: first-run setup creates one (FirstRunGate → /setup). */
  | { kind: "bootstrap" }
  /** The identity proxy signed someone in that no user profile matches; picking can't fix it. */
  | { kind: "unresolved" };

/**
 * Decide who this page load acts as. Throws when identity or the user
 * directory can't be read, so the gate shows an error + retry instead of
 * ever falling through to the app.
 */
export async function resolveSessionUser(
  stored: StoredSelection,
  fetcher: typeof fetch = fetch,
): Promise<SessionUser> {
  const live = fetcher === globalThis.fetch;
  let primed = live ? takeBootAuthForGate() : null;
  if (!primed) {
    const authRes = await fetcher("/api/chat/auth", { cache: "no-store", credentials: "same-origin" });
    if (!authRes.ok) throw new RequestError(`Couldn't check sign-in (HTTP ${authRes.status})`, authRes.status);
    primed = (await authRes.json()) as Record<string, unknown>;
    if (live) noteGateAuth(primed);
  }
  const auth = primed as { entity_id?: unknown; user?: unknown; identity_unresolved?: unknown };
  // Mirrors authMiddleware: a resolved entity_id, else a non-email proxy user.
  for (const candidate of [auth.entity_id, auth.user]) {
    if (typeof candidate === "string" && USER_ID_RE.test(candidate)) return { kind: "authenticated", id: candidate };
  }
  if (auth.identity_unresolved === true) return { kind: "unresolved" };

  const users = await fetchUserProfiles(fetcher);
  if (live) primeBootUserCount(users.length);
  if (users.length === 0) return { kind: "bootstrap" };
  if (stored.kind === "candidate") {
    const profile = validateSelection(stored.id, users);
    if (profile) return { kind: "selected", profile };
  }
  return { kind: "pick", users, discarded: stored.kind !== "none" };
}

// ── Browser side effects ────────────────────────────────────────────────

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

// SameSite=Lax, not Strict: an OAuth provider (Google for YouTube/Gmail)
// redirects back to an integration callback as a cross-site top-level GET,
// and Strict would drop the pick there, so userGuard answers user_required.
// Lax still withholds it from cross-site subresources and POSTs; picker mode
// is unauthenticated LAN-only anyway (any LAN caller may send the header).
function writeCookie(id: string | null): void {
  if (typeof document === "undefined") return;
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = id
    ? `${SUBJECT_COOKIE}=${encodeURIComponent(id)}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`
    : `${SUBJECT_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
}

export function readStoredSelection(): StoredSelection {
  try {
    return parseStoredSelection(storage()?.getItem(SELECTED_USER_KEY));
  } catch {
    return { kind: "invalid" };
  }
}

type Listener = () => void;
const listeners = new Set<Listener>();

/** Fires when the selection is cleared because the server demanded a user. */
export function onUserRequired(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Persist a validated profile as the active user. */
export function commitSelection(profile: UserProfileSummary): void {
  try {
    storage()?.setItem(SELECTED_USER_KEY, serializeSelection(profile.id));
  } catch {
    // Storage disabled: the cookie + in-memory store still carry this session.
  }
  writeCookie(profile.id);
  useAppStore.getState().setSelectedUser(profile.id);
}

// Set once UserGate adopts an identity-proxy actor. The server binds every
// request to that actor, so no client-side pick may replace it.
let authenticatedActor: string | null = null;

/** True when this page load acts as an identity-proxy (signed-in) user. */
export function isAuthenticatedSession(): boolean {
  return authenticatedActor !== null;
}

/** Adopt an authenticated identity: it wins over any stored pick. */
export function adoptAuthenticatedUser(entityId: string): void {
  authenticatedActor = entityId;
  try {
    storage()?.removeItem(SELECTED_USER_KEY);
  } catch {
    // ignore
  }
  writeCookie(null);
  useAppStore.getState().setSelectedUser(entityId);
}

export function clearSelection(): void {
  authenticatedActor = null;
  try {
    storage()?.removeItem(SELECTED_USER_KEY);
  } catch {
    // ignore
  }
  writeCookie(null);
  useAppStore.getState().setSelectedUser("");
}

/** The server rejected our subject: forget it and reopen the gate. */
export function requireUserSelection(): void {
  clearSelection();
  for (const listener of [...listeners]) listener();
}

/**
 * Switch to `id` only if it is a live user right now (AppMainNav switcher,
 * `?user=`, setup's freshly created admin). Returns the profile, or null.
 * Always null while signed in: the authenticated actor can't be replaced.
 */
export async function selectUserById(
  id: string,
  fetcher: typeof fetch = fetch,
): Promise<UserProfileSummary | null> {
  if (authenticatedActor !== null) return null;
  const profile = validateSelection(id, await fetchUserProfiles(fetcher));
  if (profile) {
    const previous = useAppStore.getState().selectedUser;
    // Push belongs to the browser, not the user: stop the previous user's
    // pushes here before the subject changes (every switch path comes through).
    if (previous && previous !== profile.id) await dropDeviceSubscription();
    commitSelection(profile);
  }
  return profile;
}
