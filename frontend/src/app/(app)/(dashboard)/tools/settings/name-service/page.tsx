"use client";

import { SecretField } from "@/lib/ui/SecretField";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import type { IssuedName, NamePolicy } from "@/lib/wire/settings";
import { Fragment, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Search } from "lucide-react";
import clsx from "clsx";
import { useSaveSection } from "@/lib/ui/SaveBar";
import LoadError from "../../_components/LoadError";
import SectionHeader from "../_components/SectionHeader";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { notify } from "@/lib/notifications/notify";
import { INSTALL_CAPABILITIES_QUERY_KEY } from "@/app/installCapabilitiesQuery";
import { NAVIGATION_QUERY_KEY } from "@/lib/navigation/client";
import { copyToClipboard } from "@/lib/clipboard";
import { ApiError } from "@/lib/apiClient";
import { serverErrorAlreadyShown } from "@/lib/requestError";
import { requestApi } from "@/lib/opsApi";
import {
  NAME_SERVICE_API, STATUS_LABEL, filterNames, invalidWords, nameFacts, nameParts, parseWords, problemText, sortNames, when,
  type NameServiceView,
} from "./nameServiceView";

/**
 * Settings › Name service (TASK-3041): what an install name service has issued
 * under its operator's domain. The owner connects it once with its admin
 * token, then lists names, suspends or deletes one with a reason, and edits
 * the blocked words, reserved names and the public-name disclaimer. The page
 * refreshes after each change and on app resync; it never polls.
 */

const KEY = ["name-service"];
const field = "w-full rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-body text-white/90 placeholder:text-white/35 focus:border-sky-400/60 focus:outline-none";
const primary = "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-sky-600 px-4 text-caption font-semibold text-white hover:bg-sky-500 disabled:opacity-50";
const danger = "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-red-600 px-4 text-caption font-semibold text-white hover:bg-red-500 disabled:opacity-50";
const quiet = "inline-flex min-h-11 items-center justify-center rounded-lg border border-white/15 px-3 text-caption text-white/80 hover:bg-white/10 disabled:opacity-50";

function codeOf(err: unknown): string | null {
  // Our routes answer `{ error: "<code>" }`, which requestApi keeps as the detail.
  if (!(err instanceof ApiError)) return null;
  return err.code ?? (typeof err.detail === "string" ? err.detail : null);
}

function Card({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-body font-semibold text-[var(--text-primary)]">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function ConnectForm({ url: initialUrl, onDone, onCancel }: { url: string; onDone: () => void; onCancel?: () => void }) {
  const [url, setUrl] = useState(initialUrl);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useSaveSection({ dirty: url !== initialUrl || !!token, discard: () => { setUrl(initialUrl); setToken(""); onCancel?.(); } });
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await requestApi(`${NAME_SERVICE_API}/connection`, failureShownByCaller({ method: "PUT", body: JSON.stringify({ url, token }) }));
      setToken("");
      notify.success("Name service connected.");
      onDone();
    } catch (err) {
      setError(problemText(codeOf(err)));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <label className="flex flex-col gap-1 text-caption text-white/60">
        Service address
        <input className={field} value={url} onChange={(e) => setUrl(e.target.value)} inputMode="url" autoComplete="off" spellCheck={false} />
      </label>
      <label className="flex flex-col gap-1 text-caption text-white/60">
        Admin token
        <SecretField className={field} value={token} onChange={(e) => setToken(e.target.value)}
          placeholder="The service's ADMIN_TOKEN" />
      </label>
      <p className="text-caption text-white/45">Stored encrypted on this server and never shown again.</p>
      {error ? <p role="alert" className="rounded-lg bg-red-500/10 p-2 text-caption text-red-300">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primary} disabled={busy || !url.trim() || token.trim().length < 32}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Connect
        </button>
        {onCancel ? <button type="button" className={quiet} disabled={busy} onClick={onCancel}>Cancel</button> : null}
      </div>
    </form>
  );
}

const STATUS_TONE = {
  active: "border-emerald-400/30 bg-emerald-500/10 text-emerald-200",
  suspended: "border-amber-400/30 bg-amber-500/10 text-amber-200",
  deleted: "border-white/15 bg-white/5 text-white/50",
} as const;

/** One line on a phone: breaks only before the domain; tap copies the full name. */
function FullName({ name, suffix, className }: { name: string; suffix: string; className?: string }) {
  const { label, domain } = nameParts(name, suffix);
  const copy = async () => {
    if (await copyToClipboard(name)) notify.success(`Copied ${name}.`);
  };
  return (
    <button type="button" title={`${name} (tap to copy)`} aria-label={`Copy ${name}`} onClick={() => void copy()}
      className={clsx("max-w-full text-left font-mono hover:underline", className)}>
      <span className="whitespace-nowrap">{label}</span>
      {domain ? <><wbr /><span className="whitespace-nowrap">{domain}</span></> : null}
    </button>
  );
}

