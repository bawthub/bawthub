import { useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import clsx from "clsx";
import { ChevronLeft, Loader2 } from "lucide-react";
import Link from "@/lib/AppLink";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { Notice } from "@/lib/ui/Notice";
import { useUnsavedChanges } from "@/lib/ui/SaveBar";
import LoadError from "@/app/(app)/(dashboard)/tools/_components/LoadError";
import { useToolsPageControls } from "@/app/tools/toolsPageControls";
import {
  hasKeepViews, IntegrationBody, integrationMeta, IntegrationNotice, integrationStatus, useIntegrations,
} from "./IntegrationConnections";
import { KEEP_FILTERS, type KeepFilter } from "./keep/KeepNotesPanel";
import { INTEGRATION_VIEWS, INTEGRATIONS_PATH, isIntegrationView, OAUTH_RETURN_PATH, type IntegrationView } from "./integrationPages";

/**
 * One integration's page (TASK-2168). Google Keep's Notes and Connection
 * are this page's views in the header row; other apps show their
 * connection panel directly.
 */
export default function IntegrationDetailPage() {
  const { integrationId = "" } = useParams();
  const { pathname } = useLocation();
  const { items, loading, load, refresh, notice, setNotice, notify } = useIntegrations(integrationId);
  const item = items.find((candidate) => candidate.id === integrationId);
  const [view, setView] = useState<IntegrationView>("notes");
  const isAdmin = useIsAdmin();
  const { confirmLeave } = useUnsavedChanges();
  const views = Boolean(isAdmin && item && hasKeepViews(item));
  const meta = item ? integrationMeta(item) : null;

  const [keepFilter, setKeepFilter] = useState<KeepFilter>("all");

  useToolsPageControls(pathname, views && meta ? {
    choices: [{
      label: `${meta.name} views`, view: true, value: view,
      onChange: (next) => { if (isIntegrationView(next)) void confirmLeave("Switch").then((ok) => { if (ok) setView(next); }); },
      options: INTEGRATION_VIEWS.map(({ key, label }) => ({ value: key, label })),
    }, ...(view === "notes" ? [{
      // The notes filter is a header-row filter control, not another view layer.
      label: "Show notes", value: keepFilter,
      onChange: (next: string) => { const found = KEEP_FILTERS.find((f) => f.key === next); if (found) setKeepFilter(found.key); },
      // A bare "All" reads ambiguously in the header row.
      options: KEEP_FILTERS.map(({ key, label }) => ({ value: key, label: key === "all" ? "All notes" : label })),
    }] : [])],
  } : {});

  const status = item ? integrationStatus(item) : null;
  return <div className="mx-auto max-w-5xl space-y-4 pb-8">
    <Link href={INTEGRATIONS_PATH} className="inline-flex items-center gap-1 text-caption text-white/50 hover:text-white">
      <ChevronLeft className="h-3.5 w-3.5" aria-hidden />Integrations
    </Link>
    <LoadError what={meta?.name ?? "This app"} kept="details" load={load} />
    {loading ? <div className="flex min-h-32 items-center justify-center gap-2 rounded-2xl border border-white/[0.08] bg-white/[0.025] text-body text-white/40"><Loader2 className="h-4 w-4 animate-spin" />Loading integration…</div>
      : !item && load.error ? null
      : !item || !meta || !status ? <div role="status" className="rounded-2xl border border-white/[0.08] bg-white/[0.025] px-4 py-8 text-body text-white/55">
        This integration isn't available. <Link href={INTEGRATIONS_PATH} className="underline decoration-white/20 underline-offset-2 hover:text-white">See all integrations</Link>.
      </div>
      : <>
        <header className="flex items-center gap-3 px-1">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-black/20">{meta.icon}</span>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-title font-semibold text-white">{meta.name}</h1>
            <p className="truncate text-caption text-white/45">{item.connection.connected && item.connection.account ? `${item.connection.account} · ${meta.blurb}` : meta.blurb}</p>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1.5 text-caption text-white/55">
            <span className={clsx("h-1.5 w-1.5 rounded-full", status.dot)} aria-hidden />{status.label}
          </span>
        </header>
        <section className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-3 sm:p-4">
          {!isAdmin ? <Notice tone="info">Only an admin can change this connection or open its data.</Notice>
            : <IntegrationBody item={item} view={views ? view : "connection"} returnTo={OAUTH_RETURN_PATH} onChanged={refresh} notify={notify}
            keepFilter={{ value: keepFilter, onChange: setKeepFilter }} />}
        </section>
      </>}
    <IntegrationNotice notice={notice} onDismiss={() => setNotice(null)} />
  </div>;
}
