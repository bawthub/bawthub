"use client";

import { Trash2 } from "lucide-react";
import type { ModelEndpoint } from "./api-types";
import { routeLabel } from "./modelCatalogPresentation";

/** Route deletion is separate from deleting the shared model definition. */
export function RouteRemovalControls({ modelName, routes, usedIds, onRemove }: {
  modelName: string;
  routes: ModelEndpoint[];
  usedIds: number[];
  onRemove: (route: ModelEndpoint) => void;
}) {
  if (!routes.length) return null;
  return <div className="col-span-full flex min-w-0 flex-wrap gap-2">
    {routes.map(route => {
      const label = routeLabel(route, routes).label;
      const inUse = usedIds.includes(route.id);
      return <button key={route.id} type="button" disabled={inUse}
        aria-label={`Remove ${label} route for ${modelName}`}
        title={inUse ? "This route is in use. Move its bots before removing it." : "Remove this route; keep the model definition"}
        onClick={() => onRemove(route)}
        className="inline-flex min-h-11 min-w-0 items-center gap-2 rounded-lg border border-white/10 px-3 text-caption text-white/55 hover:border-red-300/30 hover:text-red-200 disabled:cursor-not-allowed disabled:opacity-40">
        <Trash2 aria-hidden className="h-3.5 w-3.5 shrink-0" />
        <span className="min-w-0 break-words">{label} · {inUse ? "Route in use" : "Remove route"}</span>
      </button>;
    })}
  </div>;
}
