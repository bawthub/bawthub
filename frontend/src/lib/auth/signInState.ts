/**
 * Sign-in state for this page load (TASK-1467 slice 2b).
 *
 * The identity probe GET /api/chat/auth reports `sign_in`:
 *   "off"         → legacy identity, UserGate's business
 *   "user"        → signed in
 *   "unavailable" → sessions on but can't be checked yet (no signing secret)
 *   "none"        → not signed in; GET /api/setup/owner says whether an owner
 *                   exists (done → sign in, anything else → owner setup)
 */

import { primeBootAuth } from "./bootAuth";

export type OwnerSetupState = "absent" | "pending" | "claimed";

export type SignInState =
  /** Sessions are off for this deployment: identity is UserGate's business. */
  | { kind: "legacy" }
  /** A signed-in session: UserGate adopts its user from /api/chat/auth. */
  | { kind: "signed-in" }
  /** Sessions are on but can't be checked yet (no signing secret). */
  | { kind: "unavailable" }
  /** No owner yet: first-run setup with the code from the server log. */
  | { kind: "setup"; state: OwnerSetupState }
  /** An owner exists and this browser isn't signed in. */
  | { kind: "sign-in" };

const SETUP_STATES: ReadonlySet<string> = new Set(["absent", "pending", "claimed"]);

let sessionsOn = false;

let enrollOn = false;

/** True once this load found BawtHub sign-in sessions turned on. */
export function sessionsEnabled(): boolean {
  return sessionsOn;
}

/**
 * Passkeys can be managed: sessions on, or the enroll transition before it
 * (the owner arrives through a one-use enroll link, TASK-2426).
 */
export function passkeysEnabled(): boolean {
  return sessionsOn || enrollOn;
}

function unexpected(what: string, status: number): Error {
  return new Error(`Couldn't check ${what} (HTTP ${status})`);
}

/**
 * Decide which screen this load shows. Throws on anything unexpected so the
 * gate shows an error + retry instead of falling through to the app.
 */
export async function resolveSignInState(fetcher: typeof fetch = fetch): Promise<SignInState> {
  const init: RequestInit = { cache: "no-store", credentials: "same-origin" };
  const authRes = await fetcher("/api/chat/auth", init);
  if (!authRes.ok) throw unexpected("sign-in", authRes.status);
  const authPayload = await authRes.json().catch(() => null);
  if (fetcher === globalThis.fetch) primeBootAuth(authPayload);
  const { sign_in: status } = (authPayload ?? {}) as { sign_in?: unknown };
  sessionsOn = status === "user" || status === "none" || status === "unavailable";
  enrollOn = status === "enroll";
  if (status === "user") return { kind: "signed-in" };
  if (status === "unavailable") return { kind: "unavailable" };
  // enroll keeps legacy identity; only Settings adds passkeys (passkeysEnabled).
  if (status === "off" || status === "enroll") return { kind: "legacy" };
  // Client and server ship together, so the probe always carries sign_in.
  // Absent, unknown or unparseable means retry, never the legacy app.
  if (status !== "none") throw new Error("Couldn't check sign-in (unexpected response)");

  const setupRes = await fetcher("/api/setup/owner", init);
  if (setupRes.status === 503) return { kind: "unavailable" };
  if (!setupRes.ok) throw unexpected("setup", setupRes.status);
  const { state } = ((await setupRes.json().catch(() => null)) ?? {}) as { state?: unknown };
  if (state === "done") return { kind: "sign-in" };
  if (typeof state === "string" && SETUP_STATES.has(state)) return { kind: "setup", state: state as OwnerSetupState };
  throw new Error("Couldn't check setup (unexpected response)");
}

/**
 * Drop everything the client cached for whoever was signed in. Called on
 * every sessions-on re-check (session ended, sign-in done) so the next
 * account never sees the previous account's data, e.g. its passkeys, from
 * a still-fresh query.
 */
export function forgetSignedInData(queryClient: { clear(): void }): void {
  queryClient.clear();
}

/**
 * The installer opens /setup#code=…: a fragment never reaches the server or
 * its logs. Read it once, then strip it from the address bar and history
 * entry so it isn't left on screen or bookmarked.
 */
export function takeSetupCodeFromUrl(loc: Pick<Location, "hash" | "pathname" | "search"> = window.location, history: Pick<History, "replaceState"> = window.history): string {
  const params = new URLSearchParams(loc.hash.replace(/^#/, ""));
  const code = (params.get("code") ?? "").trim().slice(0, 64);
  if (params.has("code")) {
    params.delete("code");
    const rest = params.toString();
    history.replaceState(null, "", `${loc.pathname}${loc.search}${rest ? `#${rest}` : ""}`);
  }
  return code;
}

export interface OwnerClaimInput {
  code: string;
  name: string;
  email: string;
  password: string;
}

/**
 * POST /api/setup/owner. Resolves on 201; otherwise throws the server's
 * message. The server's parseOwnerClaim is the only validator; the form's
 * input attributes are hints.
 */
export async function claimOwner(input: OwnerClaimInput, fetcher: typeof fetch = fetch): Promise<void> {
  const res = await fetcher("/api/setup/owner", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(input),
  });
  if (res.status === 201) return;
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  throw new Error(typeof body?.error === "string" ? body.error : `Setup failed (HTTP ${res.status})`);
}
