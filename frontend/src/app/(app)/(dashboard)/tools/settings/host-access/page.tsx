"use client";

import { failureShownByCaller } from "@/lib/backgroundRequest";
import { confirmAction } from "@/lib/ui/confirmAction";
import { Check, Copy, Loader2, Pencil, Plus, ShieldCheck, Trash2, X } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { ADMIN_ONLY_NOTE, useIsAdmin } from "@/lib/useIsAdmin";
import { randomUuid } from "@/lib/randomUuid";
import { useSaveSection, useUnsavedChanges } from "@/lib/ui/SaveBar";
import LoadError from "../../_components/LoadError";
import SectionHeader from "../_components/SectionHeader";
import { LOGIN_OK, describeFailure, lastUsedOldKey, needsNewKey, hostCheckAccess, type HostCheckAccess } from "./hostAccessState";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { ApiError } from "@/lib/apiClient";
import { api, requestApi } from "@/lib/opsApi";
import { JobOutcomeError, ops } from "../../approvals/_lib/useGovernance";
import { copyToClipboard } from "@/lib/clipboard";
import { busyClick } from "@/lib/pressFeedback";

/**
 * Settings > Host access (TASK-2430): the hosts the bots may SSH into, the
 * bot public key, and Verify / Add key / Remove key through the approved
 * llm-bawt.host-key-* operations. Records refresh from ops job events.
 *
 * TASK-2520: a guided setup per host. Read the host key and confirm its
 * fingerprint, authorize the bot key once on the host, then test. A passing
 * test also lets the bots' own ssh reach the host.
 */

type Host = {
  id: number;
  label: string;
  host: string;
  port: number;
  login_user: string;
  status: string;
  passwordless_sudo: boolean | null;
  last_op: string | null;
  last_job_id: string | null;
  last_checked_at: string | null;
  // Settled job result: verify fields on success, {state, error} otherwise.
  known_host_keys: string[];
  login_key_fingerprint?: string | null;
  last_result: {
    docker?: unknown; groups?: unknown; state?: unknown; error?: unknown;
    scanned_host_keys?: unknown; bot_ssh_config?: unknown;
  } | null;
};

type ScannedKey = { key: string; fingerprint: string };

const KEY_TYPES: Record<string, [label: string, file: string]> = {
  "ssh-ed25519": ["Ed25519", "ed25519"],
  "ssh-rsa": ["RSA", "rsa"],
};
const keyAlgo = (key: string) => key.split(" ")[0] ?? "";
const keyType = (key: string) =>
  KEY_TYPES[keyAlgo(key)]?.[0] ?? (keyAlgo(key).startsWith("ecdsa-") ? "ECDSA" : keyAlgo(key));
const checkCommand = (key: string) => {
  const file = KEY_TYPES[keyAlgo(key)]?.[1] ?? (keyAlgo(key).startsWith("ecdsa-") ? "ecdsa" : "ed25519");
  return `ssh-keygen -lf /etc/ssh/ssh_host_${file}_key.pub`;
};

function scannedKeys(h: Host): ScannedKey[] {
  const raw = h.last_op === "scan" ? h.last_result?.scanned_host_keys : undefined;
  if (!Array.isArray(raw)) return [];
  return raw.filter((k): k is ScannedKey =>
    !!k && typeof k.key === "string" && typeof k.fingerprint === "string");
}


function dockerAccess(h: Host): string {
  const v = h.last_op === "verify" ? h.last_result?.docker : undefined;
  return typeof v === "boolean" ? (v ? "yes" : "no") : "not checked";
}

function lastError(h: Host) {
  const r = h.last_result;
  if (!r || typeof r.error !== "string" || !r.error) return null;
  return describeFailure(typeof r.state === "string" ? r.state : null, r.error, h.last_op);
}
type BotKeyResponse = { public_key: string | null; fingerprint: string | null; error?: string } | null;
type BotKey = { public_key: string; fingerprint: string };

