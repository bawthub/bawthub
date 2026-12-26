import { notify } from "@/lib/notifications/notify";
import { createSsoRecovery, shouldCheckSso } from "./ssoRecovery";
import { isUserRequiredResponse, requireUserSelection } from "@/lib/selectedUser";
import { isBackgroundRequest } from "@/lib/backgroundRequest";
import { refusalFromHttp } from "@/lib/systemGate";
import { markFailureReported } from "@/lib/requestError";
import { announcedRestart } from "../system/announcedRestart";
import { enterServerOutage, isAppReply, isOutageStatus, notePathHealthy } from "./serverOutage";

/**
 * Surface API failures that call sites swallow — universally (TASK-524, slice 3).
 *
 * ~200 raw fetch() calls across the client don't check res.ok, so a 500 (or a
 * dropped backend) fails silently — "I don't see shit, not even 500s". Rather
 * than hand-edit every call site, we wrap window.fetch ONCE at boot so every
 * request gets coverage with zero call-site churn, including ones a manual
 * sweep would miss.
 *
 * Scope is deliberately narrow so the error channel stays trustworthy:
 *   - Only OUR API — same-origin /api or /v1 paths. Third-party/analytics
 *     fetches never toast.
 *   - Only 5xx server errors get generic toasts. Some failed requests also
 *     trigger a separate same-origin SSO probe; only an actual login redirect
 *     navigates the page. Other 4xx responses remain the caller's job.
 *   - Network-level failures (backend unreachable) surface as ONE coalesced
 *     banner unless the SSO probe confirms an expired login. AbortError is a
 *     normal cancellation (SSE teardown, superseded request) and stays silent.
 *   - Background requests (lib/backgroundRequest.ts) never toast: a poll the
 *     user didn't ask for shows its own failure. SSO recovery still runs.
 *   - A system freeze refusal (503 system_frozen) isn't a server error: chat
 *     shows it as a plain state, so it never toasts either.
 *
 * The wrapper is transparent: it inspects status and returns the ORIGINAL
 * response untouched. The 5xx body is read from a synchronous clone() and the
 * notify() is fire-and-forget, so the caller's own body read is never delayed
 * or consumed.
 */

let installed = false;

/** Fire-and-forget SSO/5xx checks still running, so a caller can wait for them. */
const pendingChecks = new Set<Promise<void>>();

/**
 * Resolves once every response check started so far has finished (and any
 * toast it raises has been raised). Lets tests assert "no toast" without a sleep.
 */
export async function fetchNotifierSettled(): Promise<void> {
  while (pendingChecks.size) await Promise.allSettled([...pendingChecks]);
}

const short = (s: string, max = 300): string => {
  const clean = s.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
};

/** Only surface failures for our own API surface, same-origin. */
const appPath = (url: string): string | null => {
  try {
    const u = new URL(url, window.location.origin);
    if (u.origin !== window.location.origin) return null;
    if (u.pathname.startsWith("/api") || u.pathname.startsWith("/v1")) return u.pathname;
    return null;
  } catch {
    return null;
  }
};

const urlOf = (input: RequestInfo | URL): string => {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return (input as Request).url ?? String(input);
};

/**
 * A human message from an error body, falling back to the status; null
 * for a system freeze refusal (TASK-1233), which chat shows as a plain state.
 */
const messageFromBody = (status: number, text: string): string | null => {
  if (refusalFromHttp(status, text)) return null;
  try {
    const body = JSON.parse(text) as {
      detail?: unknown;
      error?: unknown;
      message?: unknown;
    };
    const raw = body?.detail ?? body?.error ?? body?.message;
    if (typeof raw === "string" && raw.trim()) return short(raw);
    if (raw) return short(JSON.stringify(raw));
  } catch {
    /* not JSON — fall through */
  }
  return `Request failed (${status})`;
};

export function installGlobalFetchNotifier(): void {
  if (installed || typeof window === "undefined" || typeof window.fetch !== "function") {
    return;
  }
  installed = true;

  const original = window.fetch.bind(window);
  let storage: Storage | undefined;
  try {
    storage = window.sessionStorage;
  } catch {
    // Private browsing can deny storage; the login redirect still works.
  }
  const checkSso = createSsoRecovery(
    original,
    () => window.location.reload(), // A document request lets the proxy start Google sign-in.
    storage,
  );
  const handleSso = async (): Promise<boolean> => {
    const result = await checkSso();
    if (result === "guarded") {
      notify.warning("Sign-in is required. Reload BawtHub to try again.", {
        title: "Session expired",
        dedupeKey: "sso-redirect-guarded",
        source: "fetch",
      });
    }
    return result === "redirected" || result === "guarded";
  };

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const background = isBackgroundRequest(input, init);
    let res: Response;
    try {
      res = await original(input, init);
    } catch (err) {
      // Safari reports a cross-origin login redirect as a network/CORS error.
      // Probe our auth endpoint before classifying it as a connectivity issue.
      const failed = appPath(urlOf(input));
      if ((err as { name?: string })?.name !== "AbortError" && failed) {
        if (await handleSso()) {
          markFailureReported(err); // The SSO redirect or notice replaces any caller toast.
        } else {
          // TASK-2772: one "Reconnecting…" notice, not a toast per request.
          // Background polls show their own failure, so they never raise it.
          if (!background) enterServerOutage(failed);
          markFailureReported(err);
        }
      }
      throw err;
    }

    const path = appPath(urlOf(input) || res.url);
    if (path && res.status < 500) notePathHealthy(path, res.ok);
    // TASK-1337: the user guard rejected our selected user (deleted, or no
    // longer valid) — drop it so UserGate asks again. Not an SSO problem.
    if (path && isUserRequiredResponse(res)) {
      requireUserSelection();
      return res;
    }
    if (path && shouldCheckSso(res.status)) {
      // Do not delay or consume the caller's response; inspect a clone before
      // any caller can lock the body, and suppress generic 5xx on SSO expiry.
      // null: unreadable, because a caller that aborts takes this copy with it.
      const body = res.status >= 500 ? res.clone().text().catch(() => null) : null;
      const check = handleSso().then(async (expired) => {
        if (expired || !body) return;
        const text = await body;
        // TASK-3250: errors while a restart was announced are expected.
        if (background || announcedRestart()) return;
        // Without its body a 503 can't be told from one feature's own refusal.
        if (text === null && res.status === 503) return;
        if (isOutageStatus(res.status, text ?? "")) {
          enterServerOutage(path, isAppReply(text ?? ""));
          return;
        }
        const message = messageFromBody(res.status, text ?? "");
        if (message === null) return;
        notify.error(message, {
          title: `Server error (${res.status})`,
          dedupeKey: `fetch-5xx:${res.status}:${path}`,
          source: "fetch",
        });
      });
      pendingChecks.add(check);
      void check.finally(() => pendingChecks.delete(check));
    }

    return res;
  };
}
