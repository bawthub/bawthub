"use client";

import clsx from "clsx";
import { useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Loader2, Unplug } from "lucide-react";
import React, { useEffect, useRef, useState } from "react";
import { useUsage, type ProviderUsage } from "@/app/chat/useUsage";
import { BALANCE_SAVED_EVENT } from "@/app/chat/usage/balanceEvents";
import { balanceLeftText } from "@/app/chat/usage/providerQuota";
import ProviderBalanceControl from "./ProviderBalanceControl";
import BrowserOauthFlow from "./BrowserOauthFlow";
import { readPendingBrowserLogin } from "./browserOauthPending";
import {
  providersApi,
  providerDisconnectMessage,
  useProviders,
  adaptersForVendor,
  adapterWanted,
  isClaudeAccountId,
  formatTimeUntil,
  type ProviderDescriptor,
} from "./useProviders";

/**
 * Universal provider-account connection UI.
 *
 * - `CliOauthFlow` — start → open URL → paste code → complete (`claude`,
 *   any future `cli_oauth` adapter). Auto-starts on mount.
 * - `DeviceOauthFlow` — start → show user code + URL → poll until authorized
 *   (github, any `device_oauth` adapter). Auto-starts on mount.
 * - `ProviderAccountCard` — one adapter: status, account, connect/reconnect/
 *   disconnect, expanding the right flow inline.
 * - `ProviderAccountsPanel` — all adapters (or a vendor's subset).
 *
 * Every surface that connects a provider account goes through these —
 * ClaudeUsageReconnect (quota surfaces) wraps CliOauthFlow too. Don't fork.
 */

const OPAQUE_ACCOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The connected-account caption: an email or name reads; a raw account UUID doesn't. */
export function connectedAccountText(account: string | null | undefined): string {
  const value = account?.trim();
  return value && !OPAQUE_ACCOUNT_ID.test(value) ? value : "connected";
}

/* ────────────────────────── CLI OAuth (paste code) ─────────────────────── */

type CliPhase = "starting" | "code" | "completing" | "done";

export function CliOauthFlow({
  providerId,
  onDone,
  onCancel,
}: {
  providerId: string;
  onDone?: () => void;
  onCancel?: () => void;
}): React.ReactElement {
  const [phase, setPhase] = useState<CliPhase>("starting");
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const startedRef = useRef(false);

  useEffect(() => {
    if (startedRef.current) return; // StrictMode double-mount guard
    startedRef.current = true;
    void (async () => {
      try {
        const start = await providersApi.startCliLogin(providerId);
        setSessionId(start.session_id);
        setUrl(start.verification_uri);
        setPhase("code");
      } catch (e) {
        // Stay mounted so the error is visible; the user dismisses via Cancel.
        setError(e instanceof Error ? e.message : "couldn't start login");
      }
    })();
  }, [providerId]);

  const complete = async () => {
    if (!sessionId || !code.trim()) return;
    setError(null);
    setPhase("completing");
    try {
      await providersApi.completeCliLogin(providerId, sessionId, code.trim());
      setPhase("done");
      onDone?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "login failed");
      setPhase("code");
    }
  };

  if (phase === "done") {
    return <div className="text-caption text-emerald-300/90">Connected.</div>;
  }
  if (phase === "starting" && error) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-caption">
        <span role="alert" className="text-red-400/80">{error}</span>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="min-h-9 text-caption text-white/40 transition-colors hover:text-white/70"
          >
            Cancel
          </button>
        )}
      </div>
    );
  }
  if (phase === "starting") {
    return (
      <div className="flex items-center gap-2 text-caption text-white/50">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Starting login…
      </div>
    );
  }
  return (
    <div className="space-y-2">
      {url && (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-h-9 items-center gap-1 text-caption font-medium text-cyan-300 underline-offset-2 hover:underline focus-visible:rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400/60"
        >
          Open provider login
          <ExternalLink className="h-3 w-3" />
        </a>
      )}
      <div className="flex items-center gap-1.5">
        <input
          type="text"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void complete();
          }}
          placeholder="paste code here"
          aria-label="Authorization code"
          disabled={phase === "completing"}
          className="min-h-10 min-w-0 flex-1 rounded-md border border-white/15 bg-white/5 px-2 font-mono text-caption text-white/90 placeholder:text-white/25 focus:border-cyan-400/40 focus:outline-none disabled:opacity-50"
        />
        <button
          type="button"
          onClick={() => void complete()}
          disabled={phase === "completing" || !code.trim()}
          className="min-h-10 shrink-0 rounded-md border border-cyan-400/30 bg-cyan-400/10 px-3 text-caption font-medium text-cyan-300 transition-colors hover:bg-cyan-400/20 disabled:opacity-40"
        >
          {phase === "completing" ? "Verifying…" : "Submit"}
        </button>
      </div>
      {error && <div className="text-caption text-red-400/80">{error}</div>}
      {onCancel && (
        <button
          type="button"
          onClick={onCancel}
          disabled={phase === "completing"}
          className="min-h-9 text-caption text-white/40 transition-colors hover:text-white/70 disabled:opacity-40"
        >
          cancel
        </button>
      )}
    </div>
  );
}