type Pending = { id: string; kind: "suspend" | "delete" | "release" } | null;

function NameRow({ row, suffix, pending, setPending, onChanged }: {
  row: IssuedName; suffix: string; pending: Pending; setPending: (p: Pending) => void; onChanged: () => void;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const asking = pending?.id === row.id ? pending.kind : null;
  const facts = nameFacts(row);
  const cancel = () => { setPending(null); setReason(""); setError(null); };
  useSaveSection({ dirty: asking !== null && asking !== "release" && !!reason.trim(), discard: cancel });

  const run = async (path: string, init: RequestInit, done: string) => {
    setBusy(true);
    setError(null);
    try {
      await requestApi(path, failureShownByCaller(init));
      notify.success(done);
      setPending(null);
      setReason("");
      onChanged();
    } catch (err) {
      setError(problemText(codeOf(err)));
    } finally {
      setBusy(false);
    }
  };
  const base = `${NAME_SERVICE_API}/names/${row.id}`;
  const confirm = () => asking === "release"
    ? run(`${base}/release`, { method: "POST" }, `Released ${row.name}.`)
    : asking === "suspend"
    ? run(`${base}/suspend`, { method: "POST", body: JSON.stringify({ reason }) }, `Suspended ${row.name}.`)
    : run(base, { method: "DELETE", body: JSON.stringify({ reason }) }, `Deleted ${row.name}.`);

  return (
    <li className="rounded-lg border border-white/10 bg-black/20 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <FullName name={row.name} suffix={suffix} className="text-body text-white/90" />
          {row.aliases.length ? (
            <p className="mt-0.5 text-caption text-white/45">
              Also{" "}
              {row.aliases.map((alias, index) => (
                <span key={alias}>{index ? ", " : null}<FullName name={alias} suffix={suffix} /></span>
              ))}
            </p>
          ) : null}
        </div>
        <span className={clsx("shrink-0 rounded-full border px-2 py-0.5 text-caption", STATUS_TONE[row.status])}>
          {STATUS_LABEL[row.status]}
        </span>
      </div>
      {facts.length ? (
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-caption @sm:grid-cols-[auto_1fr_auto_1fr]">
          {facts.map(([term, value]) => (
            <Fragment key={term}><dt className="text-white/45">{term}</dt><dd className="break-all text-white/80">{value}</dd></Fragment>
          ))}
        </dl>
      ) : (
        <p className="mt-2 text-caption text-white/45">Never seen</p>
      )}
      {row.reason ? (
        <p className="mt-2 text-caption text-white/60">
          {row.status === "deleted" ? "Deleted" : "Suspended"} {when(row.changed)}: {row.reason}
        </p>
      ) : null}
      {asking === "release" ? (
        <div className="mt-2 flex flex-col gap-2">
          <p className="text-caption text-white/60">
            Release it? It stops working now, and anyone can claim the name again.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} className={danger} onClick={() => void confirm()}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Release
            </button>
            <button type="button" className={quiet} disabled={busy} onClick={cancel}>Cancel</button>
          </div>
        </div>
      ) : asking ? (
        <form className="mt-2 flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); void confirm(); }}>
          <label className="flex flex-col gap-1 text-caption text-white/60">
            {asking === "suspend"
              ? "Why suspend it? It stops resolving and can't renew its certificate until you restore it."
              : row.status === "suspended"
                ? "Why delete it? Nobody can claim the name again unless you release it."
                : "Why delete it? The name stops working. Only the same computer can claim it again; suspend it first to stop that too."}
            <input className={field} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} autoFocus
              placeholder="Reason" />
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={busy || !reason.trim()}
              className={asking === "delete" ? danger : primary}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{asking === "suspend" ? "Suspend" : "Delete"}
            </button>
            <button type="button" className={quiet} disabled={busy} onClick={cancel}>Cancel</button>
          </div>
        </form>
      ) : row.status !== "deleted" ? (
        <div className="mt-2 flex flex-wrap gap-2">
          {row.status === "active" ? (
            <button type="button" className={quiet} onClick={() => setPending({ id: row.id, kind: "suspend" })}>Suspend</button>
          ) : (
            <button type="button" className={quiet} disabled={busy}
              onClick={() => void run(`${base}/restore`, { method: "POST" }, `Restored ${row.name}.`)}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Restore
            </button>
          )}
          <button type="button" className={quiet} onClick={() => setPending({ id: row.id, kind: "release" })}>Release</button>
          <button type="button" className={clsx(quiet, "text-red-300")} onClick={() => setPending({ id: row.id, kind: "delete" })}>
            Delete
          </button>
        </div>
      ) : null}
      {error ? <p role="alert" className="mt-2 rounded-lg bg-red-500/10 p-2 text-caption text-red-300">{error}</p> : null}
    </li>
  );
}

