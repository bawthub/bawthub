import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Download, Loader2, RefreshCw } from "lucide-react";
import { BotSelect } from "@/app/chat/BotSelect";
import { useBots } from "@/lib/useBots";
import { isWorkEligibleBot } from "@/lib/botTags";
import { agentsApi } from "@/app/tasks/api";
import { useLiveRefresh } from "@/app/notifications/liveRefresh";
import { CALLBACK_BASE, integrationsApi, type IntegrationDescriptor } from "./api";
import WorkspaceKeepCard, { type WorkspaceProduct } from "./WorkspaceKeepCard";
import { googleTasksApi, googleTasksMessage, type GoogleTasksList, type GoogleTasksMode, type GoogleTasksSourcePatch } from "./googleTasksApi";

const STATUS_KEY = ["integration", "google-tasks", "status"];
const button = "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-cyan-300/25 bg-cyan-300/10 px-4 text-body font-medium text-cyan-100 hover:bg-cyan-300/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:cursor-not-allowed disabled:opacity-40";
const quiet = "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-white/10 px-4 text-body text-white/75 hover:bg-white/[0.06] disabled:cursor-not-allowed disabled:opacity-40";
const input = "min-h-11 w-full min-w-0 rounded-lg border border-white/15 bg-white/5 px-3 text-reading text-white/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300";
const TASKS_PRODUCT: WorkspaceProduct = { name: "Tasks", api: "Google Tasks API", guideUrl: "https://developers.google.com/workspace/tasks/overview" };
const message = (e: unknown) => e instanceof Error ? e.message : "Google Tasks request failed. Try again.";

export function lastRunLabel(at: string | null, result: string | null, now = Date.now()): string {
  if (!at) return "Not synced yet";
  const minutes = Math.max(0, Math.round((now - new Date(at).getTime()) / 60_000));
  const when = minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : minutes < 1440 ? `${Math.round(minutes / 60)} h ago` : new Date(at).toLocaleDateString();
  return result === "ok" ? `Synced ${when}` : `Failed ${when}: ${googleTasksMessage(result)}`;
}