/* ───────────────────────── API key (paste key) ─────────────────────────── */

export function ApiKeyFlow({
  providerId,
  credentialLabel = "API key",
  credentialHelp,
  setupUrl,
  onDone,
  onCancel,
}: {
  providerId: string;
  credentialLabel?: string;
  credentialHelp?: string;
  setupUrl?: string;
  onDone?: () => void;
  onCancel?: () => void;
}): React.ReactElement {
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!key.trim() || saving) return;
    setError(null);
    setSaving(true);
    try {
      await providersApi.setApiKey(providerId, key.trim());
      setKey("");
      setDone(true);
      onDone?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "invalid API key");
    } finally {
      setSaving(false);
    }
  };

  if (done) {
    return <div className="text-caption text-emerald-300/90">Connected.</div>;
  }
  return (
    <div className="space-y-2">
      <label htmlFor={`provider-key-${providerId}`} className="block text-body text-white/75">{credentialLabel}</label>
      {credentialHelp && <p className="text-body leading-6 text-white/60">{credentialHelp}</p>}
      {setupUrl && (
        <a href={setupUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-2 text-body text-cyan-300 underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400">
          Open developer console <ExternalLink className="h-3.5 w-3.5" />
        </a>
      )}
      <div className="flex items-center gap-2">
        <input
          id={`provider-key-${providerId}`}
          type="password"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void submit();
          }}
          placeholder={`paste ${credentialLabel.toLowerCase()}`}
          aria-label={credentialLabel}
          autoComplete="off"
          spellCheck={false}
          disabled={saving}
          className="min-h-11 min-w-0 flex-1 rounded-md border border-white/15 bg-white/5 px-2 font-mono text-reading text-white/90 placeholder:text-white/25 focus:border-cyan-400/40 focus:outline-none disabled:opacity-50"
        />
        <button
          type="button"
          onClick={() => void submit()}
          disabled={saving || !key.trim()}
          className="min-h-11 shrink-0 rounded-md border border-cyan-400/30 bg-cyan-400/10 px-3 text-body font-medium text-cyan-300 transition-colors hover:bg-cyan-400/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400 disabled:opacity-40"
        >
          {saving ? "Verifying…" : "Save"}
        </button>
      </div>
      <div className="text-caption text-white/30">
        Validated against the provider, then stored encrypted server-side.
      </div>
      {error && <div className="text-caption text-red-400/80">{error}</div>}
      {onCancel && (
        <button
          type="button"
          onClick={onCancel}
          disabled={saving}
          className="min-h-9 text-caption text-white/40 transition-colors hover:text-white/70 disabled:opacity-40"
        >
          cancel
        </button>
      )}
    </div>
  );
}

