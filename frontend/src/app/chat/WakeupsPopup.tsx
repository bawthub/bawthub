"use client";

import { useQuery } from "@tanstack/react-query";
import { AlarmClock, ChevronRight, X } from "lucide-react";
import { Link } from "react-router-dom";
import { useBotIcon } from "@/lib/bots/useBotIcon";
import { zoneLabel } from "@/lib/topicReports";
import { useBotBySlug } from "@/lib/useBots";
import { PopupShell } from "@/lib/ui/PopupShell";
import { viewerTimeZone, zonedLocal } from "@/lib/viewerTimeZone";
import { schedulesKey, type PromptSchedule } from "../(app)/(dashboard)/tools/schedules/api";
import { byNextRun, loadScheduleViewIndex } from "../(app)/(dashboard)/tools/schedules/operations";
import { exactTime, relativeTime, timingSummary } from "../(app)/(dashboard)/tools/schedules/timing";
import { useScheduleEvents } from "../(app)/(dashboard)/tools/schedules/useSchedules";

const LINK = "rounded-sm text-cyan-200 underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-cyan-300";

const shortTime = (value: string) => new Date(value).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** How often it runs, naming the schedule's time zone when its clock isn't the viewer's: the next run beside it is in theirs. */
function repeats({ timing, next_run_at }: PromptSchedule): string {
  const text = timingSummary(timing);
  const at = next_run_at ?? new Date().toISOString();
  return timing.kind !== "cron" || zonedLocal(at, timing.timezone) === zonedLocal(at, viewerTimeZone()) ? text : `${text}, ${zoneLabel(timing.timezone)}`;
}

/** One bot's active and paused schedules, soonest first: what the Schedules page shows for that bot. */
export default function WakeupsPopup({ botId, user, onClose }: { botId: string; user: string; onClose: () => void }) {
  const { bot } = useBotBySlug(botId);
  const botIcon = useBotIcon();
  useScheduleEvents(user);
  const filters = { bot_id: botId };
  const query = useQuery({
    queryKey: [...schedulesKey(user), "index", filters, false],
    queryFn: ({ signal }) => loadScheduleViewIndex(user, signal, filters, false),
  });
  const rows = [...(query.data?.schedules ?? [])].sort(byNextRun);
  const page = `/ops/schedules?bot_id=${encodeURIComponent(botId)}`;
  return (
    <PopupShell label="Wake-ups" onClose={onClose} dataAttribute="wakeups">
      <header className="flex items-center gap-2.5 border-b border-white/5 px-4 py-1.5">
        <AlarmClock className="h-4 w-4 shrink-0 text-sky-300" aria-hidden />
        <h2 className="min-w-0 flex-1 truncate text-body font-semibold text-white/90">
          Wake-ups <span className="font-normal text-white/50">· {botIcon(botId)} {bot?.name ?? botId}</span>
        </h2>
        <button type="button" onClick={onClose} aria-label="Close"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-white/60 transition-colors hover:bg-white/[0.06] hover:text-white/90 focus-visible:outline-2 focus-visible:outline-cyan-300">
          <X className="h-4 w-4" />
        </button>
      </header>
      <div className="min-h-0 w-[32rem] max-w-full overflow-y-auto overscroll-contain p-2">
        {query.isPending && <p role="status" className="px-2 py-3 text-body text-white/60">Loading wake-ups…</p>}
        {query.error && <p role="alert" className="px-2 py-3 text-body text-red-300">Couldn&apos;t load wake-ups: {query.error.message}</p>}
        {query.data && !rows.length && <p className="px-2 py-3 text-body text-white/60">Nothing scheduled. This bot runs only when it gets a message.</p>}
        {rows.length > 0 && <ul>{rows.map((schedule) => <WakeupRow key={schedule.id} schedule={schedule} botId={botId} onOpen={onClose} />)}</ul>}
        {query.data?.truncated && <p className="px-2 py-2 text-caption text-amber-200">Showing the first 1,000. The Schedules page can search the rest.</p>}
        <p className="px-2 py-2 text-caption"><Link to={page} onClick={onClose} className={LINK}>Open Schedules</Link></p>
      </div>
    </PopupShell>
  );
}

function WakeupRow({ schedule, botId, onOpen }: { schedule: PromptSchedule; botId: string; onOpen: () => void }) {
  const paused = schedule.lifecycle === "paused";
  const next = schedule.next_run_at;
  return (
    <li>
      <Link to={`/ops/schedules?bot_id=${encodeURIComponent(botId)}&id=${encodeURIComponent(schedule.id)}`} onClick={onOpen}
        className="flex min-h-11 items-center gap-3 rounded-lg px-2 py-1.5 transition-colors hover:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-cyan-300">
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 break-words text-body text-white/90">{schedule.name}</span>
          <span className="block break-words text-caption text-white/55">{repeats(schedule)}</span>
        </span>
        <span className="shrink-0 text-right">
          <span className="block text-body text-white/80">{next ? relativeTime(next) : paused ? "Paused" : "No next run"}</span>
          {next && <span className="block text-caption text-white/55">{paused ? "Paused" : <time dateTime={next} title={exactTime(next)}>{shortTime(next)}</time>}</span>}
        </span>
        <ChevronRight size={14} className="shrink-0 text-white/40" aria-hidden />
      </Link>
    </li>
  );
}
