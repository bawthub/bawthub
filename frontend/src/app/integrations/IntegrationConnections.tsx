import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Navigate, useLocation } from "react-router-dom";
import clsx from "clsx";
import { AudioLines, Check, ChevronDown, ChevronRight, Database, House, Loader2, Mail, MessageCircle, Plug, Server, StickyNote, TvMinimalPlay, X } from "lucide-react";
import Link from "@/lib/AppLink";
import { ViewTabs } from "@/lib/ui/ViewTabs";
import NextcloudTalkPanel from "./NextcloudTalkPanel";
import SectionHeader from "@/app/(app)/(dashboard)/tools/settings/_components/SectionHeader";
import WorkspaceKeepCard from "./WorkspaceKeepCard";
import IntegrationProviderAccounts from "./IntegrationProviderAccounts";
import CredentialIntegrationCard from "./CredentialIntegrationCard";
import OAuthIntegrationPanel from "./OAuthIntegrationPanel";
import KeepNotesPanel, { type KeepFilter, type Notify } from "./keep/KeepNotesPanel";
import { integrationError, integrationsApi, type IntegrationDescriptor } from "./api";
import {
  clearPendingConnect, INTEGRATION_VIEWS, integrationDetailPath, integrationDetailTarget, OAUTH_RETURN_PATH,
  pendingConnect, type IntegrationView,
} from "./integrationPages";

const NextcloudPreview = import.meta.env.DEV ? lazy(() => import("./NextcloudTalkPreview")) : null;

const META: Record<string, { name: string; blurb: string; icon: React.ReactNode }> = {
  "google-keep": { name: "Google Keep", blurb: "Notes and checklists · Workspace", icon: <StickyNote className="h-4 w-4 text-amber-200" /> },
  "nextcloud-talk": { name: "Nextcloud Talk", blurb: "Bots in your existing conversations", icon: <MessageCircle className="h-4 w-4 text-sky-200" /> },
  unraid: { name: "Unraid", blurb: "Container status", icon: <Server className="h-4 w-4 text-orange-200" /> },
  "object-store": { name: "Object storage", blurb: "S3-compatible uploads and media", icon: <Database className="h-4 w-4 text-violet-200" /> },
  "azure-speech": { name: "Azure Speech", blurb: "Text-to-speech voices", icon: <AudioLines className="h-4 w-4 text-cyan-200" /> },
  moshi: { name: "Moshi server", blurb: "Moshi voices from another machine", icon: <AudioLines className="h-4 w-4 text-violet-200" /> },
  email: { name: "Email", blurb: "Bots read, draft and send mail", icon: <Mail className="h-4 w-4 text-rose-200" /> },
  gmail: { name: "Gmail", blurb: "Bots read and send mail · Sign in with Google", icon: <Mail className="h-4 w-4 text-red-200" /> },
  youtube: { name: "YouTube", blurb: "Private uploads, metadata and analytics", icon: <TvMinimalPlay className="h-4 w-4 text-red-300" /> },
  "home-assistant": { name: "Home Assistant", blurb: "Weather, home and speakers", icon: <House className="h-4 w-4 text-emerald-200" /> },
};

export function integrationMeta(item: IntegrationDescriptor) {
  return META[item.id] ?? { name: item.label, blurb: item.description, icon: <Plug className="h-4 w-4 text-white/60" /> };
}

export function integrationStatus(item: IntegrationDescriptor): { label: string; dot: string } {
  if (item.id === "nextcloud-talk" && item.connection.connected) return { label: "Account authorized; messaging not verified", dot: "bg-sky-300" };
  if (item.managed_elsewhere) return { label: "Set up elsewhere", dot: "bg-amber-300" };
  // Saved, not checked: the page itself says whether Home Assistant answers.
  if (item.id === "home-assistant" && item.connection.connected) return { label: "Configured", dot: "bg-sky-300" };
  if (item.connection.connected) return { label: "Connected", dot: "bg-emerald-400" };
  if (item.configured || item.has_unverified_credentials) return { label: "Needs verification", dot: "bg-amber-300" };
  return { label: "Not set up", dot: "bg-white/20" };
}

/** Google Keep's Notes and Connection views exist once it is connected. */
export function hasKeepViews(item: IntegrationDescriptor): boolean {
  return item.auth_method === "service_account_delegation" && item.connection.connected;
}

type Notice = { tone: "success" | "error"; text: string };

/** The integrations list plus the connect-result notice an OAuth return carries.
 *  `focusId` names the integration a success notice is about when the URL doesn't. */