const PUBLIC_KEY = /^ecdsa-sha2-nistp384 [A-Za-z0-9+/]{182}==(?: [A-Za-z0-9@._-]{1,64})?$/;

function usableBotKey(raw: BotKeyResponse): BotKey | null {
  if (!raw || typeof raw.public_key !== "string" || typeof raw.fingerprint !== "string") return null;
  return PUBLIC_KEY.test(raw.public_key.trim()) ? { public_key: raw.public_key.trim(), fingerprint: raw.fingerprint } : null;
}
type Draft = { label: string; host: string; port: string; login_user: string };
type HostOp = "scan" | "verify" | "add" | "remove";

// host.docker.internal reaches the machine running this installation from
// inside its containers (Docker Desktop on macOS/Windows; Linux tenants map it).
const EMPTY: Draft = { label: "this-computer", host: "host.docker.internal", port: "22", login_user: "" };

const PLATFORM_HELP: { name: string; steps: string }[] = [
  { name: "macOS", steps: "System Settings > General > Sharing > turn on Remote Login, and allow your user. The login user is your short user name (run whoami in Terminal)." },
  { name: "Linux", steps: "Install and start the OpenSSH server (for example sudo apt install openssh-server, then sudo systemctl enable --now ssh)." },
  { name: "Windows", steps: "Settings > System > Optional features > add OpenSSH Server, then start the sshd service." },
];

const STATUS_TONE: Record<string, string> = {
  verified: "bg-emerald-500/15 text-emerald-300",
  trusted: "bg-sky-500/15 text-sky-300",
  key_present: "bg-emerald-500/15 text-emerald-300",
  key_removed: "bg-white/10 text-white/60",
  login_failed: "bg-red-500/15 text-red-300",
  failed: "bg-red-500/15 text-red-300",
};

const OP_LABEL: Record<string, string> = { scan: "Read host key", verify: "Test SSH login", add: "Update key", remove: "Revoke key" };
type AccessState = HostCheckAccess | "checking";

const CHECK_ACCESS: Record<AccessState, string> = {
  checking: "Checking whether host checks are available…",
  verified: "Identity verified. Host checks are available.",
  "sign-in": "Your sign-in is missing or expired. Sign in on this site to run host checks.",
  legacy: "Host checks are unavailable on this site in legacy or enrollment-only mode without a verified identity. Selecting a profile doesn’t enable them.",
  unavailable: "Couldn’t verify access to host checks. Check access again, or ask the installation owner if this keeps happening.",
};

async function probeHostAccess(): Promise<HostCheckAccess> {
  try {
    const access = hostCheckAccess(await requestApi<{ sign_in?: unknown; entity_id?: unknown }>("/api/chat/auth"));
    if (access !== "sign-in") return access;
    // The same-origin SignInGate only opens its sign-in form for a finished owner setup.
    const owner = await requestApi<{ state?: unknown }>("/api/setup/owner");
    return owner.state === "done" ? "sign-in" : "unavailable";
  } catch {
    return "unavailable";
  }
}

