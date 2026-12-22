import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { KeyRound, Loader2 } from "lucide-react";
import { listOidcProviders, startOidc } from "@/lib/auth/authClient";
import { canAutoSignIn, showSignInScreen } from "@/lib/auth/autoSignIn";
import { useLiveRefresh } from "@/app/notifications/liveRefresh";
import { AUTH_SETTINGS_CHANGED_EVENT } from "@/lib/auth/oidcSettings";

/** One stacked, wrapping button per configured provider; usable in a narrow pane. */
export function OidcButtons({ link = false, auto = false }: { link?: boolean; auto?: boolean }) {
  const providers = useQuery({ queryKey: ["auth", "oidc-providers"], queryFn: listOidcProviders, retry: 1 });
  useLiveRefresh(() => { void providers.refetch(); }, { windowEvents: [AUTH_SETTINGS_CHANGED_EVENT] });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(() =>
    new URLSearchParams(window.location.search).has("oidc_error")
      ? "Provider sign-in failed. Sign in locally first to link your account, or try again."
      : null);

  const start = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      const problem = await startOidc(id, link);
      if (problem) setError(problem);
    } catch {
      setError("Couldn't start provider sign-in");
    } finally { setBusy(null); }
  };

  // "Send people straight there": one trip per sign-in, then this screen stays.
  const direct = auto && !link ? providers.data?.find((provider) => provider.autoRedirect)?.providerId : undefined;
  const startRef = useRef(start);
  useEffect(() => { startRef.current = start; });
  useEffect(() => {
    if (!direct || !canAutoSignIn()) return;
    showSignInScreen();
    void startRef.current(direct);
  }, [direct]);

  if (!providers.data?.length && !providers.isError && !error) return null;
  return (
    <div className="space-y-2">
      {link ? <p className="text-body text-[var(--text-secondary)]">Link a provider while signed in locally. Its email must be verified; your local profile stays unchanged.</p> : null}
      {providers.data?.map((provider) => (
        <button
          key={provider.providerId}
          type="button"
          disabled={busy !== null}
          onClick={() => void start(provider.providerId)}
          className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-white/10 px-4 py-2 text-reading font-medium text-white/90 transition-colors hover:bg-white/15 active:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy === provider.providerId ? <Loader2 aria-hidden className="h-4 w-4 shrink-0 animate-spin" /> : <KeyRound aria-hidden className="h-4 w-4 shrink-0" />}
          <span className="min-w-0 break-words">{link ? "Link" : "Sign in with"} {provider.displayName}</span>
        </button>
      ))}
      {error || providers.isError ? <p role="alert" className="text-body text-rose-200">{error ?? "Couldn't load other sign-in methods"}</p> : null}
    </div>
  );
}
