"use client";

import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Search } from "lucide-react";
import clsx from "clsx";
import SectionHeader from "../_components/SectionHeader";
import { useLiveRefresh } from "@/app/notifications/liveRefresh";
import { notify } from "@/app/notifications/notify";
import { ApiError, requestApi } from "../../approvals/_lib/types";
import {
  NAME_SERVICE_API, STATUS_LABEL, filterNames, invalidWords, parseWords, problemText, sortNames, when,
  type IssuedName, type NamePolicy, type NameServiceView,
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
const quiet = "inline-flex min-h-11 items-center justify-center rounded-lg border border-white/15 px-3 text-caption text-white/80 hover:bg-white/10 disabled:opacity-50";

function codeOf(err: unknown): string | null {
  // Our routes answer `{ error: "<code>" }`, which requestApi keeps as the detail.
  if (err instanceof ApiError && typeof err.detail === "string") return err.detail;
  return null;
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
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await requestApi(`${NAME_SERVICE_API}/connection`, { method: "PUT", body: JSON.stringify({ url, token }) });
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
        <input className={field} type="password" value={token} onChange={(e) => setToken(e.target.value)}
          autoComplete="off" spellCheck={false} placeholder="The service's ADMIN_TOKEN" />
      </label>
      <p className="text-caption text-white/45">Stored encrypted on this server and never shown again.</p>
      {error ? <p role="alert" className="rounded-lg bg-red-500/10 p-2 text-caption text-red-300">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primary} disabled={busy || !url.trim() || token.trim().length < 32}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Connect
        </button>
        {onCancel ? <button type="button" className={quiet} onClick={onCancel}>Cancel</button> : null}
      </div>
    </form>
  );
}

const STATUS_TONE = {
  active: "border-emerald-400/30 bg-emerald-500/10 text-emerald-200",
  suspended: "border-amber-400/30 bg-amber-500/10 text-amber-200",
  deleted: "border-white/15 bg-white/5 text-white/50",
} as const;

type Pending = { id: string; kind: "suspend" | "delete" } | null;

