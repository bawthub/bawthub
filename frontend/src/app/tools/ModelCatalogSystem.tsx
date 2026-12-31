import clsx from "clsx";
import { ChevronDown, Pencil, ServerCog, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/lib/ui";
import { providerDisplayName } from "@/app/models/modelProviders";
import {
  toolsApi,
  type CatalogModel,
  type ModelAccessPath,
  type ModelEndpoint,
} from "@/app/tools/api";
import { oneOllamaRoute } from "@/app/models/endpointOptions";
import { AccessEditor, ModelEditor, ValidationError } from "./ModelCatalogFields";
import { confirmDelete, type CatalogMutation } from "./useCatalogMutation";
import { type CatalogEditors } from "./useCatalogEditors";

type AdminLane = "models" | "access" | "endpoints";

/** The catalog's raw records, folded away at the end of the page. */
export function ModelCatalogSystem({ editors, models, accessPaths, endpoints, friendlyAccess, mutation, onDeleteModel }: {
  editors: CatalogEditors;
  models: CatalogModel[];
  accessPaths: ModelAccessPath[];
  endpoints: ModelEndpoint[];
  friendlyAccess: (key: string) => string;
  mutation: CatalogMutation;
  onDeleteModel: (model: CatalogModel) => void;
}) {
  const { model, access } = editors;
  const [adminOpen, setAdminOpen] = useState(false);
  const [adminLane, setAdminLane] = useState<AdminLane>("models");
  const removeRoute = (route: ModelEndpoint) => confirmDelete(
    `route ${route.model_key} · ${friendlyAccess(route.access_path_key)}`, "The model definition is kept. ",
    () => toolsApi.deleteModelEndpoint(route.id), mutation,
  );

  return (
    <details open={adminOpen} onToggle={(event) => setAdminOpen(event.currentTarget.open)} className="rounded-xl border border-white/[0.08] bg-white/[0.025]">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2.5 px-3 text-caption text-[var(--text-secondary)] [&::-webkit-details-marker]:hidden">
        <ServerCog className="h-4 w-4 text-[var(--text-muted)]" />
        <span className="flex-1"><span className="font-medium text-[var(--text-primary)]">System configuration</span><span className="ml-2 hidden text-caption text-[var(--text-muted)] sm:inline">Raw catalog and provider settings</span></span>
        <ChevronDown className={clsx("h-4 w-4 transition", adminOpen && "rotate-180")} />
      </summary>
      <div className="border-t border-[var(--border-default)] p-3 sm:p-4">
        <div className="tab-menu-track mb-4 grid grid-cols-3 gap-1 rounded-xl p-1">
          {(["models", "access", "endpoints"] as AdminLane[]).map((item) => <button key={item} type="button" onClick={() => setAdminLane(item)} className={clsx("min-h-10 rounded-lg px-2 text-caption font-medium transition", adminLane === item ? "bg-white/8 text-[var(--text-primary)]" : "text-[var(--text-muted)]")}>{item === "access" ? "Provider setup" : item === "endpoints" ? "Routes" : "Models"}</button>)}
        </div>
        {adminLane === "models" ? <AdminGrid title="Model records" editor={<><ValidationError message={model.error} /><ModelEditor value={model.value} onChange={model.onChange} onSave={model.onSave} saving={model.saving} /></>} items={models.map((item) => <AdminRow key={item.id} title={item.key} subtitle={`${providerDisplayName(item.vendor)} · ${item.display_name}`} onEdit={() => editors.editCombined(item, endpoints.filter((endpoint) => endpoint.model_key === item.key))} onDelete={() => onDeleteModel(item)} />)} /> : null}
        {adminLane === "access" ? <AdminGrid title="Provider setup records" editor={<><ValidationError message={access.error} /><AccessEditor value={access.value} onChange={access.onChange} onSave={access.onSave} saving={access.saving} /></>} items={accessPaths.map((path) => <AdminRow key={path.id} title={path.key} subtitle={`${path.protocol} · ${path.auth_mechanism}`} onEdit={() => editors.editAccess(path)} onDelete={() => confirmDelete(path.key, "", () => toolsApi.deleteModelAccessPath(path.key), mutation)} />)} /> : null}
        {adminLane === "endpoints" ? <AdminGrid title="Model routes" editor={<p className="text-caption leading-relaxed text-[var(--text-muted)]">Routes are easier to configure from the provider model list above.</p>} items={oneOllamaRoute(endpoints).map((endpoint) => <AdminRow key={endpoint.id} title={endpoint.model_key} subtitle={friendlyAccess(endpoint.access_path_key)} onEdit={() => editors.editEndpoint(endpoint)} onDelete={() => removeRoute(endpoint)} />)} /> : null}
      </div>
    </details>
  );
}

function AdminGrid({ title, editor, items }: { title: string; editor: React.ReactNode; items: React.ReactNode[] }) { return <div className="grid gap-4 lg:grid-cols-[minmax(0,1.3fr)_minmax(280px,.7fr)]"><section><h3 className="mb-2 text-caption font-semibold uppercase tracking-wide text-[var(--text-muted)]">{title}</h3><div className="space-y-2">{items}</div></section><aside className="h-fit rounded-xl border border-white/[0.08] bg-black/10 p-3">{editor}</aside></div>; }
function AdminRow({ title, subtitle, onEdit, onDelete }: { title: string; subtitle: string; onEdit: () => void; onDelete: () => void }) { return <div className="flex min-w-0 items-center gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-3)]/60 p-2.5"><div className="min-w-0 flex-1"><code className="block truncate text-caption text-[var(--text-primary)]">{title}</code><p className="mt-0.5 truncate text-caption text-[var(--text-muted)]">{subtitle}</p></div><Button variant="icon" size="sm" onClick={onEdit}><Pencil className="h-3.5 w-3.5" /></Button><Button variant="icon" size="sm" onClick={onDelete}><Trash2 className="h-3.5 w-3.5" /></Button></div>; }
