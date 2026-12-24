import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  adoptAuthenticatedUser,
  clearSelection,
  commitSelection,
  onUserRequired,
  readStoredSelection,
  resolveSessionUser,
  type UserProfileSummary,
} from "@/lib/selectedUser";
import { GateLoadingScreen } from "./auth/SignInScreens";
import { useDesktopFrame } from "@/app/avatar/desktopMode";
import { RecoverySurface, useUsablePage } from "@/lib/RecoverySurface";

/**
 * UserGate (TASK-1337) — nothing under it mounts until we know who the user
 * is. Signed-in (identity proxy) users pass straight through; everyone else
 * must pick a live user profile. The picker cannot be dismissed: no close
 * control, Escape and browser Back are swallowed, focus stays inside, and a
 * load failure shows an error + retry instead of falling through to the app.
 * A server "user required" 401 later drops the selection and brings it back.
 */

type GateState =
  | { phase: "checking" }
  | { phase: "error"; message: string; reason: "network" | "identity" }
  | { phase: "pick"; users: UserProfileSummary[]; discarded: boolean }
  | { phase: "ready" };

/** Resolve who this load acts as, applying the selection side effects. */
async function loadGate(): Promise<GateState> {
  try {
    const outcome = await resolveSessionUser(readStoredSelection());
    switch (outcome.kind) {
      case "authenticated":
        adoptAuthenticatedUser(outcome.id);
        return { phase: "ready" };
      case "selected":
        commitSelection(outcome.profile); // rewrites legacy values as v1
        return { phase: "ready" };
      case "bootstrap":
        clearSelection();
        return { phase: "ready" }; // FirstRunGate routes to /setup
      case "unresolved":
        clearSelection();
        return { phase: "error", reason: "identity", message: "Ask an admin to link your sign-in to a BawtHub user, then retry." };
      case "pick":
        clearSelection();
        return { phase: "pick", users: outcome.users, discarded: outcome.discarded };
    }
  } catch (err) {
    return { phase: "error", reason: "network", message: err instanceof Error ? err.message : "Couldn't load users" };
  }
}

export default function UserGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GateState>({ phase: "checking" });

  useEffect(() => {
    let active = true;
    void loadGate().then((next) => {
      if (active) setState(next);
    });
    return () => {
      active = false;
    };
  }, []);

  const retry = useCallback(() => {
    setState({ phase: "checking" });
    void loadGate().then(setState);
  }, []);

  // The server rejected our user mid-session: unmount the app and resolve
  // again. Passing through "checking" remounts the app afterwards, so an empty
  // directory re-runs FirstRunGate and lands on /setup.
  useEffect(
    () =>
      onUserRequired(() => {
        setState({ phase: "checking" });
        void loadGate().then((next) => setState(next.phase === "pick" ? { ...next, discarded: true } : next));
      }),
    [],
  );

  if (state.phase === "ready") return <>{children}</>;
  if (state.phase === "checking") return <GateLoadingScreen phase="identity" />;
  if (state.phase === "error" && state.reason === "network") return <RecoverySurface phase="identity" failed error={state.message} retry={retry} />;

  return (
    <UserGateDialog
      state={state}
      onRetry={retry}
      onPick={(profile) => {
        commitSelection(profile);
        setState({ phase: "ready" });
      }}
    />
  );
}

/** The dialog's heading and description: picker copy only when asking for a user. */
export function gateDialogCopy(
  state: { phase: "pick"; discarded: boolean } | { phase: "error"; reason: "network" | "identity" },
): { title: string; description: string } {
  if (state.phase === "error" && state.reason === "identity") {
    return { title: "Account not recognized", description: "You're signed in, but no BawtHub user matches this account." };
  }
  if (state.phase === "error") return { title: "Can't reach BawtHub", description: "Check your connection and try again." };
  return {
    title: "Who are you?",
    description: state.discarded
      ? "Your saved user is no longer available. Pick a user to continue."
      : "Pick a user to continue.",
  };
}

/** Whether the gate holds Back: when asking for a user or showing an error, not during the check. */
export function gateTrapsBack(phase: GateState["phase"]): boolean {
  return phase === "pick" || phase === "error";
}

