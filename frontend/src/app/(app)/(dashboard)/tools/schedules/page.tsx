import { useDeferredValue, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { ChevronRight, Plus, RefreshCw, X } from "lucide-react";
import { useToolsPageControls } from "@/app/tools/toolsPageControls";
import { useAppStore } from "@/lib/useAppStore";
import { useBotIcon } from "@/lib/bots/useBotIcon";
import { useBots } from "@/lib/useBots";
import { busyClick } from "@/lib/pressFeedback";
import { useSchedule, useScheduleEvents } from "./useSchedules";
import { exactTime, relativeTime, timingSummary } from "./timing";
import { schedulesKey, type PromptSchedule } from "./api";
import { loadScheduleViewIndex, localDay, visibleSchedules } from "./operations";
import ScheduleEditor, { type ScheduleSeed } from "./ScheduleEditor";
import ScheduleActions, { type ScheduleNotice } from "./ScheduleActions";
import ScheduleTargetLabel from "./ScheduleTargetLabel";
import RunHistory, { StateBadge } from "./RunHistory";
import { DayPlan, RecentRuns } from "./OperationsViews";
import { InitiativesView } from "./InitiativesView";
import "./schedules.css";

function Inspector({ schedule, user, notice, onNotice, onEdit, onDuplicate, onClose }: { schedule: PromptSchedule; user: string; notice: ScheduleNotice | null; onNotice: (notice: ScheduleNotice | null) => void; onEdit: () => void; onDuplicate: () => void; onClose: () => void }) {
  const root = useRef<HTMLElement>(null);
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    root.current?.focus({ preventScroll: true });
    if (window.matchMedia("(max-width: 1023px)").matches) root.current?.scrollIntoView({ block: "start", behavior: "instant" });
  }, [schedule.id]);
  return <section ref={root} tabIndex={-1} className="schedule-inspector space-y-3" aria-label={`Selected schedule: ${schedule.name}`}>
    <header className="flex items-start gap-2"><div className="@container min-w-0 flex-1"><p className="text-caption uppercase tracking-wider text-cyan-200 mb-1">Selected schedule</p><h2 className="text-title font-semibold break-words">{schedule.name}</h2><div className="mt-1 flex flex-wrap items-center gap-2 text-body text-white/60"><ScheduleTargetLabel schedule={schedule} /><span><span className="@max-[36rem]:hidden">· </span>{schedule.requested_model || "Bot default model"}</span></div></div><button className="schedule-button" aria-label="Close schedule details" onClick={onClose}><X size={16} /></button></header>
    <div className="flex flex-wrap items-center gap-2 text-body"><StateBadge state={schedule.lifecycle} /><span>{timingSummary(schedule.timing)}</span><span className="text-white/50">{schedule.timing.timezone}</span></div>
    <p className="text-body"><span className="text-white/60">Next: </span>{schedule.next_run_at ? exactTime(schedule.next_run_at, schedule.timing.timezone) : "No automatic run scheduled"}</p>
    <ScheduleActions key={schedule.id} schedule={schedule} user={user} notice={notice} onNotice={onNotice} onEdit={onEdit} onDuplicate={onDuplicate} onHistory={() => { log.current?.focus({ preventScroll: true }); log.current?.scrollIntoView({ block: "nearest", behavior: "instant" }); }} />
    <details className="schedule-definition"><summary className="cursor-pointer py-2 text-body text-white/70">Prompt & configuration</summary><div className="space-y-2 py-2 text-body">{schedule.description && <p className="text-white/60 whitespace-pre-wrap">{schedule.description}</p>}<p className="whitespace-pre-wrap break-words">{schedule.prompt}</p><p className="text-white/50">{schedule.clear_context ? "Fresh context each run" : "Shared schedule thread"} · Memory context {schedule.augment_memory ? "on" : "off"}</p></div></details>
    <div ref={log} tabIndex={-1}><RunHistory key={schedule.id} user={user} schedule={schedule} /></div>
  </section>;
}
function UserSchedules({ user }: { user: string }) {
  const { bots } = useBots();
  const botIcon = useBotIcon();
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const search = params.get("search") ?? "";
  const deferredSearch = useDeferredValue(search);
  const [notice, setNotice] = useState<ScheduleNotice | null>(null);
  const id = params.get("id");
  const mode = params.get("mode");
  const editor = ["new", "edit", "duplicate"].includes(mode ?? "");
  const requestedView = params.get("view");
  const view = requestedView === "day" || requestedView === "runs" || requestedView === "initiatives" ? requestedView : "list";
  const botFilter = params.get("bot_id") ?? "";
  const lifecycle = params.get("lifecycle") ?? "";
  const showFinished = params.get("finished") === "1";
  // Run history must include finished one-shots even when the list hides them.
  const includeFinished = showFinished || view === "runs";
  const filters = { bot_id: botFilter, lifecycle, search: deferredSearch };
  const query = useQuery({ queryKey: [...schedulesKey(user), "index", filters, includeFinished], queryFn: ({ signal }) => loadScheduleViewIndex(user, signal, filters, includeFinished) });
  const detail = useSchedule(user, id);
  useScheduleEvents(user);
  const seed = (location.state as { scheduleSeed?: ScheduleSeed } | null)?.scheduleSeed;
  const scopedSeed = seed?.user === user ? seed : undefined;
  const changeParams = (changes: Record<string, string | null>, replace = false) => setParams((current) => {
    const next = new URLSearchParams(current);
    Object.entries(changes).forEach(([key, value]) => value ? next.set(key, value) : next.delete(key));
    return next;
  }, { replace, preventScrollReset: true });
  const select = (schedule: PromptSchedule) => { setNotice(null); changeParams({ id: schedule.id, mode: null }); };
  // Replaces: the editor closes on Back itself, so a step of its own would need a second Back.
  const openEditor = (mode: "new" | "edit" | "duplicate") => changeParams({ mode }, true);
  const closeEditor = () => {
    const next = new URLSearchParams(params); next.delete("mode");
    navigate({ pathname: "/ops/schedules", search: next.toString() }, { replace: true, state: null, preventScrollReset: true });
  };
  const saved = (schedule: PromptSchedule) => {
    client.setQueryData([...schedulesKey(user), "detail", schedule.id], schedule);
    setNotice({ text: `Saved “${schedule.name}”${schedule.enabled ? "" : " · paused"}.` });
    const next = new URLSearchParams(params); next.delete("mode"); next.set("id", schedule.id);
    navigate({ pathname: "/ops/schedules", search: next.toString() }, { replace: true, state: null, preventScrollReset: true });
  };
  const rows = visibleSchedules(query.data?.schedules ?? [], lifecycle, includeFinished).sort((a, b) => (a.next_run_at ? Date.parse(a.next_run_at) : Infinity) - (b.next_run_at ? Date.parse(b.next_run_at) : Infinity) || a.name.localeCompare(b.name));
  const selected = detail.data ?? rows.find((s) => s.id === id);
  const filtered = !!(botFilter || lifecycle || search);
  const countLabel = `${query.data ? (query.data.truncated ? `${rows.length} of ${query.data.total_count}` : rows.length) : "…"}${view === "runs" ? " schedules searched" : view === "day" ? " schedules" : filtered ? " matching" : " shown"}`;
  useToolsPageControls("/ops/schedules", {
    search: view === "initiatives" ? undefined : { label: "Search schedules", value: search, onChange: (value) => changeParams({ search: value }, true) },
    choices: [
      { label: "Schedule view", value: view, view: true, onChange: (value) => changeParams({ view: value }),
        options: [{ value: "list", label: "Schedules" }, { value: "day", label: "Day plan" }, { value: "runs", label: "Run log" }, { value: "initiatives", label: "Initiatives" }] },
      ...(view === "initiatives" ? [] : [{ label: "Bot", value: botFilter || "all", onChange: (value: string) => changeParams({ bot_id: value === "all" ? null : value }),
        options: [{ value: "all", label: "All bots" }, ...bots.map((b) => ({ value: b.slug, label: b.name || b.slug, icon: botIcon(b.slug) }))] },
      { label: "Lifecycle", value: lifecycle || "all", onChange: (value: string) => changeParams({ lifecycle: value === "all" ? null : value }),
        options: [{ value: "all", label: includeFinished ? "All states" : "Active + paused" },
          ...["active", "paused", "completed", "cancelled"].map((state) => ({ value: state, label: state }))] },
      ...(view === "runs" ? [] : [{ label: "Finished schedules", value: showFinished ? "show" : "hide",
        onChange: (value: string) => changeParams({ finished: value === "show" ? "1" : null, lifecycle: null }),
        options: [{ value: "hide", label: "Hide finished" }, { value: "show", label: "Show finished" }] }])]),
    ],
    count: view === "initiatives" ? undefined : countLabel,
    actions: [
      { label: view === "initiatives" ? "Refresh initiatives" : "Refresh schedules and logs", Icon: RefreshCw, disabled: query.isFetching, busy: query.isFetching,
        onClick: () => void client.invalidateQueries({ queryKey: schedulesKey(user) }) },
      ...(view === "initiatives" ? [] : [{ label: "New schedule", Icon: Plus, onClick: () => { setNotice(null); openEditor("new"); } }]),
    ],
  });
  return <>
    {notice && !notice.scheduleId && <div role="status" className="schedule-notice">{notice.text}</div>}
    {view !== "initiatives" && <>
      {(botFilter || lifecycle) && <div className="text-caption text-cyan-200 mb-2">Filtered: {botIcon(botFilter)} {[botFilter, lifecycle].filter(Boolean).join(" · ")}<button className="ml-3 underline" onClick={() => changeParams({ bot_id: null, lifecycle: null })}>Clear</button></div>}
      {query.error && <div className="schedule-error" role="alert">Scheduling service unavailable: {query.error.message}</div>}
      {query.isLoading && <p role="status" className="py-4">Loading schedules…</p>}
      {query.data?.truncated && <p className="text-amber-200 text-body">Showing the first 1,000 schedules. Narrow your filters for complete coverage.</p>}
    </>}
    <div className={`schedule-workspace ${id && view !== "initiatives" ? "has-selection" : ""}`}>
      <div className="min-w-0">
        {view === "list" && <section aria-label="Schedule list" className="@container schedule-list">
          <div className="schedule-list-caption"><span>Schedule / target</span><span>Next run · status</span></div>
          {rows.map((schedule) => <button key={schedule.id} className="schedule-list-row" aria-pressed={id === schedule.id} onClick={() => select(schedule)}>
            <span className="min-w-0"><span className="block truncate font-medium">{schedule.name}</span><span className="mt-1 flex flex-wrap items-center gap-2 text-caption text-white/60"><ScheduleTargetLabel schedule={schedule} /><span><span className="@max-[36rem]:hidden">· </span>{timingSummary(schedule.timing)}</span></span>{schedule.last_run && <span className="block text-caption text-white/50 mt-1">Last: {schedule.last_run.state.replaceAll("_", " ")}</span>}</span>
            <span className="text-right min-w-0"><span className="block text-body text-white/80 mb-1" title={exactTime(schedule.next_run_at, schedule.timing.timezone)}>{schedule.next_run_at ? relativeTime(schedule.next_run_at) : "No next run"}</span><StateBadge state={schedule.lifecycle} /></span><ChevronRight size={14} className="text-white/40" />
          </button>)}
          {query.data && !query.error && !rows.length && <div className="p-4 text-body text-white/60">{filtered ? "No schedules match. Clear or adjust the filters." : showFinished ? "No schedules yet. Create one with New." : "No active or paused schedules. Show finished to see completed and cancelled schedules."}</div>}
        </section>}
        {view === "day" && query.data && <DayPlan user={user} schedules={rows} day={params.get("day") && /^\d{4}-\d{2}-\d{2}$/.test(params.get("day")!) ? params.get("day")! : localDay()} onDay={(day) => changeParams({ day })} onSelect={select} />}
        {view === "runs" && query.data && <RecentRuns user={user} schedules={rows} onSelect={select} />}
        {view === "initiatives" && <InitiativesView user={user} />}
      </div>
      {id && view !== "initiatives" && <div className="min-w-0">
        {!selected && detail.isLoading && <p role="status">Loading selected schedule…</p>}
        {detail.error && <div className="schedule-error" role="alert">{detail.error.message}<button className="schedule-button" onClick={(event) => busyClick(event, () => detail.refetch())}>Retry</button><button className="schedule-button" onClick={() => changeParams({ id: null, mode: null })}>Close</button></div>}
        {selected && <Inspector key={selected.id} schedule={selected} user={user} notice={notice} onNotice={setNotice} onEdit={() => openEditor("edit")} onDuplicate={() => openEditor("duplicate")} onClose={() => changeParams({ id: null, mode: null })} />}
      </div>}
    </div>
    {editor && (mode === "new" || selected) && <ScheduleEditor key={mode === "new" ? `new:${user}` : `${id}:${mode}`} user={user} schedule={mode === "new" ? undefined : selected} duplicate={mode === "duplicate"} seed={mode === "new" ? scopedSeed : undefined} onClose={closeEditor} onSaved={saved} />}
  </>;
}
export default function SchedulesPage() {
  const user = useAppStore((state) => state.selectedUser);
  return <main className="schedules mx-auto w-full max-w-7xl px-3 py-3 pb-16 sm:px-5">{user ? <UserSchedules key={user} user={user} /> : <p>Select a user in the app menu to manage schedules.</p>}</main>;
}
