import { useEffect, useState } from "react";
import { Loader2, ShieldCheck } from "lucide-react";
import { AuthScreen } from "@/app/auth/SignInScreens";
import { authClient } from "@/lib/auth/authClient";
import { consentAccess } from "./consentAccess";

/**
 * TASK-2426: the OAuth consent screen. Better Auth's authorize endpoint sends
 * a signed-in user here (with its signed query) the first time an MCP client
 * such as Claude Code asks for access. Allow or deny posts back to
 * /oauth2/consent, which answers with the client's redirect.
 */

const SCOPE_LABELS: Record<string, string> = {
  openid: "Confirm who you are",
  profile: "See your name",
  offline_access: "Stay connected without asking again",
  mcp: "Use BawtHub's tools as you",
  voice: "Ask your bots, hear task updates and add tasks",
};

const BUTTON =
  "inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl px-6 text-reading font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 disabled:opacity-50";

export default function OAuthConsentPage() {
  const params = new URLSearchParams(window.location.search);
  const clientId = params.get("client_id") ?? "";
  const { scopes, voiceOnly } = consentAccess(params);
  const [clientName, setClientName] = useState<string | null>(null);
  const [busy, setBusy] = useState<"allow" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!clientId) return;
    void fetch(`/api/auth/oauth2/public-client?client_id=${encodeURIComponent(clientId)}`, { credentials: "same-origin", cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((c: { client_name?: string } | null) => setClientName(c?.client_name || null))
      .catch(() => setClientName(null));
  }, [clientId]);

  const decide = async (accept: boolean) => {
    setBusy(accept ? "allow" : "deny");
    setError(null);
    // The oauth-provider client plugin adds the signed query; a redirect
    // response is followed by Better Auth's client. Saves the scopes shown here.
    const result = await authClient.$fetch<{ url?: string }>("/oauth2/consent", { method: "POST", body: { accept, scope: scopes.join(" ") } });
    if (result.error) {
      setBusy(null);
      setError(result.error.message || "Couldn't record your choice");
    }
  };

  if (!clientId) {
    return <AuthScreen title="Nothing to approve" description="This page is opened by an app asking to connect to BawtHub.">{null}</AuthScreen>;
  }

  const name = clientName ?? "An app";
  const access = voiceOnly
    ? "It can talk to your bots as you, and they can act on what it asks. It can't talk to your private bots."
    : "It will be able to act as you in BawtHub.";
  return (
    <AuthScreen title={`Allow ${name} to connect?`} description={`${access} You can disconnect it any time in Settings.`}>
      <ul className="space-y-2 rounded-xl border border-white/10 bg-white/[0.04] p-4 text-body text-white/80">
        {scopes.map((s) => (
          <li key={s} className="flex items-center gap-2">
            <ShieldCheck aria-hidden className="h-4 w-4 shrink-0 text-cyan-300/80" />
            {SCOPE_LABELS[s] ?? s}
          </li>
        ))}
      </ul>
      {error ? <p role="alert" className="mt-4 text-body text-red-300">{error}</p> : null}
      <div className="mt-6 flex gap-3">
        <button type="button" disabled={busy !== null} onClick={() => void decide(false)} className={`${BUTTON} bg-white/10 text-white/90 hover:bg-white/15`}>
          {busy === "deny" ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : null}
          Deny
        </button>
        <button type="button" disabled={busy !== null} onClick={() => void decide(true)} className={`${BUTTON} bg-cyan-500/20 text-cyan-50 ring-1 ring-cyan-300/30 hover:bg-cyan-500/30`}>
          {busy === "allow" ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : null}
          Allow
        </button>
      </div>
    </AuthScreen>
  );
}
