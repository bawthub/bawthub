"use client";

import { SecretField } from "@/lib/ui/SecretField";
import { ExternalLink, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  BROWSER_LOGIN_TTL_MS, clearPendingBrowserLogin, readPendingBrowserLogin,
  savePendingBrowserLogin, type PendingBrowserLogin,
} from "./browserOauthPending";
import { providersApi, type CliLoginStart } from "./useProviders";

type Props = { providerId: string; providerLabel: string; onDone: () => void; onCancel: () => void };
const EXPIRED = "This sign-in attempt expired. Start again when you are ready.";
// Exact app-owned diagnostics only. Never render arbitrary response/exception text.
const SAFE_COMPLETION_ERRORS = new Set([
  "Sign-in expired. Start again.",
  "Sign-in is missing or expired. Start again.",
  "Sign-in validation or exchange failed. Start again; if needed disconnect BawtHub in ChatGPT Settings.",
  "Connection changed during sign-in. Start again.",
  "Invalid callback URL.",
  "Paste the full original 127.0.0.1 callback URL.",
  "Invalid duplicate callback parameters.",
  "Authorization was denied or callback validation failed.",
  "Registration did not return an issued application ID.",
  "Application registration changed. Start again.",
  "Protected credential storage is unavailable.",
]);
const recoveredStart = (pending: PendingBrowserLogin): CliLoginStart => ({
  session_id: pending.session_id, verification_uri: "", instructions: null,
});

/** Only the opaque pending handle survives reload, never callback material.
 * The backend remains authoritative for exact URI/state/PKCE/OIDC and expiry. */
export default function BrowserOauthFlow(props: Props) {
  return <BrowserOauthAttempt key={props.providerId} {...props} />;
}

