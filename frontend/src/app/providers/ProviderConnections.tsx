"use client";

import { confirmAction } from "@/lib/ui/confirmAction";
import clsx from "clsx";
import { useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Loader2, Unplug } from "lucide-react";
import React, { useState } from "react";
import BrowserOauthFlow from "./BrowserOauthFlow";
import { useCliLogin, useDeviceLogin } from "./useProviderLogin";
import { readPendingBrowserLogin } from "./browserOauthPending";
import {
  providersApi,
  providerDisconnectEffect,
  splitNumbered,
  formatTimeUntil,
  type ProviderDescriptor,
} from "./useProviders";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { useSaveSection } from "@/lib/ui/SaveBar";

/**
 * Universal provider-account connection UI.
 *
 * - `CliOauthFlow` — start → open URL → paste code → complete (`claude`,
 *   any future `cli_oauth` adapter). Auto-starts on mount.
 * - `DeviceOauthFlow` — start → show user code + URL → poll until authorized
 *   (github, any `device_oauth` adapter). Auto-starts on mount.
 * - `ProviderAccountCard` — one adapter: status, account, connect/reconnect/
 *   disconnect, expanding the right flow inline.
 *
 * `ProviderAccounts.tsx` lists them: named API keys as rows, the rest as cards.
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

export function CliOauthFlow({
  providerId,
  onDone,
  onCancel,
}: {
  providerId: string;
  onDone?: () => void;
  onCancel?: () => void;
}): React.ReactElement {
  const { phase, url, code, setCode, error, complete } = useCliLogin(providerId, onDone);
  useSaveSection({ dirty: phase !== "done" && !!code.trim(), discard: () => setCode("") });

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
            className="min-h-9 pointer-coarse:min-h-11 text-caption text-white/40 transition-colors hover:text-white/70"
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
          className="inline-flex min-h-9 pointer-coarse:min-h-11 items-center gap-1 text-caption font-medium text-cyan-300 underline-offset-2 hover:underline focus-visible:rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400/60"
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
          className="min-h-9 pointer-coarse:min-h-11 text-caption text-white/40 transition-colors hover:text-white/70 disabled:opacity-40"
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
  useSaveSection({ dirty: !done && !!key.trim(), discard: () => setKey("") });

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
      {error && <div role="alert" className="text-caption text-red-400/80">{error}</div>}
      {onCancel && (
        <button
          type="button"
          onClick={onCancel}
          disabled={saving}
          className="min-h-9 pointer-coarse:min-h-11 text-caption text-white/40 transition-colors hover:text-white/70 disabled:opacity-40"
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
  useSaveSection({ dirty: !done && (url !== initialUrl || !!key), discard: () => { setUrl(initialUrl); setKey(""); } });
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
        <button type="button" onClick={onCancel} disabled={saving} className="min-h-9 pointer-coarse:min-h-11 text-caption text-white/40 transition-colors hover:text-white/70 disabled:opacity-40">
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
  const { userCode, url, status, error } = useDeviceLogin(providerId, onDone);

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
              className="inline-flex min-h-9 pointer-coarse:min-h-11 items-center gap-1 text-caption font-medium text-cyan-300 underline-offset-2 hover:underline"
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
          className="min-h-9 pointer-coarse:min-h-11 text-caption text-white/40 transition-colors hover:text-white/70"
        >
          cancel
        </button>
      )}
    </div>
  );
}

/* ─────────────────────────── Account card ──────────────────────────────── */

export function statusDot(descriptor: ProviderDescriptor): string {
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

/** The usage report of a connected API key; null for every other kind of account. */
export function balanceProviderForAccount({ id, key, connection }: ProviderDescriptor): string | null {
  if (!key || !connection.connected) return null;
  const { base, number } = splitNumbered(id);
  const report = base.replaceAll("-", "_");
  return number > 1 ? `${report}-${number}` : report;
}

export function ProviderAccountCard({
  descriptor,
  onChanged,
}: {
  descriptor: ProviderDescriptor;
  /** Called after connect/disconnect so the parent can refresh the list. */
  onChanged?: () => void;
}): React.ReactElement {
  const canManage = useIsAdmin();
  const method = descriptor.auth_methods[0] ?? null;
  // A reloaded tab resumes its pending browser login instead of a fresh Connect.
  const [connecting, setConnecting] = useState(
    () => method === "browser_oauth" && readPendingBrowserLogin(descriptor.id) !== null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { connection } = descriptor;
  const client = useQueryClient();

  const disconnect = async () => {
    if (!(await confirmAction({
      title: `Disconnect ${descriptor.label}?`,
      description: providerDisconnectEffect(descriptor),
      confirmLabel: "Disconnect",
    }))) return;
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
      <div className={"flex items-center gap-2"}>
        <span aria-hidden="true" className={clsx("h-2 w-2 shrink-0 rounded-full", statusDot(descriptor))} />
        <div className={"min-w-0 flex-1"}>
          <div className={"truncate text-label font-medium text-white/85"}>{descriptor.label}</div>
          <div className={"truncate text-caption text-white/40"}>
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
        {canManage && !connecting && method && (
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setConnecting(true)}
              disabled={busy}
              className={clsx(
                "min-h-9 pointer-coarse:min-h-11 rounded-md px-2.5 text-caption font-medium transition-colors focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40",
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
                className={"grid min-h-9 pointer-coarse:min-h-11 w-9 place-items-center rounded-md border border-white/10 text-white/40 transition-colors hover:bg-red-400/10 hover:text-red-300 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40"}
              >
                <Unplug className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
      </div>

      {descriptor.description && <p className="mt-2 text-body leading-6 text-white/60">{descriptor.description}</p>}
      {canManage && connecting && (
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