/* ─────────────────────── Server URL (self-hosted) ──────────────────────── */

export function EndpointFlow({
  providerId,
  urlLabel = "Server URL",
  initialUrl = "",
  credentialLabel = "API key (optional)",
  credentialHelp,
  takesKey = true,
  endpointHelp,
  onDone,
  onCancel,
}: {
  providerId: string;
  urlLabel?: string;
  initialUrl?: string;
  credentialLabel?: string;
  credentialHelp?: string;
  takesKey?: boolean;
  endpointHelp?: string;
  onDone?: () => void;
  onCancel?: () => void;
}): React.ReactElement {
  const [url, setUrl] = useState(initialUrl);
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = "min-h-11 w-full min-w-0 rounded-md border border-white/15 bg-white/5 px-2 font-mono text-reading text-white/90 placeholder:text-white/25 focus:border-cyan-400/40 focus:outline-none disabled:opacity-50";

  const submit = async () => {
    if (!url.trim() || saving) return;
    setError(null);
    setSaving(true);
    try {
      await providersApi.setEndpoint(providerId, url.trim(), key.trim() || undefined);
      setKey("");
      setDone(true);
      onDone?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "server unreachable");
    } finally {
      setSaving(false);
    }
  };

  if (done) return <div className="text-caption text-emerald-300/90">Connected.</div>;
  return (
    <div className="space-y-2">
      <label htmlFor={`provider-url-${providerId}`} className="block text-body text-white/75">{urlLabel}</label>
      <input
        id={`provider-url-${providerId}`}
        type="url"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") void submit(); }}
        placeholder={initialUrl || "http://host:11434"}
        autoComplete="off"
        spellCheck={false}
        disabled={saving}
        className={field}
      />
      {endpointHelp && <p className="text-body leading-6 text-white/60">{endpointHelp}</p>}
      {takesKey && <label htmlFor={`provider-key-${providerId}`} className="block pt-1 text-body text-white/75">{credentialLabel}</label>}
      {takesKey && credentialHelp && <p className="text-body leading-6 text-white/60">{credentialHelp}</p>}
      <div className="flex items-center gap-2">
        {takesKey && <input
          id={`provider-key-${providerId}`}
          type="password"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void submit(); }}
          placeholder="leave empty if not needed"
          autoComplete="off"
          spellCheck={false}
          disabled={saving}
          className={field}
        />}
        <button
          type="button"
          onClick={() => void submit()}
          disabled={saving || !url.trim()}
          className="min-h-11 shrink-0 rounded-md border border-cyan-400/30 bg-cyan-400/10 px-3 text-body font-medium text-cyan-300 transition-colors hover:bg-cyan-400/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400 disabled:opacity-40"
        >
          {saving ? "Checking…" : "Save"}
        </button>
      </div>
      <div className="text-caption text-white/30">{takesKey ? "The server is checked before anything is saved; a key is stored encrypted." : "The server is checked before anything is saved."}</div>
      {error && <div role="alert" className="select-text whitespace-pre-line text-caption text-red-400/80 [overflow-wrap:anywhere]">{error}</div>}
      {onCancel && (
        <button type="button" onClick={onCancel} disabled={saving} className="min-h-9 text-caption text-white/40 transition-colors hover:text-white/70 disabled:opacity-40">
          cancel
        </button>
      )}
    </div>
  );
}

/* ───────────────────────── Device OAuth (poll) ─────────────────────────── */

