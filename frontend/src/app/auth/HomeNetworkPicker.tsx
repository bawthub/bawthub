import { useEffect, useId, useState } from "react";
import { Loader2, UserRound } from "lucide-react";

type HomeNetworkUser = { id: string; name: string };

/**
 * Who may tap in from this network: null while asking, then a list (empty when
 * off-network or unavailable, which look the same on purpose). Bounded, so a
 * stuck request never holds back normal sign-in.
 */
export function useHomeNetworkUsers(): HomeNetworkUser[] | null {
  const [users, setUsers] = useState<HomeNetworkUser[] | null>(null);
  useEffect(() => {
    let active = true;
    const discover = async (): Promise<HomeNetworkUser[]> => {
      try {
        const response = await fetch("/api/auth/home-network/users", {
          credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(3_000),
        });
        if (!response.ok) return [];
        const body = await response.json() as { users?: unknown };
        if (!Array.isArray(body.users) || !body.users.every((user: HomeNetworkUser) =>
          user && typeof user.id === "string" && typeof user.name === "string")) return [];
        return body.users.map(({ id, name }: HomeNetworkUser) => ({ id, name }));
      } catch { return []; }
    };
    void discover().then((found) => { if (active) setUsers(found); });
    return () => { active = false; };
  }, []);
  return users;
}

/** The at-home list; normal sign-in stays available below it. */
export function HomeNetworkPicker({ users, onDone, disabled = false }: { users: HomeNetworkUser[]; onDone: () => void; disabled?: boolean }) {
  const headingId = useId();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const signIn = async (userId: string) => {
    if (busy !== null || disabled) return;
    setBusy(userId);
    setError(null);
    try {
      const response = await fetch("/api/auth/sign-in/home-network", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId }),
      });
      if (!response.ok || (await response.json() as { ok?: unknown }).ok !== true) throw new Error();
    } catch {
      setError("Couldn't sign in on this network. Try another sign-in method.");
      setBusy(null);
      return;
    }
    setBusy(null);
    onDone();
  };

  return (
    <section aria-labelledby={headingId} className="min-w-0 space-y-2">
      <h2 id={headingId} className="text-center text-reading font-normal text-white/60">You&apos;re at home. Who&apos;s this?</h2>
      {users.map((user) => (
        <button
          key={user.id}
          type="button"
          disabled={disabled || busy !== null}
          onClick={() => void signIn(user.id)}
          className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-white/10 px-4 py-2 text-reading font-medium text-white/90 transition-colors hover:bg-white/15 active:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy === user.id ? <Loader2 aria-hidden className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none" /> : <UserRound aria-hidden className="h-4 w-4 shrink-0" />}
          <span className="min-w-0 whitespace-normal break-words [overflow-wrap:anywhere]">{user.name}</span>
        </button>
      ))}
      {busy !== null ? <p role="status" className="text-body text-white/60">Signing in…</p> : null}
      {error ? <p role="alert" className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-body text-rose-100">{error}</p> : null}
    </section>
  );
}
