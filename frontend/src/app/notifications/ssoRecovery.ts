// An SSO proxy redirects unauthenticated API requests to an interactive login.
// With redirect: "manual", fetch exposes that as opaqueredirect instead of
// following the cross-origin login chain (which Safari rejects as CORS).
const AUTH_PATH = "/api/chat/auth";
const REDIRECT_KEY = "bawthub:lastSsoRedirect";
const REDIRECT_GUARD_MS = 5 * 60 * 1000;

export type SsoCheck = "ok" | "redirected" | "guarded" | "unavailable";

export function shouldCheckSso(status: number): boolean {
  return status === 400 || status === 401 || status === 403 || status >= 500;
}

export function createSsoRecovery(
  fetcher: typeof fetch,
  navigate: () => void,
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">,
  now: () => number = Date.now,
): () => Promise<SsoCheck> {
  let inFlight: Promise<SsoCheck> | null = null;
  let redirectStarted = false;

  return () => {
    if (redirectStarted) return Promise.resolve("redirected");
    if (inFlight) return inFlight;

    inFlight = (async (): Promise<SsoCheck> => {
      try {
        const response = await fetcher(AUTH_PATH, {
          redirect: "manual",
          credentials: "same-origin",
          cache: "no-store",
        });
        if (response.type !== "opaqueredirect") {
          if (response.ok) storage?.removeItem(REDIRECT_KEY);
          return "ok";
        }

        try {
          const last = Number(storage?.getItem(REDIRECT_KEY) ?? 0);
          if (last > 0 && now() - last < REDIRECT_GUARD_MS) return "guarded";
          storage?.setItem(REDIRECT_KEY, String(now()));
        } catch {
          // Storage can be disabled; still attempt the top-level login.
        }
        redirectStarted = true;
        navigate();
        return "redirected";
      } catch {
        return "unavailable";
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  };
}
