import { useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { AuthScreen, SignInForm } from "@/app/auth/SignInScreens";
import { authorizeResumeUrl, wantsFreshLogin } from "./authorizeResume";
import { authClient, startOwnerEnroll, PROXY_ENROLL_UNAVAILABLE } from "@/lib/auth/authClient";

/**
 * TASK-3022: the OAuth login page. Better Auth's authorize endpoint sends a
 * browser without a BawtHub session here with its signed query (`sig`). On a
 * site that still trusts its login proxy, the app itself works without a
 * session, so this page gets one (proxy-verified owner session, else the
 * sign-in form) and then restarts the same authorize request, which now
 * reaches consent. Without an OAuth query there is nothing to resume.
 */

type Phase = { kind: "working" } | { kind: "form" } | { kind: "proxy"; url: string; message: string } | { kind: "error"; message: string };

export default function OAuthLoginPage() {
  const search = window.location.search;
  const isOAuth = new URLSearchParams(search).has("sig");
  const [phase, setPhase] = useState<Phase>({ kind: "working" });
  const resume = () => window.location.replace(authorizeResumeUrl(search));

  useEffect(() => {
    if (!isOAuth) return;
    let active = true;
    void (async () => {
      // prompt=login needs a fresh sign-in, so an existing session is skipped.
      if (!wantsFreshLogin(search)) {
        const session = await authClient.getSession().catch(() => null);
        if (!active) return;
        if (session?.data?.session) return resume();
      }
      const refused = await startOwnerEnroll().catch((err: unknown) => ({
        code: "error", message: err instanceof Error ? err.message : "Couldn't sign in", signInUrl: undefined,
      }));
      if (!active) return;
      if (!refused) return resume();
      if (refused.signInUrl) setPhase({ kind: "proxy", url: refused.signInUrl, message: "Sign in to this site first, then come back here." });
      else if (refused.code === PROXY_ENROLL_UNAVAILABLE) setPhase({ kind: "form" });
      else setPhase({ kind: "error", message: refused.message });
    })();
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per page load
  }, []);

  if (!isOAuth) return <Navigate to="/" replace />;

  if (phase.kind === "form") {
    return (
      <AuthScreen title="Sign in to connect" description="An app is asking to use BawtHub's tools as you. Sign in to continue.">
        <SignInForm onDone={resume} />
      </AuthScreen>
    );
  }
  if (phase.kind === "proxy") {
    return (
      <AuthScreen title="Sign in to connect" description={phase.message}>
        <a href={phase.url} className="inline-flex min-h-11 w-full items-center justify-center rounded-xl bg-cyan-600 px-6 text-reading font-medium text-white hover:bg-cyan-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300">
          Sign in
        </a>
      </AuthScreen>
    );
  }
  if (phase.kind === "error") {
    return (
      <AuthScreen title="Couldn't connect" description={phase.message}>
        <a href="/" className="text-cyan-300 underline">Back to BawtHub</a>
      </AuthScreen>
    );
  }
  return (
    <AuthScreen title="Connecting…">
      <div className="flex justify-center py-4"><Loader2 aria-hidden="true" className="h-6 w-6 animate-spin text-white/70" /></div>
    </AuthScreen>
  );
}
