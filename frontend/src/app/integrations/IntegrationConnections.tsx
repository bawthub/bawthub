import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Navigate, useLocation } from "react-router-dom";
import clsx from "clsx";
import { AudioLines, CalendarDays, ChevronRight, Database, House, Loader2, Mail, MessageCircle, Plug, StickyNote, TvMinimalPlay } from "lucide-react";
import Link from "@/lib/AppLink";
import { ADMIN_ONLY_NOTE, useIsAdmin } from "@/lib/useIsAdmin";
import { Notice } from "@/lib/ui/Notice";
import LoadError from "@/app/(app)/(dashboard)/tools/_components/LoadError";
import NextcloudTalkPanel from "./NextcloudTalkPanel";
import SectionHeader from "@/app/(app)/(dashboard)/tools/settings/_components/SectionHeader";
import WorkspaceKeepCard from "./WorkspaceKeepCard";
import IntegrationProviderAccounts from "./IntegrationProviderAccounts";
import CredentialIntegrationCard from "./CredentialIntegrationCard";
import OAuthIntegrationPanel from "./OAuthIntegrationPanel";
import KeepNotesPanel, { type KeepFilter, type Notify } from "./keep/KeepNotesPanel";
import { integrationError, integrationsApi, type IntegrationDescriptor } from "./api";
import {
  clearPendingConnect, integrationDetailPath, integrationDetailTarget,
  pendingConnect, type IntegrationView,
} from "./integrationPages";

const NextcloudPreview = import.meta.env?.DEV ? lazy(() => import("./NextcloudTalkPreview")) : null;

const META: Record<string, { name: string; blurb: string; icon: React.ReactNode }> = {
  "google-keep": { name: "Google Keep", blurb: "Notes and checklists · Workspace", icon: <StickyNote className="h-4 w-4 text-amber-200" /> },
  "nextcloud-talk": { name: "Nextcloud Talk", blurb: "Bots in your existing conversations", icon: <MessageCircle className="h-4 w-4 text-sky-200" /> },
  "object-store": { name: "Object storage", blurb: "S3-compatible uploads and media", icon: <Database className="h-4 w-4 text-violet-200" /> },
  "azure-speech": { name: "Azure Speech", blurb: "Text-to-speech voices", icon: <AudioLines className="h-4 w-4 text-cyan-200" /> },
  moshi: { name: "Moshi server", blurb: "Moshi voices from another machine", icon: <AudioLines className="h-4 w-4 text-violet-200" /> },
  email: { name: "Email", blurb: "Bots read, draft and send mail", icon: <Mail className="h-4 w-4 text-rose-200" /> },
  calendar: { name: "Calendar", blurb: "Bots read your events · Read-only", icon: <CalendarDays className="h-4 w-4 text-indigo-200" /> },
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
  if (item.connection.connected && item.connection.meta?.link_error) return { label: "Link not working", dot: "bg-amber-300" };
  if (item.connection.connected) return { label: "Connected", dot: "bg-emerald-400" };
  if (item.configured || item.has_unverified_credentials) return { label: "Needs verification", dot: "bg-amber-300" };
  return { label: "Not set up", dot: "bg-white/20" };
}

/** Google Keep's Notes and Connection views exist once it is connected. */
export function hasKeepViews(item: IntegrationDescriptor): boolean {
  return item.auth_method === "service_account_delegation" && item.connection.connected;
}

type IntegrationMessage = { tone: "success" | "error"; text: string };

/** The integrations list plus the connect-result notice an OAuth return carries.
 *  `focusId` names the integration a success notice is about when the URL doesn't. */
export function useIntegrations(focusId?: string) {
  const [items, setItems] = useState<IntegrationDescriptor[] | null>(null);
  const [reading, setReading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const [notice, setNotice] = useState<IntegrationMessage | null>(() => {
    const url = new URL(window.location.href);
    const failure = url.searchParams.get("integration_error");
    if (failure) return { tone: "error", text: integrationError(failure) };
    const id = url.searchParams.get("integration") ?? focusId ?? "";
    return url.searchParams.get("integration_result") === "connected" ? { tone: "success", text: `${META[id]?.name ?? "Integration"} connected.` } : null;
  });
  const refresh = useCallback(async () => {
    setReading(true);
    try { setItems(await integrationsApi.list()); setError(null); }
    catch (e) { setError(e instanceof Error ? e : new Error("The server gave no answer.")); }
    finally { setReading(false); }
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
  /** For LoadError; the first read shows as `loading` until it answers or fails. */
  const load = { error, data: items ?? undefined, isFetching: reading, refetch: refresh };
  return { items: items ?? [], loading: !items && !error, load, refresh, notice, setNotice, notify };
}

export function IntegrationNotice({ notice, onDismiss }: { notice: IntegrationMessage | null; onDismiss: () => void }) {
  if (!notice) return null;
  return createPortal(<div className="fixed bottom-4 left-4 right-4 z-notice-front rounded-xl bg-slate-950/95 shadow-2xl sm:left-auto sm:max-w-md">
    <Notice tone={notice.tone} size="sm" onDismiss={onDismiss}>{notice.text}</Notice>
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

/** The Integrations list. Each app opens its own page at /settings/integrations/:id (TASK-2168). */
export default function IntegrationConnections() {
  const location = useLocation();
  const target = integrationDetailTarget(location.search, location.hash, pendingConnect());
  if (target) return <Navigate to={target} replace />;
  return <IntegrationList />;
}

function IntegrationList() {
  const { items, loading, load, notice, setNotice } = useIntegrations();
  const isAdmin = useIsAdmin();
  const connectedCount = items.filter((i) => i.connection.connected).length;
  const preview = !!NextcloudPreview && new URL(window.location.href).searchParams.get("preview") === "nextcloud";

  return <div className="space-y-4">
    <SectionHeader title="Integrations" description={isAdmin ? "Connect external apps and manage their data from BawtHub." : `The external apps connected to BawtHub. ${ADMIN_ONLY_NOTE}`} />
    <div className="mx-auto max-w-5xl space-y-4 pb-8">
      <section className="flex items-end justify-between gap-3 px-1">
        <div><h2 className="text-caption font-medium uppercase tracking-[0.14em] text-white/35">Apps</h2><p className="mt-1 text-caption text-white/45">{isAdmin ? "Open an app to manage its data and connection." : "Which apps are connected."}</p></div>
        {load.data && <span className="text-caption text-white/30">{connectedCount} connected</span>}
      </section>
      {preview && NextcloudPreview && <Suspense fallback={<p role="status">Loading Nextcloud preview…</p>}><NextcloudPreview /></Suspense>}
      <LoadError what="Apps" load={load} />
      {loading ? <div className="flex min-h-32 items-center justify-center gap-2 rounded-2xl border border-white/[0.08] bg-white/[0.025] text-body text-white/40"><Loader2 className="h-4 w-4 animate-spin" />Loading integrations…</div>
        : <div className="space-y-1.5">
          {items.filter((item) => !preview || item.id !== "nextcloud-talk").map((item) => <IntegrationRowLink key={item.id} item={item} />)}
        </div>}
      <IntegrationProviderAccounts />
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
