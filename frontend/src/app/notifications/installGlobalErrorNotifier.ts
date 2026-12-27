import { notify } from "@/lib/notifications/notify";
import { isFailureReported } from "@/lib/requestError";

/**
 * Surface UNCAUGHT client errors as transient banners (TASK-524, slice 1).
 *
 * clientConsoleLog already listens for window "error" / "unhandledrejection"
 * and files them into the hidden Debug ring buffer — useful for forensics, but
 * invisible in the moment. This bridge adds a user-facing notify.error() for
 * the same two events so a crash or a rejected promise actually shows up.
 *
 * Scope is deliberately narrow: ONLY genuinely uncaught errors. Deliberately
 * swallowed `catch { console.error }` blocks never reach window-level handlers,
 * so this does NOT toast ordinary handled errors — no console-noise flood.
 *
 * Repeats coalesce via dedupeKey (the store bumps an ×N count instead of
 * stacking), so an error firing every frame collapses into one banner.
 */

let installed = false;

/** Trim + collapse a message so a giant stack doesn't blow out the banner. */
const short = (s: string, max = 300): string => {
  const clean = s.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
};

/**
 * Benign browser noise that isn't an app crash — suppressed so the error
 * channel stays trustworthy. The ResizeObserver "loop" messages fire during
 * normal layout churn (a resize handler that itself resizes) and are swallowed
 * internally by Chrome; surfacing them as banners just trains users to ignore
 * real errors.
 */
const BENIGN = [
  /ResizeObserver loop/i,
  /Script error\.?$/i, // opaque cross-origin errors carry no actionable info
];

const isBenign = (message: string): boolean =>
  BENIGN.some((re) => re.test(message));

export function installGlobalErrorNotifier(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;

  window.addEventListener("error", (e) => {
    // Resource-load errors (img/script 404) fire "error" with no `.error` and
    // an empty message — skip those; they're not app crashes.
    if (!e.message && !e.error) return;
    // The 3D canvas reports even errors a boundary caught and shows (TASK-4322).
    if (isFailureReported(e.error)) return;
    const message = short(e.error?.message || e.message || "Unknown error");
    if (isBenign(message)) return;
    notify.error(message, {
      title: "Unexpected error",
      dedupeKey: `uncaught:${message}`,
      source: "global",
    });
  });

  window.addEventListener("unhandledrejection", (e) => {
    const reason = (e as PromiseRejectionEvent).reason;
    const message = short(
      reason instanceof Error
        ? reason.message
        : typeof reason === "string"
          ? reason
          : (() => {
              try {
                return JSON.stringify(reason);
              } catch {
                return String(reason);
              }
            })(),
    );
    if (isBenign(message)) return;
    notify.error(message, {
      title: "Unhandled promise rejection",
      dedupeKey: `unhandledrejection:${message}`,
      source: "global",
    });
  });
}
