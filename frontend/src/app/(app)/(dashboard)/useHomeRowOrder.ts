import { useEffect, useState } from "react";
import { onAppEvent } from "@/lib/appEvents";
import { useRunningTurnsKnown } from "@/lib/runningTurnsKnown";
import { useSteadyOrder } from "@/lib/useSteadyOrder";
import { useHomeBotOrder } from "./useHomeBotOrder";

/**
 * Home's bot row. It is sorted once per visit, when both the recent activity
 * and the running turns have been read (TASK-4883); until then it holds the
 * order it had last time. Coming back to a hidden page is a new visit. During a
 * visit tiles keep their place (TASK-3518), except that a bot that starts
 * working moves up behind the pins. `inUse` holds that move back.
 */
export function useHomeRowOrder(inUse = false) {
  const home = useHomeBotOrder();
  const turnsReadAt = useRunningTurnsKnown((state) => state.readAt);
  // `after`: the visit counts only reads that arrived later than this.
  const [visit, setVisit] = useState({ id: 1, after: 0 });
  const [sortedVisit, setSortedVisit] = useState(0);
  useEffect(() => onAppEvent("app:returned", ({ rereading }) => {
    // Taken now, not in the updater: React may run that only at the next draw,
    // after a read has landed. Less 1, so a read in this same millisecond counts.
    const after = rereading ? Date.now() - 1 : 0;
    setVisit(({ id }) => ({ id: id + 1, after }));
  }), []);

  const current = !home.isLoading && Math.min(home.activityReadAt, turnsReadAt) > visit.after;
  if (current && sortedVisit !== visit.id) setSortedVisit(visit.id);

  const sortedBots = useSteadyOrder(home.sortedBots, (bot) => bot.slug, {
    ready: !home.isLoading,
    working: home.busyIds,
    pinned: home.pins,
    hold: inUse || !current,
    resetKey: `${sortedVisit}:${home.pins.join(",")}`,
  });
  return { ...home, sortedBots };
}