function installCommand(key: string): string {
  // Starts a new line first, in case the file's last line has no newline.
  return `mkdir -p ~/.ssh && chmod 700 ~/.ssh && touch ~/.ssh/authorized_keys && { [ -z "$(tail -c 1 ~/.ssh/authorized_keys)" ] || echo >> ~/.ssh/authorized_keys; } && echo '${key}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`;
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function HostForm({ initial, onSave, onCancel }: { initial: Draft; onSave: (d: Draft) => Promise<void>; onCancel: () => void }) {
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useSaveSection({ dirty: (Object.keys(initial) as (keyof Draft)[]).some((key) => draft[key] !== initial[key]), discard: onCancel });
  const field = (key: keyof Draft, label: string, placeholder: string, mode?: "numeric") => (
    <label className="flex min-w-0 flex-col gap-1 text-caption text-white/60">
      {label}
      <input
        className="min-h-[44px] rounded-lg border border-white/10 bg-white/5 px-3 text-body text-[var(--text-primary)]"
        value={draft[key]}
        inputMode={mode}
        placeholder={placeholder}
        onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
      />
    </label>
  );
  return (
    <form
      className="grid gap-3 rounded-xl border border-white/10 bg-white/[0.03] p-3 @sm:grid-cols-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        setError(null);
        try { await onSave(draft); } catch (failure) { setError(errorText(failure)); } finally { setBusy(false); }
      }}
    >
      {field("label", "Label", "nas")}
      {field("host", "Host", "nas.lan")}
      {field("login_user", "Login user", "deploy")}
      {field("port", "Port", "22", "numeric")}
      {error && <p role="alert" className="rounded-lg bg-red-500/10 px-3 py-2 text-caption text-red-300 @sm:col-span-2">Couldn’t save this host: {error}</p>}
      <div className="flex gap-2 @sm:col-span-2">
        <button type="submit" disabled={busy} className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-violet-500/80 px-4 text-body text-white disabled:opacity-50">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Save
        </button>
        <button type="button" disabled={busy} onClick={onCancel} className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border btn-raised px-4 text-body disabled:opacity-50">
          <X className="h-4 w-4" /> Cancel
        </button>
      </div>
    </form>
  );
}

