import { ProviderAccountCard } from "@/app/providers/ProviderConnections";
import { isInferenceAccount, useProviders } from "@/app/providers/useProviders";
import { useEffect, useRef, useState } from "react";
import type { ModelAccessPath } from "@/app/tools/api-types";
import { connectionLabel } from "@/lib/ui/modelAccessLabels";
import { setupConnectionChoices, setupRouteReady } from "./connectionValidation";

function RouteChoices({ routes, selected, onSelect }: {
  routes: readonly ModelAccessPath[];
  selected: string;
  onSelect: (key: string) => void;
}) {
  // One choice per connection: a credential with several routes is one choice.
  const ready = setupConnectionChoices(routes, selected).filter(setupRouteReady);
  return ready.length > 0 ? (
    <div className="mt-2 flex flex-wrap gap-2">
      {ready.map((route) => {
        const active = route.key === selected;
        return (
          <button key={route.key} type="button" aria-label={`${active ? "Selected" : "Use for this bot"}: ${connectionLabel(route)}`}
            aria-pressed={active} onClick={() => onSelect(route.key)}
            className="min-h-11 max-w-full break-words rounded-lg border border-cyan-300/30 px-3 text-left text-body text-cyan-100 hover:bg-cyan-300/10 focus-visible:outline-2 focus-visible:outline-cyan-300 aria-pressed:bg-cyan-300/10">
            {active ? "Selected" : "Use for this bot"}
          </button>
        );
      })}
    </div>
  ) : null;
}

/** The credential form and the model-route choice share one card per account. */
export function SetupProviderAccounts({ routes, routesError, selected, onSelect, onChanged }: {
  routes: readonly ModelAccessPath[] | null;
  routesError: string | null;
  selected: string;
  onSelect: (key: string) => void;
  onChanged: () => void;
}) {
  const { providers, loading, error, refresh } = useProviders();
  // Only a check the operator asked for shows on the button; background
  // refreshes (a route change, a return to the window) stay silent.
  const [checking, setChecking] = useState(false);
  const recheck = () => {
    setChecking(true);
    onChanged();
    void refresh().finally(() => setChecking(false));
  };
  // A route recheck from anywhere in Setup also refreshes account state.
  const seenRoutes = useRef(routes);
  useEffect(() => {
    if (seenRoutes.current === routes) return;
    seenRoutes.current = routes;
    if (!routes) return; // a pending recheck; refresh when its result lands
    void refresh();
  }, [routes, refresh]);
  const accounts = new Map(providers?.filter((account) => !account.operator_only && isInferenceAccount(account))
    .map((account) => [account.id, account]));
  const groups = new Map<string, ModelAccessPath[]>();
  for (const route of routes ?? []) {
    const id = route.connection ? `account:${route.connection.provider_id}` : `route:${route.key}`;
    const group = groups.get(id);
    if (group) group.push(route);
    else groups.set(id, [route]);
  }

  // Credential setup does not depend on the access-path request, and an
  // account may have no route paired yet (a local server's URL, say). Every
  // account keeps its card, under the same key, whatever the routes say.
  for (const id of accounts.keys()) {
    if (!groups.has(`account:${id}`)) groups.set(`account:${id}`, []);
  }
  const readyNames = [...new Set((routes ?? []).filter(setupRouteReady).map(connectionLabel))];

  return (
    <div className="space-y-2">
      <p role="status" className="sr-only">
        {routesError ? "Could not check model connection readiness."
          : !routes ? "Checking model connection readiness…"
          : readyNames.length ? `Ready to use for your bot: ${readyNames.join(", ")}.`
          : "No model connections are ready yet."}
      </p>
      {loading && !providers && <p role="status" className="text-body text-white/65">Loading provider actions…</p>}
      {error && <p role="alert" className="text-body text-red-200">Could not load provider actions: {error}</p>}
      {[...groups].map(([key, group]) => {
        const first = group[0];
        const id = key.startsWith("account:") ? key.slice("account:".length) : undefined;
        const account = id ? accounts.get(id) : undefined;
        const choices = <RouteChoices routes={group} selected={selected} onSelect={onSelect} />;
        const unavailable = group.every((route) => !setupRouteReady(route));
        const reason = group.find((route) => route.key === selected) ?? first;
        const detail = reason?.eligibility?.reason ?? reason?.connection?.detail;
        if (account) {
          return <ProviderAccountCard key={key} descriptor={account} onChanged={recheck}
            setupRoutes={unavailable && (account.connection.connected || !account.auth_methods.length) && detail
              ? <p className="mt-2 text-body text-amber-100">{detail}</p> : choices} />;
        }
        // Preserve ready local or custom routes that have no credential adapter.
        // Wait for the account list before showing a fallback for a missing adapter.
        if (!first || (id && !providers && !error)) return null;
        return (
          <div key={key} className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
            <p className="break-words text-label font-medium text-white/85">{connectionLabel(first)}</p>
            {unavailable ? <p className="mt-1 text-body text-white/65">{detail ?? "This connection can’t be set up here."}</p> : choices}
          </div>
        );
      })}
      <button type="button" onClick={recheck} disabled={checking}
        className="mt-2 min-h-11 rounded-lg border border-white/20 px-4 text-body text-cyan-100 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50">
        {checking ? "Checking connections…" : "Check connections again"}
      </button>
    </div>
  );
}