function UserGateDialog({
  state,
  onRetry,
  onPick,
}: {
  state: Exclude<GateState, { phase: "ready" } | { phase: "checking" }>;
  onRetry: () => void;
  onPick: (profile: UserProfileSummary) => void;
}) {
  useUsablePage();
  useDesktopFrame();
  const dialogRef = useRef<HTMLDivElement>(null);
  const copy = gateDialogCopy(state);

  // Browser Back must not escape the gate: re-push the current entry. Only
  // while it really blocks: the brief check on every load would otherwise add
  // a duplicate entry per reload, so Back after a reload stayed on the same
  // URL and a task popup closed onto a copy of itself (TASK-1616 F9 r2).
  const trapsBack = gateTrapsBack(state.phase);
  useEffect(() => {
    if (!trapsBack) return;
    const url = window.location.href;
    window.history.pushState(window.history.state, "", url);
    const onPop = () => window.history.pushState(window.history.state, "", url);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [trapsBack]);

  // Escape is swallowed globally while the gate is up.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // Keep focus inside: land on the first control whenever content changes.
  useEffect(() => {
    const first = dialogRef.current?.querySelector<HTMLElement>("button");
    (first ?? dialogRef.current)?.focus();
  }, [state.phase]);

  const trapTab = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") return;
    const focusable = [...(dialogRef.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? [])];
    if (focusable.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !dialogRef.current?.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !dialogRef.current?.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div className="app-page-background fixed inset-0 z-[1000] flex min-h-dvh items-center justify-center overflow-y-auto px-4 py-8 text-white">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="user-gate-title"
        aria-describedby="user-gate-desc"
        tabIndex={-1}
        onKeyDown={trapTab}
        className="w-full max-w-xl outline-none"
      >
        <h1 id="user-gate-title" className="text-center text-heading font-semibold text-white/90">
          {copy.title}
        </h1>
        <p id="user-gate-desc" className="mt-2 text-center text-reading text-white/60">
          {copy.description}
        </p>

        <div className="mt-8">
          {state.phase === "error" && (
            <div role="alert" className="mx-auto max-w-sm rounded-2xl border border-rose-400/30 bg-rose-500/10 p-5 text-center">
              <p className="text-reading text-rose-100">{state.message}</p>
              <button
                type="button"
                onClick={onRetry}
                className="mt-4 min-h-11 rounded-xl bg-white/10 px-6 text-reading font-medium text-white/90 transition-colors hover:bg-white/15 active:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
              >
                Retry
              </button>
            </div>
          )}

          {state.phase === "pick" && (
            // Wrapping flex with column-width items: same card size as a 2/3-column
            // grid, but a short last row (or a lone user) sits centered.
            <ul className="flex flex-wrap justify-center gap-3" aria-label="Users">
              {state.users.map((user) => (
                <li key={user.id} className="w-[calc((100%-0.75rem)/2)] min-w-0 sm:w-[calc((100%-1.5rem)/3)]">
                  <button
                    type="button"
                    onClick={() => onPick(user)}
                    className="flex min-h-36 w-full min-w-0 flex-col items-center justify-center gap-3 rounded-2xl border border-white/10 bg-white/[0.04] px-3 py-4 transition-[background-color,transform] duration-150 hover:bg-white/[0.08] active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 motion-reduce:transition-none"
                  >
                    <UserAvatar user={user} />
                    <span className="w-full min-w-0 text-center">
                      <span className="block truncate text-reading font-medium text-white/90" title={user.displayName}>
                        {user.displayName}
                      </span>
                      {user.displayName !== user.id && (
                        <span className="block truncate text-body text-white/60" title={user.id}>
                          {user.id}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

function UserAvatar({ user }: { user: UserProfileSummary }) {
  const bg = user.color?.startsWith("#") ? user.color : undefined;
  // A profile's avatar image can be malformed; fall back to the initial.
  const [imageFailed, setImageFailed] = useState(false);
  return (
    <span
      aria-hidden
      className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-full bg-slate-700/70 ring-1 ring-white/15"
      style={bg ? { backgroundColor: bg } : undefined}
    >
      {user.avatarRender && !imageFailed ? (
        <img src={user.avatarRender} alt="" className="h-10 w-10" draggable={false} onError={() => setImageFailed(true)} />
      ) : user.avatar ? (
        <span className="text-glyph-avatar leading-none">{user.avatar}</span>
      ) : (
        <span className="text-heading font-semibold text-white/90">{user.displayName.charAt(0).toUpperCase()}</span>
      )}
    </span>
  );
}