function BrowserOauthAttempt({ providerId, providerLabel, onDone, onCancel }: Props) {
  const [restored] = useState(() => readPendingBrowserLogin(providerId));
  const [expiredOnRestore] = useState(() => !!restored && restored.expires_at <= Date.now());
  const [pending, setPending] = useState<PendingBrowserLogin | null>(expiredOnRestore ? null : restored);
  const pendingRef = useRef(pending);
  const startRef = useRef<Promise<CliLoginStart> | null>(restored ? Promise.resolve(recoveredStart(restored)) : null);
  const [start, setStart] = useState<CliLoginStart | null>(restored && !expiredOnRestore ? recoveredStart(restored) : null);
  const [callback, setCallback] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(expiredOnRestore ? EXPIRED : null);
  const [storageWarning, setStorageWarning] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let stopped = false;
    if (attempt === 0 && restored && expiredOnRestore) {
      clearPendingBrowserLogin(providerId, restored.session_id);
      return;
    }
    if (!startRef.current) {
      // Conservatively start the ten-minute clock before the server request.
      const expires_at = Date.now() + BROWSER_LOGIN_TTL_MS;
      startRef.current = providersApi.startBrowserLogin(providerId).then((result) => {
        const next = { session_id: result.session_id, expires_at };
        pendingRef.current = next;
        return result;
      });
    }
    void startRef.current.then((result) => {
      if (!stopped) {
        setStart(result);
        // StrictMode may have released the first effect before start resolved.
        setPending(pendingRef.current);
        // Only the current mounted owner may publish an attempt. A late start
        // from an unmounted card must not replace a newer same-provider handle.
        if (pendingRef.current) setStorageWarning(!savePendingBrowserLogin(providerId, pendingRef.current));
      }
    }, () => { if (!stopped) setError("Could not prepare sign-in. Try again."); });
    return () => { stopped = true; };
  }, [providerId, attempt, restored, expiredOnRestore]);

  useEffect(() => {
    if (!pending || busy) return;
    const expire = () => {
      clearPendingBrowserLogin(providerId, pending.session_id);
      setPending(null); setStart(null); setCallback(""); setError(EXPIRED);
    };
    const remaining = pending.expires_at - Date.now();
    if (remaining <= 0) { expire(); return; }
    const timer = window.setTimeout(expire, remaining);
    return () => window.clearTimeout(timer);
  }, [providerId, pending, busy]);

  const cancel = async () => {
    const original = await startRef.current?.catch(() => null);
    if (original) {
      clearPendingBrowserLogin(providerId, original.session_id);
      await providersApi.cancelBrowserLogin(providerId, original.session_id).catch(() => undefined);
    }
    setCallback(""); setPending(null);
  };
  const retry = async () => {
    setBusy(true);
    await cancel();
    startRef.current = null;
    setStart(null); setError(null); setStorageWarning(false); setBusy(false); setAttempt((value) => value + 1);
  };
  const complete = async () => {
    if (!start || !callback.trim() || busy) return;
    if (pending && pending.expires_at <= Date.now()) {
      clearPendingBrowserLogin(providerId, start.session_id);
      setPending(null); setStart(null); setCallback(""); setError(EXPIRED); return;
    }
    const value = callback.trim();
    setCallback(""); setBusy(true); setError(null);
    try {
      await providersApi.completeBrowserLogin(providerId, start.session_id, value);
      clearPendingBrowserLogin(providerId, start.session_id);
      onDone();
    } catch (failure) {
      // Recognize only fixed app diagnostics, never display upstream payloads.
      const diagnostic = failure instanceof Error ? failure.message : "";
      const terminal = [
        "Sign-in is missing or expired. Start again.",
        "Sign-in expired. Start again.",
        "Sign-in validation or exchange failed. Start again; if needed disconnect BawtHub in ChatGPT Settings.",
        "Connection changed during sign-in. Start again.",
        "Application registration changed. Start again.",
      ].includes(diagnostic);
      if (terminal) {
        clearPendingBrowserLogin(providerId, start.session_id);
        setPending(null); setStart(null);
      }
      setError(SAFE_COMPLETION_ERRORS.has(diagnostic) ? diagnostic
        : terminal ? "This sign-in attempt is no longer available. Start again when you are ready."
          : "Sign-in could not be completed. Please try again later or start again.");
    } finally { setBusy(false); }
  };

  return <div className="min-w-0 space-y-3 text-body leading-6 text-white/70">
    {!start && !error && <div role="status" className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Preparing sign-in…</div>}
    {start && <>
      {start.verification_uri ? <a href={start.verification_uri} target="_blank" rel="noreferrer noopener" className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-white/20 bg-white px-4 font-medium text-black focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400">
        Continue with {providerLabel} <ExternalLink className="h-4 w-4" aria-hidden />
      </a> : <p role="status">Your pending sign-in was restored. Finish in the browser you already opened, then paste its callback address below. No new sign-in has started.</p>}
      <p>Authorize <strong>BawtHub</strong>. Your browser will return to a 127.0.0.1 address; on a remote device that page may not load. Copy its full address and paste it below.</p>
      <p className="text-white/50">This private form sends the one-time callback directly to BawtHub. Do not paste it into chat. Your other connections and model selections stay unchanged.</p>
      {storageWarning && <p role="status">This browser cannot retain the pending form across a reload. Keep this page open until sign-in finishes.</p>}
      <label className="grid min-w-0 gap-2" htmlFor="chatgpt-app-callback">
        <span>Full callback address</span>
        <SecretField id="chatgpt-app-callback" value={callback} disabled={busy}
          onChange={(event) => setCallback(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void complete(); }}
          placeholder="http://127.0.0.1:1455/auth/callback?…"
          className="min-h-11 min-w-0 w-full rounded-lg border border-white/20 bg-black/20 px-3 text-reading text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400 disabled:opacity-40" />
      </label>
      <button type="button" onClick={() => void complete()} disabled={busy || !callback.trim()}
        className="min-h-11 rounded-lg border border-cyan-400/30 bg-cyan-400/10 px-4 text-cyan-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400 disabled:cursor-not-allowed disabled:opacity-40">
        {busy ? "Verifying…" : "Complete connection"}
      </button>
    </>}
    {error && <div role="alert" className="text-red-300">{error}</div>}
    <div className="flex flex-wrap gap-2">
      {error && <button type="button" disabled={busy} onClick={() => void retry()} className="min-h-11 rounded-lg border border-white/20 px-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400">Start again</button>}
      <button type="button" disabled={busy} onClick={() => { setBusy(true); void cancel().finally(onCancel); }} className="min-h-11 rounded-lg px-3 text-white/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400 disabled:opacity-40">Cancel sign-in</button>
    </div>
  </div>;
}