/** TASK-905: connection, per-list import/delivery settings, Import existing and Sync now. */
export default function GoogleTasksPanel({ item, returnTo, onChanged }: { item: IntegrationDescriptor; returnTo: string; onChanged: () => Promise<void> }) {
  const queryClient = useQueryClient();
  const connected = item.connection.connected;
  const status = useQuery({ queryKey: STATUS_KEY, queryFn: googleTasksApi.status, enabled: connected, retry: false, staleTime: 0 });
  // Connect, disconnect and sync runs publish `google_tasks`; app:resync repairs gaps. No timer.
  useLiveRefresh(() => { void queryClient.invalidateQueries({ queryKey: STATUS_KEY }); void onChanged(); }, { stateTopics: ["google_tasks"] });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const offersWorkspace = !!item.auth_methods?.includes("service_account_delegation");
  const delegated = connected && item.connection.auth_method === "service_account_delegation";
  const [method, setMethod] = useState<"oauth" | "workspace">(item.workspace?.configured ? "workspace" : "oauth");

  const run = async (key: string, action: () => Promise<string | void>) => {
    setBusy(key); setError(null); setNotice(null);
    try {
      const done = await action();
      if (done) setNotice(done);
      await queryClient.invalidateQueries({ queryKey: STATUS_KEY });
    } catch (e) { setError(message(e)); }
    finally { setBusy(null); }
  };
  const connect = () => run("connect", async () => {
    const { authorization_url } = await integrationsApi.connect(item.id, returnTo);
    const url = new URL(authorization_url);
    if (url.origin !== "https://accounts.google.com") throw new Error("Unexpected authorization destination.");
    window.location.assign(url.href);
  });
  const disconnect = () => {
    if (!window.confirm("Disconnect Google Tasks? Syncing stops and the saved sign-in is removed. Imported BawtHub tasks stay.")) return;
    void run("disconnect", async () => { await integrationsApi.disconnect(item.id); await onChanged(); return "Google Tasks disconnected."; });
  };
  const sync = () => run("sync", async () => {
    const s = await googleTasksApi.sync();
    const errors = s.errors.length ? ` ${s.errors.length} list${s.errors.length === 1 ? "" : "s"} failed.` : "";
    return `Synced ${s.sources} list${s.sources === 1 ? "" : "s"}: ${s.created} new, ${s.updated} updated.${errors}`;
  });

  const methodSwitch = offersWorkspace && !connected
    ? <div role="radiogroup" aria-label="How to connect" className="flex flex-wrap gap-2">
      {([["oauth", "Sign in with Google"], ["workspace", "Workspace service account"]] as const).map(([value, label]) =>
        <button key={value} type="button" role="radio" aria-checked={method === value} onClick={() => setMethod(value)}
          className={method === value ? button : quiet}>{label}</button>)}
    </div> : null;
  if (!connected && offersWorkspace && method === "workspace") return <div className="min-w-0 space-y-4">
    {methodSwitch}<WorkspaceKeepCard item={item} onChanged={onChanged} product={TASKS_PRODUCT} />
  </div>;
  if (!delegated && !item.client.has_client_secret) return <div className="min-w-0 space-y-4">
    {methodSwitch}<OAuthClientForm item={item} onChanged={onChanged} />
  </div>;

  return <div className="@container min-w-0 space-y-4">
    {methodSwitch}
    <div className="flex min-w-0 flex-col gap-3 @[36rem]:flex-row @[36rem]:items-center @[36rem]:justify-between">
      <div className="min-w-0">
        <p className="break-words text-body text-white/80">{connected ? `Connected as ${item.connection.account}` : "Not connected"}</p>
        <p className="mt-1 text-caption text-white/45">Read-only. New tasks in enabled lists become BawtHub tasks; delivery hands them to a bot.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {connected && <button type="button" className={button} disabled={!!busy} onClick={() => void sync()}>
          {busy === "sync" ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}Sync now</button>}
        {!delegated && <button type="button" className={connected ? quiet : button} disabled={!!busy} onClick={() => void connect()}>{connected ? "Reconnect" : "Connect Google Tasks"}</button>}
        {(connected || item.has_unverified_credentials) && <button type="button" className={quiet} disabled={!!busy} onClick={disconnect}>Disconnect</button>}
      </div>
    </div>
    {item.connection.status === "unverified" || item.has_unverified_credentials
      ? <p role="status" className="text-body text-amber-200">The last sign-in didn't finish verification. Reconnect to try again.</p> : null}
    {notice && <p role="status" className="text-body text-emerald-200">{notice}</p>}
    {error && <p role="alert" className="text-body text-red-200">{error}</p>}
    {connected && (status.isLoading
      ? <p className="flex items-center gap-2 text-body text-white/45"><Loader2 className="h-4 w-4 animate-spin" />Loading task lists…</p>
      : status.error ? <p role="alert" className="text-body text-red-200">{message(status.error)}</p>
      : <TaskLists lists={status.data?.lists ?? []} listsError={status.data?.listsError ?? null} busy={!!busy} />)}
    {delegated && <details className="rounded-xl border border-white/[0.08] bg-white/[0.025]">
      <summary className="flex min-h-11 cursor-pointer items-center px-3 text-caption font-medium text-white/70">Workspace connection</summary>
      <div className="border-t border-white/[0.08] p-3"><WorkspaceKeepCard item={item} onChanged={onChanged} product={{ ...TASKS_PRODUCT, showDisconnect: false }} /></div>
    </details>}
  </div>;
}

function TaskLists({ lists, listsError, busy }: { lists: GoogleTasksList[]; listsError: string | null; busy: boolean }) {
  return <section aria-label="Google task lists" className="space-y-2">
    <h3 className="text-caption font-medium uppercase tracking-[0.14em] text-white/35">Task lists</h3>
    {listsError && <p role="alert" className="text-body text-amber-200">Couldn't load lists from Google: {googleTasksMessage(listsError)}</p>}
    {!lists.length && !listsError && <p className="text-body text-white/45">No task lists in this Google account.</p>}
    {lists.map((list) => <ListRow key={list.tasklistId} list={list} disabled={busy} />)}
  </section>;
}

export function ListRow({ list, disabled }: { list: GoogleTasksList; disabled: boolean }) {
  const queryClient = useQueryClient();
  const { bots } = useBots();
  const eligible = bots.filter((b) => isWorkEligibleBot(b));
  const projects = useQuery({ queryKey: ["agent-projects"], queryFn: () => agentsApi.listProjects(), staleTime: 30_000 });
  const source = list.source;
  const enabled = !!source?.enabled;
  const mode: GoogleTasksMode = source?.mode ?? "IMPORT_ONLY";
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const save = async (patch: GoogleTasksSourcePatch) => {
    setSaving(true); setError(null); setNote(null);
    try {
      await googleTasksApi.configure(list.tasklistId, { title: list.title, ...patch });
      await queryClient.invalidateQueries({ queryKey: STATUS_KEY });
    } catch (e) { setError(message(e)); }
    finally { setSaving(false); }
  };
  const loadPreview = async () => {
    if (!source) return;
    setSaving(true); setError(null);
    try { setPreview((await googleTasksApi.importPreview(source.id)).count); }
    catch (e) { setError(message(e)); }
    finally { setSaving(false); }
  };
  const importNow = async () => {
    if (!source) return;
    setSaving(true); setError(null);
    try {
      const { created } = await googleTasksApi.importExisting(source.id);
      setPreview(null); setNote(`Imported ${created} existing task${created === 1 ? "" : "s"}.`);
      await queryClient.invalidateQueries({ queryKey: STATUS_KEY });
    } catch (e) { setError(message(e)); }
    finally { setSaving(false); }
  };
  const off = disabled || saving;

  return <article className={clsx("min-w-0 rounded-xl border p-3", enabled ? "border-cyan-200/15 bg-white/[0.03]" : "border-white/[0.06]")}>
    <div className="flex min-w-0 items-center gap-3">
      <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3">
        <input type="checkbox" className="h-5 w-5 shrink-0 accent-cyan-300" checked={enabled} disabled={off}
          onChange={(e) => void save({ enabled: e.target.checked })} aria-label={`Sync ${list.title}`} />
        <span className="min-w-0">
          <span className="block truncate text-body font-medium text-white/90">{list.title}</span>
          <span className="block truncate text-caption text-white/45">
            {list.missing ? "No longer in Google Tasks" : source ? `${lastRunLabel(source.lastRunAt, source.lastRunResult)} · ${source.imported} imported` : "Not synced"}
          </span>
        </span>
      </label>
      {saving && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-white/40" aria-label="Saving" />}
    </div>
    {enabled && source && <div className="mt-3 grid min-w-0 gap-3 border-t border-white/[0.06] pt-3 @[36rem]:grid-cols-3">
      <label className="grid min-w-0 gap-1 text-caption text-white/55">Mode
        <select className={input} value={mode} disabled={off} onChange={(e) => void save({ mode: e.target.value as GoogleTasksMode })}>
          <option value="IMPORT_ONLY">Import only</option>
          <option value="DELIVER">Import and deliver</option>
        </select>
      </label>
      <div className="grid min-w-0 gap-1 text-caption text-white/55"><span>Delivery bot</span>
        <BotSelect bots={eligible} value={source.deliveryBotId} onChange={(slug) => void save({ deliveryBotId: slug })} disabled={off || mode !== "DELIVER"}
          size="md" placeholder={mode === "DELIVER" ? "Choose a bot" : "Import only"} ariaLabel={`Delivery bot for ${list.title}`} className="min-h-11 w-full justify-between" />
      </div>
      <label className="grid min-w-0 gap-1 text-caption text-white/55">Project
        <select className={input} value={source.projectId ?? ""} disabled={off} onChange={(e) => void save({ projectId: e.target.value || null })}>
          <option value="">No project</option>
          {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      {mode === "DELIVER" && !source.deliveryBotId && <p className="text-caption text-amber-200 @[36rem]:col-span-3">Choose a bot; until then new tasks are imported without delivery.</p>}
      {source.baselined && source.importable > 0 && <div className="flex min-w-0 flex-wrap items-center gap-2 @[36rem]:col-span-3">
        {preview === null
          ? <button type="button" className={quiet} disabled={off} onClick={() => void loadPreview()}><Download className="h-4 w-4" />Import existing…</button>
          : <>
            <span className="text-body text-white/75">Import {preview} open task{preview === 1 ? "" : "s"} already in this list? They won't be delivered.</span>
            <button type="button" className={button} disabled={off || preview === 0} onClick={() => void importNow()}>Import {preview}</button>
            <button type="button" className={quiet} disabled={off} onClick={() => setPreview(null)}>Cancel</button>
          </>}
      </div>}
      {!source.baselined && <p className="text-caption text-white/45 @[36rem]:col-span-3">The first sync records what's already in this list; only tasks added after it are imported.</p>}
    </div>}
    {note && <p role="status" className="mt-2 text-body text-emerald-200">{note}</p>}
    {error && <p role="alert" className="mt-2 text-body text-red-200">{error}</p>}
  </article>;
}

function OAuthClientForm({ item, onChanged }: { item: IntegrationDescriptor; onChanged: () => Promise<void> }) {
  const [clientId, setClientId] = useState(item.client.client_id);
  const [secret, setSecret] = useState("");
  const [redirect, setRedirect] = useState(item.client.redirect_uri || `${window.location.origin}${CALLBACK_BASE}/${item.id}/callback`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true); setError(null);
    try { await integrationsApi.configure(item.id, { client_id: clientId.trim(), ...(secret ? { client_secret: secret } : {}), redirect_uri: redirect.trim() }); await onChanged(); }
    catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  };
  return <form onSubmit={(e) => void save(e)} className="min-w-0 space-y-3">
    <p className="text-body leading-6 text-white/75">Enter a Google Web application OAuth client with the Google Tasks API enabled, and register the callback URL below.</p>
    <label className="block space-y-1 text-body text-white/75"><span>OAuth client ID</span><input className={input} value={clientId} onChange={(e) => setClientId(e.target.value)} required autoComplete="off" /></label>
    <label className="block space-y-1 text-body text-white/75"><span>Client secret</span><input type="password" className={input} value={secret} onChange={(e) => setSecret(e.target.value)} required={!item.client.has_client_secret} autoComplete="new-password" /></label>
    <label className="block space-y-1 text-body text-white/75"><span>Authorized redirect URI</span><input type="url" className={input} value={redirect} onChange={(e) => setRedirect(e.target.value)} required /></label>
    <button type="submit" className={button} disabled={busy}>{busy ? "Saving…" : "Save OAuth client"}</button>
    {error && <p role="alert" className="text-body text-red-200">{error}</p>}
  </form>;
}
