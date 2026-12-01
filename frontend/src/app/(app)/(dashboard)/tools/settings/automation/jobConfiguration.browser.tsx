/** Local, mocked-data browser fixture; never launches automation or uses live APIs. */
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import AutomationSettingsPage from "./page";

export function mountJobConfigurationFixture(split: boolean) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const invalidations: unknown[] = [];
  const invalidate = client.invalidateQueries.bind(client);
  client.invalidateQueries = async (filters, options) => { invalidations.push(filters?.queryKey); await invalidate(filters, options); };
  flushSync(() => root.render(<QueryClientProvider client={client}><MemoryRouter>
    <div data-fixture-workspace className="flex h-dvh min-w-0 overflow-hidden bg-slate-950 text-white">
      {split ? <aside data-fixture-chat aria-label="Pinned fixture chat" className="relative h-full w-[55%] shrink-0 border-r border-white/20 p-5">
        <h1 className="text-title">Pinned chat fixture</h1><p className="text-body">Local placeholder; no bot connection or model turn.</p>
      </aside> : null}
      <main className="workspace-route-pane relative h-full min-w-0 flex-1 overflow-y-auto overflow-x-hidden p-4 sm:p-6" aria-label="Automation settings pane">
        <AutomationSettingsPage />
      </main>
    </div>
  </MemoryRouter></QueryClientProvider>));
  return {
    invalidations,
    poll: (jobs: unknown[]) => flushSync(() => client.setQueryData(["settings-automation", "jobs", "all", "all"], { jobs, total_count: jobs.length })),
    cleanup: () => { flushSync(() => root.unmount()); client.clear(); host.remove(); },
  };
}