function NameRow({ row, pending, setPending, onChanged }: {
  row: IssuedName; pending: Pending; setPending: (p: Pending) => void; onChanged: () => void;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const asking = pending?.id === row.id ? pending.kind : null;

  const run = async (path: string, init: RequestInit, done: string) => {
    setBusy(true);
    setError(null);
    try {
      await requestApi(path, init);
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
  const confirm = () => asking === "suspend"
    ? run(`${base}/suspend`, { method: "POST", body: JSON.stringify({ reason }) }, `Suspended ${row.name}.`)
    : run(base, { method: "DELETE", body: JSON.stringify({ reason }) }, `Deleted ${row.name}.`);

  return (
    <li className="rounded-lg border border-white/10 bg-black/20 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="break-all font-mono text-body text-white/90">{row.name}</p>
          {row.aliases.length ? (
            <p className="mt-0.5 break-all text-caption text-white/45">Also {row.aliases.join(", ")}</p>
          ) : null}
        </div>
        <span className={clsx("shrink-0 rounded-full border px-2 py-0.5 text-caption", STATUS_TONE[row.status])}>
          {STATUS_LABEL[row.status]}
        </span>
      </div>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-caption @sm:grid-cols-[auto_1fr_auto_1fr]">
        <dt className="text-white/45">Created</dt><dd className="text-white/80">{when(row.created)}</dd>
        <dt className="text-white/45">Last seen</dt><dd className="text-white/80">{when(row.seen)}</dd>
        <dt className="text-white/45">Country</dt><dd className="text-white/80">{row.country ?? "—"}</dd>
        <dt className="text-white/45">Address</dt><dd className="break-all text-white/80">{row.ip ?? "—"}</dd>
      </dl>
      {row.reason ? (
        <p className="mt-2 text-caption text-white/60">
          {row.status === "deleted" ? "Deleted" : "Suspended"} {when(row.changed)}: {row.reason}
        </p>
      ) : null}
      {asking ? (
        <form className="mt-2 flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); void confirm(); }}>
          <label className="flex flex-col gap-1 text-caption text-white/60">
            {asking === "suspend"
              ? "Why suspend it? It stops resolving and can't renew its certificate until you restore it."
              : "Why delete it? This is permanent: the name stops working and is never issued again."}
            <input className={field} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} autoFocus
              placeholder="Reason" />
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={busy || !reason.trim()}
              className={clsx(primary, asking === "delete" && "bg-red-600 hover:bg-red-500")}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{asking === "suspend" ? "Suspend" : "Delete"}
            </button>
            <button type="button" className={quiet} onClick={() => { setPending(null); setError(null); }}>Cancel</button>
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
          <button type="button" className={clsx(quiet, "text-red-300")} onClick={() => setPending({ id: row.id, kind: "delete" })}>
            Delete
          </button>
        </div>
      ) : null}
      {error ? <p role="alert" className="mt-2 rounded-lg bg-red-500/10 p-2 text-caption text-red-300">{error}</p> : null}
    </li>
  );
}

function PolicyForm({ policy, onSaved }: { policy: NamePolicy; onSaved: () => void }) {
  const [blocked, setBlocked] = useState(policy.blocked.join("\n"));
  const [reserved, setReserved] = useState(policy.reserved.join("\n"));
  const [disclaimer, setDisclaimer] = useState(policy.disclaimer);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const next = { blocked: parseWords(blocked), reserved: parseWords(reserved), disclaimer: disclaimer.trim() };
  const bad = invalidWords([...next.blocked, ...next.reserved]);
  const dirty = JSON.stringify(next) !== JSON.stringify({ ...policy, disclaimer: policy.disclaimer.trim() });

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await requestApi(`${NAME_SERVICE_API}/policy`, { method: "PUT", body: JSON.stringify({ policy: next }) });
      notify.success("Name rules saved.");
      onSaved();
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
        <textarea className={clsx(field, "min-h-24 font-mono")} value={blocked} onChange={(e) => setBlocked(e.target.value)}
          spellCheck={false} placeholder={"bank\nlogin"} />
        <span className="text-white/45">One per line. A name containing one is refused, even with hyphens, digits or doubled letters in between.</span>
      </label>
      <label className="flex flex-col gap-1 text-caption text-white/60">
        Reserved names
        <textarea className={clsx(field, "min-h-20 font-mono")} value={reserved} onChange={(e) => setReserved(e.target.value)}
          spellCheck={false} placeholder="family" />
        <span className="text-white/45">Exact names kept for you. Service names like www, app, api, mail and admin are always reserved.</span>
      </label>
      <label className="flex flex-col gap-1 text-caption text-white/60">
        Public-name disclaimer
        <textarea className={clsx(field, "min-h-24")} value={disclaimer} onChange={(e) => setDisclaimer(e.target.value)} maxLength={2000}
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

export default function NameServicePage() {
  const client = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: () => requestApi<NameServiceView>(NAME_SERVICE_API), retry: false });
  useLiveRefresh(() => { void query.refetch(); }, {});
  const refresh = () => { void client.invalidateQueries({ queryKey: KEY }); };
  const [changing, setChanging] = useState(false);
  const [search, setSearch] = useState("");
  const [pending, setPending] = useState<Pending>(null);
  const view = query.data;
  const working = view?.connected && !view.problem && view.list && view.policy ? view : null;

  return (
    <div className="flex flex-col gap-3">
      <SectionHeader
        title="Name service"
        description="Install names issued under your domain. Suspend or delete a name that misleads, and set what new names may be."
      />
      {query.isPending ? <p className="text-caption text-white/50">Loading…</p> : null}
      {query.error ? (
        <p role="alert" className="rounded-lg bg-red-500/10 p-2 text-caption text-red-300">
          {query.error instanceof ApiError && query.error.status === 403
            ? "Only the owner of this BawtHub can manage the name service."
            : problemText(codeOf(query.error))}
        </p>
      ) : null}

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
          <ConnectForm url={view.url} onDone={() => { setChanging(false); refresh(); }}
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
              <ul className="flex flex-col gap-2">
                {sortNames(filterNames(working.list.names, search)).map((row) => (
                  <NameRow key={row.id} row={row} pending={pending} setPending={setPending} onChanged={refresh} />
                ))}
              </ul>
            )}
          </Card>
          <Card title="Rules for new names">
            <PolicyForm key={JSON.stringify(working.policy)} policy={working.policy} onSaved={refresh} />
          </Card>
        </>
      ) : null}
    </div>
  );
}