export function DeviceOauthFlow({
  providerId,
  onDone,
  onCancel,
}: {
  providerId: string;
  onDone?: () => void;
  onCancel?: () => void;
}): React.ReactElement {
  const [userCode, setUserCode] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<string>("starting");
  const [error, setError] = useState<string | null>(null);
  const startedRef = useRef(false);
  const stopRef = useRef(false);
  // Callers often pass an inline onDone; keep it out of the effect's deps so a
  // parent re-render can't tear down the poll loop (TASK-2197).
  const onDoneRef = useRef(onDone);
  useEffect(() => { onDoneRef.current = onDone; }, [onDone]);

  useEffect(() => {
    // Re-arm on every (re)run: StrictMode or a providerId change runs cleanup
    // first, and the already-running loop must keep polling.
    stopRef.current = false;
    if (startedRef.current) return () => { stopRef.current = true; };
    startedRef.current = true;
    void (async () => {
      try {
        const start = await providersApi.startDeviceFlow(providerId);
        setUserCode(start.user_code);
        setUrl(start.verification_uri);
        setStatus("pending");
        let interval = Math.max(3, start.interval || 5);
        const deadline = Date.now() + (start.expires_in || 900) * 1000;
        while (!stopRef.current && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, interval * 1000));
          if (stopRef.current) return;
          const poll = await providersApi.pollDeviceFlow(providerId, start.device_code, start.user_code);
          if (poll.status === "authorized") {
            setStatus("done");
            onDoneRef.current?.();
            return;
          }
          if (poll.status === "slow_down") interval += 5;
          else if (poll.status !== "pending") {
            setStatus("error");
            setError(poll.detail || poll.status);
            return;
          }
        }
        if (!stopRef.current) {
          setStatus("error");
          setError("login expired — try again");
        }
      } catch (e) {
        setStatus("error");
        setError(e instanceof Error ? e.message : "device flow failed");
      }
    })();
    return () => {
      stopRef.current = true;
    };
  }, [providerId]);

  if (status === "done") {
    return <div className="text-caption text-emerald-300/90">Connected.</div>;
  }
  return (
    <div className="space-y-2">
      {status === "starting" && (
        <div className="flex items-center gap-2 text-caption text-white/50">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Starting…
        </div>
      )}
      {userCode && url && (
        <div className="space-y-1.5">
          <div className="text-caption text-white/60">
            Enter this code at the provider:
          </div>
          <div className="flex items-center gap-2">
            <code className="rounded-md border border-white/15 bg-white/5 px-2.5 py-1.5 font-mono text-body tracking-[0.15em] text-white/95">
              {userCode}
            </code>
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-9 items-center gap-1 text-caption font-medium text-cyan-300 underline-offset-2 hover:underline"
            >
              Open <ExternalLink className="h-3 w-3" />
            </a>
          </div>
          {status === "pending" && (
            <div className="flex items-center gap-2 text-caption text-white/40">
              <Loader2 className="h-3 w-3 animate-spin" /> Waiting for approval…
            </div>
          )}
        </div>
      )}
      {error && <div className="text-caption text-red-400/80">{error}</div>}
      {onCancel && (
        <button
          type="button"
          onClick={onCancel}
          className="min-h-9 text-caption text-white/40 transition-colors hover:text-white/70"
        >
          cancel
        </button>
      )}
    </div>
  );
}

/* ─────────────────────────── Account card ──────────────────────────────── */

function statusDot(descriptor: ProviderDescriptor): string {
  const state = descriptor.health?.state;
  if (state === "broken") return "bg-red-400";
  if (state === "warning") return "bg-amber-400";
  if (state === "offline") return "bg-white/25";
  const { connection } = descriptor;
  if (connection.connected) return "bg-emerald-400";
  if (connection.status === "error") return "bg-red-400";
  if (connection.status === "pending") return "bg-amber-400";
  return "bg-white/25";
}

/** One-line credential health: expiry countdown + refresh status, or the
 *  warning/broken detail. Shared truth — don't re-derive elsewhere. */