export function useIntegrations(focusId?: string) {
  const [items, setItems] = useState<IntegrationDescriptor[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<Notice | null>(() => {
    const url = new URL(window.location.href);
    const failure = url.searchParams.get("integration_error");
    if (failure) return { tone: "error", text: integrationError(failure) };
    const id = url.searchParams.get("integration") ?? focusId ?? "";
    return url.searchParams.get("integration_result") === "connected" ? { tone: "success", text: `${META[id]?.name ?? "Integration"} connected.` } : null;
  });
  const refresh = useCallback(async () => {
    try { setItems(await integrationsApi.list()); }
    catch (e) { setNotice({ tone: "error", text: e instanceof Error ? e.message : "Unable to load integrations." }); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => void refresh(), 0);
    const url = new URL(window.location.href);
    if (url.searchParams.has("integration_error") || url.searchParams.has("integration_result")) {
      clearPendingConnect();
      url.searchParams.delete("integration_error"); url.searchParams.delete("integration_result");
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    }
    return () => window.clearTimeout(timer);
  }, [refresh]);
  useEffect(() => {
    if (!notice || notice.tone === "error") return;
    const t = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(t);
  }, [notice]);
  const notify = useCallback<Notify>((tone, text) => setNotice({ tone, text }), []);
  return { items, loading, refresh, notice, setNotice, notify };
}

export function IntegrationNotice({ notice, onDismiss }: { notice: Notice | null; onDismiss: () => void }) {
  if (!notice) return null;
  return createPortal(<div role={notice.tone === "error" ? "alert" : "status"} className={clsx("fixed bottom-4 left-4 right-4 z-[1200] flex items-center gap-2 rounded-xl border px-3 py-2.5 text-caption shadow-2xl backdrop-blur-xl sm:left-auto sm:max-w-md", notice.tone === "success" ? "border-emerald-300/25 bg-emerald-950/95 text-emerald-100" : "border-red-300/25 bg-red-950/95 text-red-100")}>
    {notice.tone === "success" ? <Check className="h-3.5 w-3.5 shrink-0" /> : <X className="h-3.5 w-3.5 shrink-0" />}<span className="flex-1">{notice.text}</span>
    <button type="button" onClick={onDismiss} aria-label="Dismiss" className="grid h-7 w-7 place-items-center rounded-md hover:bg-white/10"><X className="h-3.5 w-3.5" /></button>
  </div>, document.body);
}

/** One integration's management panel; Keep shows the chosen view once connected. */
export function IntegrationBody({ item, view, returnTo, onChanged, notify, keepFilter }: {
  item: IntegrationDescriptor; view: IntegrationView; returnTo: string; onChanged: () => Promise<void>; notify: Notify;
  /** The page owns Keep's notes filter (header row); without it the panel shows its own. */
  keepFilter?: { value: KeepFilter; onChange: (filter: KeepFilter) => void };
}) {
  const keep = item.auth_method === "service_account_delegation";
  const current: IntegrationView = hasKeepViews(item) ? view : "connection";
  return item.id === "nextcloud-talk" ? <NextcloudTalkPanel onChanged={onChanged} />
    : item.auth_method === "credentials" ? <CredentialIntegrationCard item={item} onChanged={onChanged} />
    : !keep ? <OAuthIntegrationPanel item={item} returnTo={returnTo} onChanged={onChanged} />
    : current === "notes" ? <KeepNotesPanel integrationId={item.id} notify={notify}
      filter={keepFilter?.value} onFilterChange={keepFilter?.onChange} />
    : <WorkspaceKeepCard item={item} onChanged={onChanged} />;
}

/**
 * The Integrations list. In Settings (`linkRows`) each app opens its own page
 * at /settings/integrations/:id (TASK-2168); the setup wizard keeps the
 * inline accordion so connecting an app never leaves the wizard.
 */
export default function IntegrationConnections({ returnTo = OAUTH_RETURN_PATH, includeOperatorOnly = true, linkRows = true }: {
  returnTo?: string;
  /** False on tenant-facing surfaces (setup wizard): hide installation-operator accounts. */
  includeOperatorOnly?: boolean;
  /** Rows link to each integration's page; false keeps the inline accordion. */
  linkRows?: boolean;
}) {
  const location = useLocation();
  const target = linkRows ? integrationDetailTarget(location.search, location.hash, pendingConnect()) : null;
  if (target) return <Navigate to={target} replace />;
  return <IntegrationList returnTo={returnTo} includeOperatorOnly={includeOperatorOnly} linkRows={linkRows} />;
}

function IntegrationList({ returnTo, includeOperatorOnly, linkRows }: { returnTo: string; includeOperatorOnly: boolean; linkRows: boolean }) {
  const { items, loading, refresh, notice, setNotice, notify } = useIntegrations();
  const [open, setOpen] = useState<string | null>(() => new URL(window.location.href).searchParams.get("integration"));
  const openRow = (id: string | null) => {
    setOpen(id);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("integration", id); else url.searchParams.delete("integration");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  };
  const connectedCount = items.filter((i) => i.connection.connected).length;
  const preview = !!NextcloudPreview && new URL(window.location.href).searchParams.get("preview") === "nextcloud";

  return <div className="space-y-4">
    <SectionHeader title="Integrations" description="Connect external apps and manage their data from BawtHub." />
    <div className="mx-auto max-w-5xl space-y-4 pb-8">
      <section className="flex items-end justify-between gap-3 px-1">
        <div><h2 className="text-caption font-medium uppercase tracking-[0.14em] text-white/35">Apps</h2><p className="mt-1 text-caption text-white/45">{linkRows ? "Open an app to manage its data and connection." : "Expand an app to manage its data and connection."}</p></div>
        <span className="text-caption text-white/30">{connectedCount} connected</span>
      </section>
      {preview && NextcloudPreview && <Suspense fallback={<p role="status">Loading Nextcloud preview…</p>}><NextcloudPreview /></Suspense>}
      {loading ? <div className="flex min-h-32 items-center justify-center gap-2 rounded-2xl border border-white/[0.08] bg-white/[0.025] text-body text-white/40"><Loader2 className="h-4 w-4 animate-spin" />Loading integrations…</div>
        : <div className="space-y-1.5">
          {items.filter((item) => !preview || item.id !== "nextcloud-talk").map((item) => linkRows
            ? <IntegrationRowLink key={item.id} item={item} />
            : <IntegrationGroup key={item.id} item={item} open={open === item.id} onToggle={() => openRow(open === item.id ? null : item.id)}
              returnTo={returnTo} onChanged={refresh} notify={notify} />)}
        </div>}
      <IntegrationProviderAccounts includeOperatorOnly={includeOperatorOnly} />
    </div>
    <IntegrationNotice notice={notice} onDismiss={() => setNotice(null)} />
  </div>;
}

function rowClass(idle: boolean, open = false) {
  return clsx("overflow-hidden rounded-xl border transition", idle ? "bg-transparent" : "bg-white/[0.025]", open ? "border-white/[0.14]" : idle ? "border-white/[0.04]" : "border-white/[0.08]");
}

function RowSummary({ item }: { item: IntegrationDescriptor }) {
  const meta = integrationMeta(item);
  const s = integrationStatus(item);
  const idle = s.label === "Not set up";
  const connected = item.connection.connected;
  return <>
    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-black/20">{meta.icon}</span>
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <span className={clsx("shrink-0 text-body", idle ? "font-medium text-white/55" : "font-semibold text-white")}>{meta.name}</span>
      <span className="truncate text-caption text-white/35">{connected && item.connection.account ? `${item.connection.account} · ${meta.blurb}` : meta.blurb}</span>
      <span className={clsx("ml-auto h-1.5 w-1.5 shrink-0 rounded-full", s.dot)} title={s.label} aria-label={s.label} />
    </span>
  </>;
}

function IntegrationRowLink({ item }: { item: IntegrationDescriptor }) {
  const idle = integrationStatus(item).label === "Not set up";
  return <Link href={integrationDetailPath(item.id)} className={clsx(rowClass(idle), "flex min-h-12 w-full items-center gap-2.5 px-3 text-left hover:bg-white/[0.025]")}>
    <RowSummary item={item} />
    <ChevronRight className="h-4 w-4 shrink-0 text-white/30" aria-hidden />
  </Link>;
}

function IntegrationGroup({ item, open, onToggle, returnTo, onChanged, notify }: {
  item: IntegrationDescriptor; open: boolean; onToggle: () => void; returnTo: string; onChanged: () => Promise<void>; notify: Notify;
}) {
  const meta = integrationMeta(item);
  const [view, setView] = useState<IntegrationView>("notes");
  const current: IntegrationView = hasKeepViews(item) ? view : "connection";
  const idle = integrationStatus(item).label === "Not set up";

  return <article className={rowClass(idle, open)}>
    <button type="button" onClick={onToggle} aria-expanded={open} className="flex min-h-12 w-full items-center gap-2.5 px-3 text-left hover:bg-white/[0.025]">
      <RowSummary item={item} />
      <ChevronDown className={clsx("h-4 w-4 shrink-0 text-white/30 transition-transform", open && "rotate-180")} />
    </button>
    {open ? <div className="border-t border-white/[0.08] bg-black/10">
      {hasKeepViews(item) ? <div className="border-b border-white/[0.06] px-2 py-1.5">
        <ViewTabs label={`${meta.name} sections`} idBase={`integration-${item.id}`} items={INTEGRATION_VIEWS} value={current} onChange={setView} panel={false} />
      </div> : null}
      <div className="p-3 sm:p-4">
        <IntegrationBody item={item} view={current} returnTo={returnTo} onChanged={onChanged} notify={notify} />
      </div>
    </div> : null}
  </article>;
}
