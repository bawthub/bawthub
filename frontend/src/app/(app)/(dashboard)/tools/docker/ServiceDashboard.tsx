"use client";

import { RefreshCw, ShieldAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "@/lib/AppLink";
import { serviceRunHref, type OpsServiceCapability } from "@/lib/opsServiceLink";
import { useToolsPageControls } from "@/app/tools/toolsPageControls";
import PageHeader from "../_components/PageHeader";
import ToolsPageShell from "../_components/ToolsPageShell";
import { useLiveRefresh } from "@/app/notifications/liveRefresh";
import { SERVICES_CHANGED_WINDOW_EVENT } from "@/lib/systemHealthApi";

type Instance = { instanceId: string; state: string; health: string | null; startedAt: string | null; restartCount: number | null };
type Service = { id: string; project: string; service: string; instances: Instance[]; capabilities: OpsServiceCapability[] | null };
type Inventory = { inventoryObservedAt: string; catalogFresh: boolean; services: Service[] };

function isInventory(value: unknown): value is Inventory {
  if (!value || typeof value !== "object") return false;
  const data = value as Partial<Inventory>;
  return typeof data.inventoryObservedAt === "string" && Number.isFinite(Date.parse(data.inventoryObservedAt))
    && typeof data.catalogFresh === "boolean" && Array.isArray(data.services)
    && data.services.every((entry) => typeof entry.id === "string" && Array.isArray(entry.instances)
      && (entry.capabilities === null || Array.isArray(entry.capabilities)));
}

function stateLabel(instance: Instance): string {
  return instance.health ? `${instance.state} · ${instance.health}` : instance.state;
}

export function ServiceCard({ service, catalogFresh }: { service: Service; catalogFresh: boolean }) {
  const running = service.instances.filter((instance) => instance.state === "running").length;
  return (
    <article className="min-w-0 rounded-xl border border-sky-200/[0.14] bg-slate-900/50 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="break-words text-reading font-semibold text-white">{service.service}</h2>
          <p className="break-all font-mono text-caption text-white/65">{service.id}</p>
        </div>
        <span className="rounded-md border border-white/15 bg-white/[0.04] px-2 py-1 text-caption text-white/80">
          {running}/{service.instances.length} running
        </span>
      </div>
      <div className="mt-4 space-y-2" aria-label={`Instances of ${service.id}`}>
        {service.instances.length === 0 ? (
          <p className="text-body text-white/65">No instances observed</p>
        ) : service.instances.map((instance) => (
          <div key={instance.instanceId} className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg border border-white/10 px-3 py-2 text-body">
            <span className="font-medium text-white/85">{stateLabel(instance)}</span>
            <span className="font-mono text-caption text-white/60" title={`Instance ${instance.instanceId}`}>#{instance.instanceId.slice(0, 8)}</span>
          </div>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap gap-2" aria-label={`Operations for ${service.id}`}>
        {!catalogFresh ? <p className="text-body text-amber-200">Operations unavailable until catalog observations recover.</p>
          : service.capabilities?.length ? service.capabilities.map((capability, index) => (
            <Link key={`${capability.operation}-${JSON.stringify(capability.args)}-${index}`}
              href={serviceRunHref(service.id, capability)}
              aria-label={`Review ${capability.operation} for ${service.id}`}
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-sky-300/30 bg-sky-300/[0.07] px-3 text-body font-medium text-sky-100 transition hover:bg-sky-300/[0.14] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300"
            >{capability.action.replaceAll("_", " ")}</Link>
          )) : <p className="text-body text-white/65">No catalogued operations</p>}
      </div>
    </article>
  );
}

export default function ServiceDashboard() {
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    setRefreshing(true);
    try {
      const response = await fetch("/api/system/ops/services", { cache: "no-store", signal: request.signal });
      const body: unknown = await response.json();
      if (!response.ok) {
        const failure = body && typeof body === "object" && "error" in body ? (body as { error: unknown }).error : null;
        throw new Error(typeof failure === "string" ? failure : "Service inventory unavailable");
      }
      if (!isInventory(body)) throw new Error("Malformed service inventory");
      if (Date.now() - Date.parse(body.inventoryObservedAt) > 30_000) throw new Error("Service inventory is stale");
      if (request.signal.aborted) return;
      setInventory(body);
      setError(null);
    } catch (reason) {
      if (request.signal.aborted) return;
      setInventory(null); // Never show stale controls during a failed refresh.
      setError(reason instanceof Error ? reason.message : "Service inventory unavailable");
    } finally {
      if (!request.signal.aborted) { setLoading(false); setRefreshing(false); }
    }
  }, []);
  useEffect(() => {
    const initial = window.setTimeout(() => { void load(); }, 0);
    return () => { window.clearTimeout(initial); controller.current?.abort(); };
  }, [load]);
  // No timer (TASK-1184). TASK-3210: when the inventory moves (an action's
  // ops job, a restart, a new container) the server sends `services_changed`
  // with the rows this view shows; write them, no GET. Ops jobs and health
  // verdicts change nothing here on their own. app:resync reloads.
  useEffect(() => {
    const apply = (event: Event) => {
      const next = (event as CustomEvent<{ services?: unknown } | null>).detail?.services;
      const failure = next && typeof next === "object" && "error" in next ? (next as { error: unknown }).error : undefined;
      if (typeof failure !== "string" && !isInventory(next)) { void load(); return; }
      controller.current?.abort();
      // Never show stale controls while ops can't read the inventory.
      setInventory(typeof failure === "string" ? null : next as Inventory);
      setError(typeof failure === "string" ? failure : null);
      setLoading(false);
      setRefreshing(false);
    };
    window.addEventListener(SERVICES_CHANGED_WINDOW_EVENT, apply);
    return () => window.removeEventListener(SERVICES_CHANGED_WINDOW_EVENT, apply);
  }, [load]);
  useLiveRefresh(() => { void load(); }, {});

  useToolsPageControls("/ops/services", {
    actions: [{ label: "Refresh services", Icon: RefreshCw, onClick: () => void load(), disabled: refreshing, busy: refreshing }],
  });

  return (
    <ToolsPageShell header={<PageHeader title="Services" description="First-party services observed by ops. Actions open the operation catalog." />}
    >
      {loading ? <p role="status" className="py-8 text-body text-white/75">Loading service observations…</p> : null}
      {error ? <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-300/30 bg-red-300/[0.08] p-4 text-body text-red-100">
        <ShieldAlert className="h-5 w-5 shrink-0" /> {error}
      </div> : null}
      {inventory && !inventory.catalogFresh ? <p role="status" className="mb-4 rounded-xl border border-amber-300/30 bg-amber-300/[0.08] p-4 text-body text-amber-100">
        Operation catalog unavailable. Instance observations are fresh; actions are disabled.
      </p> : null}
      {inventory && inventory.services.length === 0 ? <p className="rounded-xl border border-white/15 p-6 text-body text-white/75">
        No first-party services observed. Check the configured Compose projects and ops inventory.
      </p> : null}
      {inventory && inventory.services.length > 0 ? <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">
        {inventory.services.map((service) => <ServiceCard key={service.id} service={service} catalogFresh={inventory.catalogFresh} />)}
      </div> : null}
    </ToolsPageShell>
  );
}