export function HealthLine({
  health,
  authMethod,
}: {
  health: ProviderDescriptor["health"];
  authMethod?: ProviderDescriptor["connection"]["auth_method"];
}): React.ReactElement | null {
  if (!health) return null;
  if (health.state === "warning" || health.state === "broken") {
    return (
      <div
        className={clsx(
          "mt-1 text-caption leading-snug",
          health.state === "broken" ? "text-red-300/90" : "text-amber-300/90",
        )}
      >
        {health.detail ?? (health.state === "broken" ? "credential broken" : "credential expiring")}
        {health.state === "warning" && health.expires_at && (
          <> Expires in {formatTimeUntil(health.expires_at) ?? "moments"}.</>
        )}
      </div>
    );
  }
  if (health.state === "offline") {
    return (
      <div className="mt-1 text-caption leading-snug text-white/50" title={health.detail ?? undefined}>
        Offline{health.detail ? ` · ${health.detail}` : ""}
      </div>
    );
  }
  if (health.state !== "ok") return null;
  const until = formatTimeUntil(health.expires_at);
  if (authMethod === "api_key") {
    return until ? (
      <div className="mt-0.5 text-caption text-white/30">token expires in {until}</div>
    ) : null;
  }
  const refreshed = health.last_refresh_at
    ? new Date(health.last_refresh_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : null;
  if (!until && !refreshed) return null;
  // "renews", not "expires" — the access token auto-rotates on schedule; its
  // TTL is metabolism, not a deadline. Deadlines surface as warning/broken.
  return (
    <div className="mt-0.5 text-caption text-white/30">
      {until && <>token renews in {until}</>}
      {until && " · "}
      {refreshed ? `last renewed ${refreshed}` : "auto-renew ok"}
    </div>
  );
}

/** Inference-key accounts use a canonical usage-provider id, not a model alias.
 * Search, reporting-only, and OAuth credentials are not prepaid API accounts. */
export function balanceProviderForAccount(descriptor: ProviderDescriptor): string | null {
  if (!descriptor.connection.connected || !descriptor.auth_methods.includes("api_key") ||
      descriptor.category != null ||
      (descriptor.connection.auth_method != null && descriptor.connection.auth_method !== "api_key")) return null;
  return descriptor.id.replaceAll("-", "_");
}

export function ProviderAccountCard({
  descriptor,
  onChanged,
  setupRoutes,
}: {
  descriptor: ProviderDescriptor;
  /** Called after connect/disconnect so the parent can refresh the list. */
  onChanged?: () => void;
  /** First-run route status and selection, displayed alongside the credential controls. */
  setupRoutes?: React.ReactNode;
}): React.ReactElement {
  const inSetup = setupRoutes !== undefined;
  const method = descriptor.auth_methods[0] ?? null;
  // A reloaded tab resumes its pending browser login instead of a fresh Connect.
  const [connecting, setConnecting] = useState(
    () => method === "browser_oauth" && readPendingBrowserLogin(descriptor.id) !== null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { connection } = descriptor;
  const balanceProvider = inSetup ? null : balanceProviderForAccount(descriptor);
  const usage = useUsage(null, balanceProvider);
  const client = useQueryClient();
  const balanceReport = usage.data && (usage.data.kind === "balance" || usage.data.kind === "spend")
    ? usage.data : null;
  const reportForControl: ProviderUsage = balanceReport ?? {
    provider: balanceProvider ?? descriptor.id, display_name: descriptor.label,
    backend: null, kind: "balance", available: false, status: "not_implemented",
    error: null, fetched_at: null, cached: false, limits: [], balance_supported: false, balance: null,
  };

  async function onBalanceSaved() {
    const current = await usage.refresh({ afterWrite: true });
    if (!current || (current.kind !== "balance" && current.kind !== "spend") ||
        (current.manual_balance_supported === false && !current.balance))
      throw new Error("Balance saved, but current credit could not be refreshed.");
    void client.invalidateQueries({ queryKey: ["provider-usage"] });
    window.dispatchEvent(new Event(BALANCE_SAVED_EVENT));
  }

  const disconnect = async () => {
    if (!window.confirm(providerDisconnectMessage(descriptor))) return;
    setBusy(true);
    setError(null);
    try {
      const result = await providersApi.disconnect(descriptor.id);
      void client.invalidateQueries({ queryKey: ["model-catalog", "endpoints"] });
      if (result.remote_revocation === "unconfirmed") {
        setError("Local tokens removed. Disconnect BawtHub in ChatGPT Settings to confirm remote revocation.");
      }
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "disconnect failed");
    } finally {
      setBusy(false);
    }
  };

  const finished = () => {
    setConnecting(false);
    void client.invalidateQueries({ queryKey: ["model-catalog", "endpoints"] });
    onChanged?.();
  };

  return (
    <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3">
      <div className={clsx("flex items-center gap-2", inSetup && "flex-wrap")}>
        {!inSetup && <span aria-hidden="true" className={clsx("h-2 w-2 shrink-0 rounded-full", statusDot(descriptor))} />}
        <div className={clsx("min-w-0", inSetup ? "grow basis-36" : "flex-1")}>
          <div className={clsx("text-label font-medium text-white/85", inSetup ? "break-words" : "truncate")}>{descriptor.label}</div>
          <div className={clsx("text-caption", inSetup ? "break-words text-white/65" : "truncate text-white/40")}>
            {connection.connected
              ? `${connectedAccountText(connection.account)}${connection.connected_at ? ` · since ${new Date(connection.connected_at).toLocaleDateString()}` : ""}`
              : connection.status === "plan_disabled"
                ? "signed in · plan usage not enabled"
                : connection.status === "error"
                  ? "connection error"
                  : "not connected"}
          </div>
          <HealthLine health={descriptor.health} authMethod={connection.auth_method} />
        </div>
        {!connecting && method && (
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setConnecting(true)}
              disabled={busy}
              className={clsx(
                "rounded-md px-2.5 text-caption font-medium transition-colors focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40",
                inSetup ? "min-h-11" : "min-h-9",
                connection.connected
                  ? "border border-white/10 bg-white/5 text-white/60 hover:bg-white/10 hover:text-white"
                  : "border border-cyan-400/30 bg-cyan-400/10 text-cyan-300 hover:bg-cyan-400/20",
              )}
            >
              {connection.status === "plan_disabled" ? "Enable plan usage" : connection.connected ? "Reconnect" : "Connect"}
            </button>
            {/* Any saved login can be removed, a broken one too (TASK-4129). */}
            {connection.status !== "disconnected" && (
              <button
                type="button"
                onClick={() => void disconnect()}
                disabled={busy}
                aria-label={`Disconnect ${descriptor.label}`}
                title="Disconnect"
                className={clsx("grid place-items-center rounded-md border border-white/10 text-white/40 transition-colors hover:bg-red-400/10 hover:text-red-300 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40", inSetup ? "min-h-11 w-11" : "min-h-9 w-9")}
              >
                <Unplug className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
      </div>

      {setupRoutes}
      {descriptor.description && <p className="mt-2 text-body leading-6 text-white/60">{descriptor.description}</p>}
      {balanceProvider && <div className="mt-3 text-caption text-white/75">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span>API credit left</span>
          <span className={balanceReport?.balance ? "font-mono text-body tabular-nums text-emerald-300" : "text-white/60"}>
            {balanceReport?.balance ? balanceLeftText(balanceReport.balance)
              : usage.loading && !usage.data ? "Checking balance…"
                : usage.error || balanceReport?.error || (balanceReport && balanceReport.status !== "ok") ? "Balance unavailable"
                  : balanceReport?.manual_balance_supported === false ? "Balance unavailable"
                    : balanceReport?.balance_supported ? "No balance set" : "Balance needs the llm-bawt update"}
          </span>
        </div>
        <ProviderBalanceControl provider={reportForControl} onSaved={onBalanceSaved} />
      </div>}
      {connecting && (
        <div className="mt-3 border-t border-white/[0.06] pt-3">
          {method === "browser_oauth" ? (
            <BrowserOauthFlow providerId={descriptor.id} providerLabel={descriptor.label} onDone={finished} onCancel={() => setConnecting(false)} />
          ) : method === "cli_oauth" ? (
            <CliOauthFlow providerId={descriptor.id} onDone={finished} onCancel={() => setConnecting(false)} />
          ) : method === "device_oauth" ? (
            <DeviceOauthFlow providerId={descriptor.id} onDone={finished} onCancel={() => setConnecting(false)} />
          ) : method === "api_key" ? (
            <ApiKeyFlow providerId={descriptor.id} credentialLabel={descriptor.credential_label} credentialHelp={descriptor.credential_help} setupUrl={descriptor.setup_url} onDone={finished} onCancel={() => setConnecting(false)} />
          ) : method === "endpoint" ? (
            <EndpointFlow providerId={descriptor.id} urlLabel={descriptor.endpoint_label} initialUrl={descriptor.connection.connected ? String(descriptor.connection.meta?.base_url ?? descriptor.endpoint_default ?? "") : descriptor.endpoint_default ?? ""} credentialLabel={descriptor.credential_label} credentialHelp={descriptor.credential_help} takesKey={descriptor.endpoint_key !== false} endpointHelp={descriptor.endpoint_help} onDone={finished} onCancel={() => setConnecting(false)} />
          ) : (
            <div className="text-caption text-white/40">
              This provider is configured via backend environment/config.
            </div>
          )}
        </div>
      )}
      {error && <div className="mt-2 text-caption text-red-400/80">{error}</div>}
    </div>
  );
}

/* ─────────────────────────── Accounts panel ────────────────────────────── */

export default function ProviderAccountsPanel({
  vendor,
  only,
  include,
  className,
}: {
  /** Model-catalog vendor key — limits the panel to that vendor's adapters.
   *  Omit to show every registered provider connection. */
  vendor?: string | null;
  /** Explicit adapter-id filter (e.g. just the unhealthy ones). */
  only?: string[];
  /** Predicate filter, e.g. `isModelProviderAccount` on Settings → Models. */
  include?: (descriptor: ProviderDescriptor) => boolean;
  className?: string;
}): React.ReactElement | null {
  const { providers, loading, error, refresh } = useProviders();
  const wanted = vendor ? adaptersForVendor(vendor) : null;
  const shown = (providers ?? []).filter(
    (p) => (!wanted || adapterWanted(wanted, p.id)) && (!only || only.includes(p.id)) && (!include || include(p)),
  );
  const showsClaude = !only && shown.some((p) => isClaudeAccountId(p.id));

  // Vendor-scoped with no matching adapters → nothing to render at all.
  if (wanted && wanted.length === 0) return null;

  return (
    <div className={clsx("space-y-2", className)}>
      {loading && !providers && (
        <div className="flex items-center gap-2 text-caption text-white/40">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading accounts…
        </div>
      )}
      {error && <div className="text-caption text-red-400/80">{error}</div>}
      {shown.map((d) => (
        <ProviderAccountCard key={d.id} descriptor={d} onChanged={() => void refresh()} />
      ))}
      {showsClaude && <AddClaudeAccount onAdded={() => void refresh()} />}
      {!loading && !error && shown.length === 0 && (
        <div className="text-caption text-white/35">No connectable providers.</div>
      )}
    </div>
  );
}

/** TASK-3033: add another Claude subscription; it then connects like the first. */
function AddClaudeAccount({ onAdded }: { onAdded: () => void }): React.ReactElement {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await providersApi.addClaudeAccount();
            onAdded();
          } catch (e) {
            setError(e instanceof Error ? e.message : "Couldn't add the account");
          } finally {
            setBusy(false);
          }
        }}
        className="min-h-11 rounded-md border border-white/10 bg-white/[0.03] px-3 text-caption font-medium text-white/70 transition-colors hover:bg-white/[0.07] disabled:opacity-50"
      >
        {busy ? "Adding…" : "+ Add Claude account"}
      </button>
      {error && <span className="text-caption text-red-400/80">{error}</span>}
    </div>
  );
}
