import { useEffect, useId, useState } from "react";
import { Loader2, UserRound } from "lucide-react";

type HomeNetworkUser = { id: string; name: string };

/** Optional, server-discovered sign-in method; normal sign-in stays available. */
export function HomeNetworkPicker({ onDone, disabled = false }: { onDone: () => void; disabled?: boolean }) {
  const headingId = useId();
  const [users, setUsers] = useState<HomeNetworkUser[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const response = await fetch("/api/auth/home-network/users", { credentials: "same-origin", cache: "no-store" });
        if (!response.ok) return;
        const body = await response.json() as { users?: unknown };
        if (active && Array.isArray(body.users) && body.users.every((user: HomeNetworkUser) =>
          user && typeof user.id === "string" && typeof user.name === "string")) {
          setUsers(body.users.map(({ id, name }: HomeNetworkUser) => ({ id, name })));
        }
      } catch {
        // Unavailable discovery is intentionally indistinguishable from off-network.
      }
    })();
    return () => { active = false; };
  }, []);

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

  if (!users.length) return null;
  return (
    <section aria-labelledby={headingId} className="min-w-0 space-y-2">
      <h2 id={headingId} className="text-body font-medium text-white/90">Sign in on this network</h2>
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
