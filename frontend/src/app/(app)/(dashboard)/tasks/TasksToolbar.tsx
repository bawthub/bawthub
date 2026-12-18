"use client";

import type { ComponentType } from "react";
import { runAppAction } from "@/app/appActions/appActionStore";
import { CheckCircle2, Clock, Eye, Users } from "lucide-react";
import { useSectionBarFold } from "@/app/SecondaryNav";
import RelayFilterMenu from "./_components/RelayFilterMenu";
import RelayGridControls from "./_components/RelayGridControls";
import { STATUS_OPTIONS, TIME_OPTIONS } from "./_components/relayFilters";
import { useTasksView, type TimelineFilter } from "./TasksViewContext";
import BoardViewControls, { BOARD_FOLD_STEPS } from "./board/BoardViewControls";
import AllTasksControls, { ALL_TASKS_FOLD_STEPS } from "./all/AllTasksControls";
import ProjectsControls, { PROJECTS_FOLD_STEPS } from "./projects/ProjectsControls";
import RetroControls, { RETRO_FOLD_STEPS } from "@/app/tasks/retro/RetroControls";

const STATUS_ICONS: Record<TimelineFilter, ComponentType<{ className?: string }>> = {
  all: Eye,
  working: Clock,
  complete: CheckCircle2,
};

/** Relay fold steps, in the order the bar spends them (TASK-1514): the grid
 *  size and sort drop their words first (TASK-1539), then the filters fold. */
const RELAY_FOLD = { layoutWords: 1, filters: 2, messageBots: 3 } as const;

export interface TasksPageToolbar {
  label: string;
  Controls: ComponentType;
  /** How many fold steps the controls offer the section bar. */
  foldSteps: number;
}

/**
 * The current Tasks page's own options, shown in the section bar after the
 * Tasks tabs (TasksSubNav). Only pages with options have one. Their state
 * lives outside the page (TasksViewContext for the relay, the URL and a store
 * for the board), so the layout can own the bar.
 */
const TOOLBARS: Record<string, TasksPageToolbar> = {
  "/tasks/relay": { label: "Relay options", Controls: RelayViewControls, foldSteps: RELAY_FOLD.messageBots },
  "/tasks/board": { label: "Board options", Controls: BoardViewControls, foldSteps: BOARD_FOLD_STEPS },
  "/tasks/all": { label: "Task list options", Controls: AllTasksControls, foldSteps: ALL_TASKS_FOLD_STEPS },
  "/tasks/projects": { label: "Projects options", Controls: ProjectsControls, foldSteps: PROJECTS_FOLD_STEPS },
  "/tasks/retro": { label: "Retro options", Controls: RetroControls, foldSteps: RETRO_FOLD_STEPS },
};

/** The toolbar for the Tasks page at `pathname`, if it has one. */
export function tasksPageToolbar(pathname: string): TasksPageToolbar | undefined {
  return TOOLBARS[pathname];
}

const SEGMENT_GROUP = "flex shrink-0 items-center gap-0.5 rounded-lg border border-white/6 p-0.5";

function RelayViewControls() {
  const fold = useSectionBarFold();
  const {
    mode, setMode,
    gridDims, setGridDims,
    sort, setSort,
    timelineFilter, setTimelineFilter,
    timeRange, setTimeRange,
  } = useTasksView();

  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <RelayGridControls
        mode={mode}
        onModeChange={setMode}
        gridDims={gridDims}
        onGridDimsChange={setGridDims}
        sort={sort}
        onSortChange={setSort}
        compact={fold >= RELAY_FOLD.layoutWords}
      />

      {fold >= RELAY_FOLD.filters ? (
        // Folded: one labeled Filter menu instead of icon-only segments.
        <RelayFilterMenu
          status={timelineFilter}
          onStatusChange={setTimelineFilter}
          range={timeRange}
          onRangeChange={setTimeRange}
        />
      ) : (
        <>
          <div role="group" aria-label="Status" className={SEGMENT_GROUP}>
            {STATUS_OPTIONS.map(({ value, short, label }) => {
              const active = timelineFilter === value;
              const Icon = STATUS_ICONS[value];
              return (
                <button
                  key={value}
                  type="button"
                  onClick={() => setTimelineFilter(value)}
                  aria-pressed={active}
                  title={label}
                  className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-caption font-medium transition-all ${
                    active
                      ? "bg-white/10 text-white"
                      : "text-white/40 hover:text-white/70"
                  }`}
                >
                  <Icon className="h-2.5 w-2.5" />
                  <span>{short}</span>
                </button>
              );
            })}
          </div>

          <div role="group" aria-label="Time" className={SEGMENT_GROUP}>
            {TIME_OPTIONS.map(({ value, short, label }) => {
              const active = timeRange === value;
              return (
                <button
                  key={value}
                  type="button"
                  onClick={() => setTimeRange(value)}
                  aria-pressed={active}
                  title={label}
                  className={`rounded-md px-1.5 py-0.5 text-caption font-medium tabular-nums transition-all ${
                    active
                      ? "bg-white/10 text-white"
                      : "text-white/35 hover:text-white/60"
                  }`}
                >
                  {short}
                </button>
              );
            })}
          </div>
        </>
      )}

      <MessageBotsButton iconOnly={fold >= RELAY_FOLD.messageBots} />
    </div>
  );
}

/** TASK-1431 S5: one message to several agent bots, via the app action (TASK-1694). */
function MessageBotsButton({ iconOnly }: { iconOnly: boolean }) {
  return (
    <button
      type="button"
      onClick={() => runAppAction("message-bots")}
      title="Message bots"
      aria-label={iconOnly ? "Message bots" : undefined}
      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-white/6 px-2 py-1 text-caption font-medium text-white/60 transition-colors hover:bg-white/[0.06] hover:text-white"
    >
      <Users className="h-3 w-3" />
      {iconOnly ? null : <span>Message bots</span>}
    </button>
  );
}