export default function HostAccessPage() {
  const query = useQuery({
    queryKey: ["host-access"],
    queryFn: () => api<{ hosts: Host[]; bot_key: BotKeyResponse }>("/ops/host-access", failureShownByCaller()),
  });
  const hosts = query.data?.hosts ?? [];
  const botKey = usableBotKey(query.data?.bot_key ?? null);
  const botKeyError = query.data?.bot_key?.error;
  const loaded = !query.isPending;
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [testing, setTesting] = useState<number | null>(null);
  const [access, setAccess] = useState<AccessState>("checking");
  const [checkPrevented, setCheckPrevented] = useState(false);
  const canManage = useIsAdmin();
  // A signed-in person who isn't an admin is "verified" too, but every check would be refused.
  const canCheck = canManage && access === "verified";

  useEffect(() => {
    let active = true;
    void probeHostAccess().then((next) => { if (active) setAccess(next); });
    return () => { active = false; };
  }, []);

  const retryAccess = async () => {
    setAccess("checking");
    setCheckPrevented(false);
    setAccess(await probeHostAccess());
  };

  // One form at a time: opening another asks before dropping what was typed.
  const { confirmLeave } = useUnsavedChanges();
  const edit = async (id: number | "new") => {
    if (editing !== null && !(await confirmLeave("Switch"))) return;
    setError(null);
    setEditing(id);
  };

  const load = useCallback(async () => { await query.refetch(); }, [query]);
  useLiveRefresh(() => { void load(); }, { systemKinds: ["ops_job"] });

  const save = async (id: number | "new", d: Draft) => {
    const body = { label: d.label.trim(), host: d.host.trim(), port: Number(d.port) || 22, login_user: d.login_user.trim() };
    // A failure is the form's to show, beside its Save button.
    await api(id === "new" ? "/ops/host-access" : `/ops/host-access/${id}`, {
      method: id === "new" ? "POST" : "PATCH",
      body: JSON.stringify(body),
    });
    setEditing(null);
    await load();
  };

  const remove = async (h: Host) => {
    if (!(await confirmAction({
      title: `Delete the host record “${h.label}”?`,
      description: "This does not remove the key from the host.",
      confirmLabel: "Delete host",
    }))) return;
    setError(null);
    setDeleting(h.id);
    try {
      await api(`/ops/host-access/${h.id}`, { method: "DELETE" });
      await load();
    } catch (e) {
      setError(`Couldn’t delete ${h.label}: ${errorText(e)}`);
    } finally {
      setDeleting(null);
    }
  };

  const hostAction = async (h: Host, op: HostOp | "confirm" | "prepare", action: () => void | Promise<unknown>) => {
    if (!canCheck || running !== null) return;
    setError(null);
    setRunning(`${h.id}:${op}`);
    try {
      // Check again at the click, not against the displayed access state or a selected profile.
      const current = await probeHostAccess();
      if (current !== "verified") {
        setAccess(current);
        setTesting(null);
        setCheckPrevented(true);
        return;
      }
      await action();
    } catch (e) {
      // The server guard remains authoritative if access changes after the probe.
      // Recheck only access, never replay an operation.
      if (e instanceof ApiError && ["sign_in_required", "user_required", "auth_unavailable"].includes(e.code ?? "")) {
        setTesting(null);
        setAccess("checking");
        const current = await probeHostAccess();
        setAccess(current === "verified" ? "unavailable" : current);
      } else if (!(e instanceof JobOutcomeError)) {
        setError(errorText(e));
      }
    } finally {
      if (op !== "prepare") await load();
      setRunning(null);
    }
  };

  const run = (h: Host, op: HostOp) => hostAction(h, op,
    () => ops.dispatch(`llm-bawt.host-key-${op}`, { host_id: h.id }, randomUuid()));

  const copyKey = async () => {
    if (!botKey) return;
    if (!(await copyToClipboard(installCommand(botKey.public_key)))) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  // Trust exactly the one key the user checked on the host, never the others offered.
  const confirmKey = (h: Host, k: ScannedKey) => hostAction(h, "confirm", async () => {
    if (!(await confirmAction({
      title: `Trust ${h.host}'s ${keyType(k.key)} host key?`,
      description: <div className="space-y-2">
        <code className="block select-all break-all font-mono text-caption text-white/90">{k.fingerprint}</code>
        <p>Only trust it if this command, run on that computer, shows the same fingerprint:</p>
        <code className="block select-all break-all font-mono text-caption text-white/90">{checkCommand(k.key)}</code>
      </div>,
      confirmLabel: "Trust key",
      tone: "warn",
    }))) return;
    await api(`/ops/host-access/${h.id}/confirm-host-key`, {
      method: "POST",
      body: JSON.stringify({ fingerprints: [k.fingerprint] }),
    });
  });

  const opButton = (h: Host, op: HostOp, label: string, primary = false) => (
    <button
      key={op}
      disabled={running !== null}
      onClick={() => run(h, op)}
      className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg px-3 text-body disabled:opacity-50 btn-raised ${primary ? "btn-edged btn-violet" : "border"}`}
    >
      {running === `${h.id}:${op}` && <Loader2 className="h-4 w-4 animate-spin" />} {label}
    </button>
  );

  return (
    <div className="@container flex flex-col gap-4">
      <SectionHeader
        title="Host access"
        description={canManage ? "Manage registered hosts and check whether bots can sign in over SSH with this installation’s key."
          : `The computers bots may sign in to over SSH. ${ADMIN_ONLY_NOTE}`}
        rightSlot={canManage && editing === null && (
          <button onClick={(event) => busyClick(event, () => edit("new"))} className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border btn-raised px-3 text-body">
            <Plus className="h-4 w-4" /> Add host
          </button>
        )}
      />

      {canManage && <div className={`rounded-lg px-3 py-2 text-body ${canCheck || access === "checking" ? "border border-white/10 text-white/80" : "bg-amber-500/10 text-amber-200"}`}>
        <p role="status">{CHECK_ACCESS[access]}{checkPrevented && " No host check was started."}</p>
        {access === "sign-in" && (
          <button type="button" onClick={() => window.location.reload()} className="mt-2 min-h-[44px] rounded-lg border btn-raised px-3">Return to sign-in</button>
        )}
        {access === "unavailable" && (
          <button type="button" disabled={running !== null} onClick={() => void retryAccess()} className="mt-2 min-h-[44px] rounded-lg border btn-raised px-3 disabled:opacity-50">Check access again</button>
        )}
      </div>}

      <LoadError what="Hosts" load={query} />
      {error && <p role="alert" className="rounded-lg bg-red-500/10 px-3 py-2 text-caption text-red-300">{error}</p>}

      {canCheck && (
        <>
          <details className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
            <summary className="min-h-[44px] cursor-pointer content-center text-body text-white/80">Bot key setup (only if needed)</summary>
            {botKey ? (
              <>
                <p className="mb-2 break-all font-mono text-caption text-white/60">{botKey.fingerprint}</p>
                <p className="mb-1 text-caption text-white/50">Authorize it once: on the host, open a terminal as the login user and run this command. It only adds this key.</p>
                <pre className="max-w-full overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-black/30 p-2 font-mono text-caption text-white/80">{installCommand(botKey.public_key)}</pre>
                <button onClick={copyKey} className="mt-2 inline-flex min-h-[44px] items-center gap-2 rounded-lg border btn-raised px-3 text-body">
                  {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} {copied ? "Copied" : "Copy command"}
                </button>
              </>
            ) : (
              <p className="text-caption text-white/50">{loaded ? `The bot key is unavailable${botKeyError ? `: ${botKeyError}` : "."} The agent bridge creates it on start when its SSH volume is writable; update the installation if this persists.` : "Loading…"}</p>
            )}
          </details>

          <details className="rounded-xl border border-white/10 bg-white/[0.03] p-3 text-caption text-white/60">
            <summary className="min-h-[44px] cursor-pointer content-center text-body text-white/80">Turn on SSH on the host</summary>
            <ul className="mt-2 flex flex-col gap-2">
              {PLATFORM_HELP.map((p) => <li key={p.name}><span className="text-white/80">{p.name}:</span> {p.steps}</li>)}
            </ul>
          </details>
        </>
      )}

      {editing === "new" && <HostForm initial={EMPTY} onSave={(d) => save("new", d)} onCancel={() => setEditing(null)} />}

      {query.data && hosts.length === 0 && editing !== "new" && (
        <p className="text-caption text-white/50">No hosts yet.{canManage && " Add one; the defaults point at the computer running this installation."}</p>
      )}

      {/* Desktop uses the space: host cards flow into columns. */}
      <ul className="grid items-start gap-3 @[56rem]:grid-cols-2 @[80rem]:grid-cols-3">
        {hosts.map((h) => {
          const pinned = h.known_host_keys.length > 0;
          const scanned = scannedKeys(h);
          const oldKeyReported = needsNewKey(h.last_result?.error);
          const oldKey = h.status !== "key_removed" && lastUsedOldKey(h.login_key_fingerprint, botKey?.fingerprint);
          const guidanceOpen = canCheck && !pinned && testing === h.id;
          return (
          <li key={h.id} className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
            {editing === h.id ? (
              <HostForm
                initial={{ label: h.label, host: h.host, port: String(h.port), login_user: h.login_user }}
                onSave={(d) => save(h.id, d)}
                onCancel={() => setEditing(null)}
              />
            ) : (
              <>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-body font-medium text-[var(--text-primary)]">{h.label}</p>
                    <p className="break-all font-mono text-caption text-white/60">{h.login_user}@{h.host}{h.port !== 22 ? `:${h.port}` : ""}</p>
                  </div>
                  <span className={`rounded-full px-2 py-0.5 text-caption ${STATUS_TONE[h.status] ?? "bg-amber-500/15 text-amber-300"}`}>{h.status === "unverified" ? "Not tested here" : h.status.replace(/_/g, " ")}</span>
                </div>
                {h.status === "unverified" && (
                  <p className="mt-1 text-body text-white/70">This entry is registered, but this installation hasn’t checked it. That doesn’t mean SSH is broken.</p>
                )}
                {h.last_checked_at && (
                  <p className="mt-1 flex flex-wrap gap-x-3 text-caption text-white/70" role="status">
                    <span>Last check: {new Date(h.last_checked_at).toLocaleString()}{h.last_op ? ` · ${OP_LABEL[h.last_op] ?? h.last_op}` : ""}</span>
                    {h.last_op === "scan" && scanned.length > 0 && <span>Host key read; no login attempted.</span>}
                    {h.last_op === "verify" && LOGIN_OK.has(h.status) && (
                      <>
                        <span>SSH login passed.</span>
                        <span title="Result of sudo -n true, not a check of which commands are allowed">sudo -n probe: {h.passwordless_sudo == null ? "not checked" : h.passwordless_sudo ? "ran without a password" : "did not run"}</span>
                        <span>Docker: {dockerAccess(h)}</span>
                        {h.last_result?.bot_ssh_config === "installed" && <span>Bots can use <code>ssh bawthub-host-{h.id}</code>.</span>}
                      </>
                    )}
                  </p>
                )}
                {(() => {
                  const failure = lastError(h);
                  return failure && (
                    <div className="mt-1 text-caption">
                      <p className="break-words text-amber-300/90"><strong>{failure.category}:</strong> {canCheck ? failure.message : "The last check failed."}</p>
                      <details className="text-white/50">
                        <summary className="cursor-pointer">Details</summary>
                        <p className="break-words font-mono">{failure.detail}</p>
                      </details>
                    </div>
                  );
                })()}
                {oldKey && !oldKeyReported && (
                  <p className="mt-1 text-body text-amber-300/90">Still on the bots’ previous key when they last signed in.{canCheck && pinned ? " Choose Update key to switch it." : ""}</p>
                )}
                {canCheck && <p className="mt-2 text-caption text-white/70">{pinned ? "Host key trusted. Test with the existing bot key." : "No host key trusted yet. Start a test to read and confirm it."}</p>}
                {canManage && <div className="mt-3 flex flex-wrap gap-2">
                  {canCheck && (
                    <button type="button" disabled={running !== null}
                      aria-expanded={pinned ? undefined : guidanceOpen}
                      aria-controls={pinned ? undefined : `host-trust-${h.id}`}
                      onClick={() => {
                        if (pinned) void run(h, "verify");
                        else if (guidanceOpen) setTesting(null);
                        else void hostAction(h, "prepare", () => setTesting(h.id));
                      }}
                      className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-violet-500/80 px-3 text-body text-white disabled:opacity-50">
                      {(running === `${h.id}:verify` || running === `${h.id}:prepare`) && <Loader2 className="h-4 w-4 animate-spin" />} Test SSH login
                    </button>
                  )}
                  {canCheck && pinned && (oldKeyReported || oldKey) && opButton(h, "add", "Update key")}
                  {canCheck && pinned && opButton(h, "remove", "Revoke key")}
                  <button aria-label={`Edit ${h.label}`} onClick={(event) => busyClick(event, () => edit(h.id))} className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border btn-raised"><Pencil className="h-4 w-4" /></button>
                  <button aria-label={`Delete ${h.label}`} disabled={deleting === h.id} onClick={() => remove(h)} className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border btn-raised btn-danger disabled:opacity-50">{deleting === h.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}</button>
                </div>}
                {canCheck && !pinned && (
                  <div id={`host-trust-${h.id}`} hidden={!guidanceOpen} className="mt-3 rounded-lg border border-white/10 p-3 text-body text-white/80">
                    <p>Read the host key first. Compare its fingerprint on that computer before trusting it. Then choose <strong>Test SSH login</strong> again. If the bot key is already authorized, don’t install it again.</p>
                    <div className="mt-2">{opButton(h, "scan", scanned.length ? "Read host key again" : "Read host key", scanned.length === 0)}</div>
                    {scanned.length > 0 && (
                      <ul className="mt-2 flex flex-col gap-2">
                        {scanned.map((k) => (
                          <li key={k.key} className="rounded-lg bg-black/20 p-2">
                            <p>{keyType(k.key)}</p>
                            <p className="break-all font-mono text-caption">{k.fingerprint}</p>
                            <p className="break-all font-mono text-caption">On the host: {checkCommand(k.key)}</p>
                            <button type="button" disabled={running !== null} onClick={() => confirmKey(h, k)} className="mt-2 inline-flex min-h-[44px] items-center gap-2 rounded-lg border btn-raised px-3 text-body disabled:opacity-50">
                              {running === `${h.id}:confirm` ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />} Trust this key
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </>
            )}
          </li>
          );
        })}
      </ul>
    </div>
  );
}
