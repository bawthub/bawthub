import { retroQueryString, useRetroView, useUsageView } from "@/app/tasks/retro/retroFilters";
import { useWeeklyRetro } from "@/app/tasks/retro/useTaskRetro";
import { RETRO_BUTTON } from "@/app/tasks/retro/RetroView";
import { WeeklyRetroFrame, WeeklyRetroReport } from "@/app/tasks/retro/WeeklyRetroReport";
import { useBots } from "@/lib/useBots";
import { busyClick } from "@/lib/pressFeedback";

export default function WeeklyRetroPage() {
  // TASK-2752: range, bots and roles come from the URL; the header row (RetroControls) sets them.
  const { view } = useRetroView();
  const { by, setBy } = useUsageView();
  const { bots } = useBots({ includeInactive: true });
  const qs = retroQueryString(view);
  const query = useWeeklyRetro(qs);
  const scope = [
    ...view.bots.map((slug) => bots.find((b) => b.slug === slug)?.name ?? slug),
    ...view.roles.map((role) => `${role[0].toUpperCase()}${role.slice(1)} role`),
  ].join(", ");
  return <WeeklyRetroFrame range={view} scope={scope && `Only ${scope}`} by={by} onBy={setBy}>
    {query.isPending && <p role="status" className="py-6 text-body text-white/75">Loading cost and usage…</p>}
    {query.error && <div role="status" className="space-y-3 py-6">
      <p className="text-body text-white/80">{query.error.message}</p>
      <button type="button" className={RETRO_BUTTON} onClick={(event) => busyClick(event, () => query.refetch())}>Try again</button>
    </div>}
    {query.data && <WeeklyRetroReport data={query.data} query={qs} by={by} />}
  </WeeklyRetroFrame>;
}