/** A deleted name, kept for the record: one line with its reason. */
function DeletedRow({ row, suffix, onChanged }: { row: IssuedName; suffix: string; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const release = async () => {
    setBusy(true);
    try {
      await requestApi(`${NAME_SERVICE_API}/names/${row.id}/release`, { method: "POST" });
      notify.success(`Released ${row.name}.`);
      onChanged();
    } catch (err) {
      if (!serverErrorAlreadyShown(err)) notify.error(problemText(codeOf(err)));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="flex min-w-0 items-baseline gap-2 rounded-lg border border-white/5 px-3 py-1.5 text-caption text-white/50">
      <FullName name={row.name} suffix={suffix} className="shrink-0 text-white/60" />
      <span className="min-w-0 truncate" title={row.reason ?? undefined}>
        {row.released ? "Released" : "Deleted"} {when(row.changed)}{row.reason ? `: ${row.reason}` : ""}
      </span>
      {row.released ? null : (
        <button type="button" className="ml-auto shrink-0 px-2 text-white/60 underline-offset-2 hover:underline pointer-coarse:min-h-11" disabled={busy}
          onClick={() => void release()}>{busy ? "Releasing…" : "Release"}</button>
      )}
    </li>
  );
}

function PolicyForm({ policy, onSaved }: { policy: NamePolicy; onSaved: (saved: NamePolicy) => void }) {
  // Only what was typed here. A field nobody touched follows the saved rules,
  // so a change made in another window neither wipes this text nor is undone.
  const [draft, setDraft] = useState<{ blocked?: string; reserved?: string; disclaimer?: string }>({});
  const blocked = draft.blocked ?? policy.blocked.join("\n");
  const reserved = draft.reserved ?? policy.reserved.join("\n");
  const disclaimer = draft.disclaimer ?? policy.disclaimer;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const next = { blocked: parseWords(blocked), reserved: parseWords(reserved), disclaimer: disclaimer.trim() };
  const bad = invalidWords([...next.blocked, ...next.reserved]);
  const dirty = JSON.stringify(next) !== JSON.stringify({ ...policy, disclaimer: policy.disclaimer.trim() });
  useSaveSection({ dirty, discard: () => setDraft({}) });

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await requestApi(`${NAME_SERVICE_API}/policy`, failureShownByCaller({ method: "PUT", body: JSON.stringify({ policy: next }) }));
      notify.success("Name rules saved.");
      onSaved(next);
      // Keep anything typed while the save was on its way.
      setDraft((now) => (now === draft ? {} : now));
    } catch (err) {
      setError(problemText(codeOf(err)));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <label className="flex flex-col gap-1 text-caption text-white/60">
        Blocked words
        <textarea className={clsx(field, "min-h-24 font-mono")} value={blocked} onChange={(e) => setDraft((d) => ({ ...d, blocked: e.target.value }))}
          spellCheck={false} placeholder={"bank\nlogin"} />
        <span className="text-white/45">One per line. A name containing one is refused, even with hyphens, digits or doubled letters in between.</span>
      </label>
      <label className="flex flex-col gap-1 text-caption text-white/60">
        Reserved names
        <textarea className={clsx(field, "min-h-20 font-mono")} value={reserved} onChange={(e) => setDraft((d) => ({ ...d, reserved: e.target.value }))}
          spellCheck={false} placeholder="family" />
        <span className="text-white/45">Exact names kept for you. Service names like www, app, api, mail and admin are always reserved.</span>
      </label>
      <label className="flex flex-col gap-1 text-caption text-white/60">
        Public-name disclaimer
        <textarea className={clsx(field, "min-h-24")} value={disclaimer} onChange={(e) => setDraft((d) => ({ ...d, disclaimer: e.target.value }))} maxLength={2000}
          placeholder="Shown when someone picks a name: it is public, visible in certificate logs, and may be suspended if it misleads." />
      </label>
      {bad.length ? (
        <p role="alert" className="rounded-lg bg-red-500/10 p-2 text-caption text-red-300">
          Use letters, digits and hyphens only: {bad.slice(0, 5).join(", ")}
        </p>
      ) : null}
      {error ? <p role="alert" className="rounded-lg bg-red-500/10 p-2 text-caption text-red-300">{error}</p> : null}
      <div>
        <button type="submit" className={primary} disabled={busy || !dirty || bad.length > 0}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Save rules
        </button>
      </div>
    </form>
  );
}

function NameList({ names, suffix, showDeleted, setShowDeleted, pending, setPending, onChanged, search }: {
  search: string; names: IssuedName[]; suffix: string; showDeleted: boolean; setShowDeleted: (show: boolean) => void;
  pending: Pending; setPending: (p: Pending) => void; onChanged: () => void;
}) {
  const live = names.filter((row) => row.status !== "deleted");
  const deleted = names.filter((row) => row.status === "deleted");
  return (
    <div className="flex flex-col gap-2">
      {live.length ? (
        <ul className="flex flex-col gap-2">
          {live.map((row) => (
            <NameRow key={row.id} row={row} suffix={suffix} pending={pending} setPending={setPending} onChanged={onChanged} />
          ))}
        </ul>
      ) : (
        <p className="text-caption text-white/55">{search.trim() ? `No name in use matches “${search.trim()}”.` : "No names in use."}</p>
      )}
      {deleted.length ? (
        <>
          <button type="button" aria-expanded={showDeleted} onClick={() => setShowDeleted(!showDeleted)}
            className="min-h-11 self-start text-caption text-sky-300 hover:underline">
            {showDeleted ? "Hide deleted" : `Show deleted (${deleted.length})`}
          </button>
          {showDeleted ? (
            <ul className="flex flex-col gap-1">
              {deleted.map((row) => <DeletedRow key={row.id} row={row} suffix={suffix} onChanged={onChanged} />)}
            </ul>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export default function NameServicePage() {
  const client = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: () => requestApi<NameServiceView>(NAME_SERVICE_API, failureShownByCaller()), retry: false });
  useLiveRefresh(() => { void query.refetch(); }, {});
  const refresh = () => { void client.invalidateQueries({ queryKey: KEY }); };
  const [changing, setChanging] = useState(false);
  const [search, setSearch] = useState("");
  const [pending, setPending] = useState<Pending>(null);
  const [showDeleted, setShowDeleted] = useState(false);
  const view = query.data;
  const working = view?.connected && !view.problem && view.list && view.policy ? view : null;

  return (
    <div className="flex flex-col gap-3">
      <SectionHeader
        title="Name service"
        description="Install names issued under your domain. Suspend or delete a name that misleads, and set what new names may be."
      />
      {query.isPending ? <p className="text-caption text-white/50">Loading…</p> : null}
      {query.error instanceof ApiError && query.error.status === 403 ? (
        <p role="alert" className="rounded-lg bg-red-500/10 p-2 text-caption text-red-300">
          Only the owner of this BawtHub can manage the name service.
        </p>
      ) : <LoadError what="Names" load={query}>{problemText(codeOf(query.error))}</LoadError>}

      {view && (!view.connected || view.problem || changing) ? (
        <Card title={view.connected ? "Connection" : "Connect your name service"}>
          {view.connected && view.problem && !changing ? (
            <p role="alert" className="mb-2 rounded-lg bg-amber-500/10 p-2 text-caption text-amber-200">{problemText(view.problem)}</p>
          ) : null}
          {!view.connected ? (
            <p className="mb-2 text-caption text-white/60">
              For whoever runs the name service that gives installs their address. Paste its admin token to manage the names it has issued.
            </p>
          ) : null}
          <ConnectForm url={view.url} onDone={() => {
              setChanging(false);
              refresh();
              // A first connection adds this page to the menus and search.
              void client.invalidateQueries({ queryKey: INSTALL_CAPABILITIES_QUERY_KEY });
              void client.invalidateQueries({ queryKey: NAVIGATION_QUERY_KEY });
            }}
            onCancel={working ? () => setChanging(false) : undefined} />
        </Card>
      ) : null}

      {working && working.list && working.policy ? (
        <>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-white/55">
            <span className="break-all">{working.url}</span>
            <span>{working.list.count} of {working.list.capacity} names in use</span>
            <span>New names {working.list.enrollment === "open" ? "open" : "closed"}</span>
            {!changing ? (
              <button type="button" className="min-h-11 text-sky-300 hover:underline" onClick={() => setChanging(true)}>Change connection</button>
            ) : null}
          </p>
          <Card
            title={`Names under ${working.list.suffix}`}
            aside={(
              <label className="relative block w-full @sm:w-56">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-white/40" />
                <input className={clsx(field, "pl-8")} value={search} onChange={(e) => setSearch(e.target.value)}
                  placeholder="Find a name" aria-label="Find a name" />
              </label>
            )}
          >
            {working.list.names.length === 0 ? (
              <p className="text-caption text-white/55">No names issued yet.</p>
            ) : (
              <NameList names={sortNames(filterNames(working.list.names, search))} suffix={working.list.suffix}
                search={search} showDeleted={showDeleted} setShowDeleted={setShowDeleted} pending={pending} setPending={setPending} onChanged={refresh} />
            )}
          </Card>
          <Card title="Rules for new names">
            <PolicyForm policy={working.policy} onSaved={(policy) => {
              client.setQueryData<NameServiceView>(KEY, (old) => (old?.connected ? { ...old, policy } : old));
              refresh();
            }} />
          </Card>
        </>
      ) : null}
    </div>
  );
}
