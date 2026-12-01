import type { createInspectionRenderer, InspectionViewport } from "./inspectionRenderer";
import type { createInspectionSessions, InspectionCaller, InspectionLookup } from "./inspectionSessions";
import { loadInspectionTasks } from "./inspectionTasks";
import { renderInspectionTasks } from "./inspectionTasksView";

type ObservationDeps = {
  db: Parameters<typeof loadInspectionTasks>[0];
  sessions: Pick<ReturnType<typeof createInspectionSessions>, "lookup">;
  renderer: Pick<ReturnType<typeof createInspectionRenderer>, "render">;
};
type Observation = Exclude<InspectionLookup, { status: "connected" }> | { status: "connected"; screenshot: Buffer };

/** Caller identity comes from the verified turn; no account or task selector is accepted. */
export async function observeInspectionTasks(
  deps: ObservationDeps,
  caller: InspectionCaller,
  viewport: InspectionViewport,
): Promise<Observation> {
  const grant = await deps.sessions.lookup(caller);
  if (grant.status !== "connected") return grant;
  const tasks = await loadInspectionTasks(deps.db, grant.session);
  const screenshot = await deps.renderer.render(renderInspectionTasks(tasks), viewport);
  // Never expose a completed observation after expiry, revocation or replacement
  // of the exact consent generation that allowed the read.
  const current = await deps.sessions.lookup(caller);
  if (current.status !== "connected") return current;
  if (current.session.id !== grant.session.id) return { status: "authorization_required" };
  return { status: "connected", screenshot };
}
