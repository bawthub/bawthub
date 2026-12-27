import { useEffect } from "react";
import { Loader2 } from "lucide-react";
import LoadError from "@/app/(app)/(dashboard)/tools/_components/LoadError";
import { ProviderAccountCard } from "@/app/providers/ProviderConnections";
import { groupIntegrationProviders, useProviders } from "@/app/providers/useProviders";

/** Non-model provider accounts (release/deploy, code hosting, search) on
 *  Settings → Integrations, grouped by purpose. Model vendors and their
 *  billing keys stay on Settings → Models. */
export default function IntegrationProviderAccounts() {
  const { providers, loading, error, refresh } = useProviders();
  const groups = groupIntegrationProviders(providers ?? []);
  const loaded = providers !== null;
  // A deep link (Home "Needs you" → #integration-accounts-<category>) arrives
  // before the groups exist; scroll once they render (TASK-2157).
  useEffect(() => {
    if (!loaded) return;
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (id.startsWith("integration-accounts-")) document.getElementById(id)?.scrollIntoView({ block: "start" });
  }, [loaded]);
  if (!loading && !error && providers && groups.length === 0) return null;

  return <div className="space-y-4">
    {loading && !providers ? <div className="flex items-center gap-2 px-1 text-caption text-white/40"><Loader2 className="h-3.5 w-3.5 animate-spin" />Loading accounts…</div> : null}
    <LoadError what="Accounts" load={{ error: error ? new Error(error) : null, data: providers, isFetching: loading, refetch: refresh }} />
    {groups.map((group) => <section key={group.category} aria-labelledby={`integration-accounts-${group.category}`} className="space-y-2">
      <div className="px-1">
        <h2 id={`integration-accounts-${group.category}`} className="scroll-mt-24 text-caption font-medium uppercase tracking-[0.14em] text-white/35">{group.title}</h2>
        {group.blurb ? <p className="mt-1 text-caption text-white/45">{group.blurb}</p> : null}
      </div>
      <div className="space-y-2">
        {group.providers.map((d) => <ProviderAccountCard key={d.id} descriptor={d} onChanged={() => void refresh()} />)}
      </div>
    </section>)}
  </div>;
}
