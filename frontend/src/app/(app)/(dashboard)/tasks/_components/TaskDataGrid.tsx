"use client";

/**
 * TaskDataGrid — a rich, virtualized, sortable table view of tasks.
 *
 * The visual language is intentionally identical to TaskRow: same status pill
 * palette (STATUS_BADGE_STYLES), the same PriorityBadge, and the
 * same bot avatar + derived color palette wiring (useBotColors + getPalette +
 * BotAvatar). It is the "grid" half of the grid/cards toggle on the tasks page;
 * drag-to-reorder lives in the cards view (SortableTaskList), so this grid is a
 * read + sort surface. Rows are virtualized via @tanstack/react-virtual so a
 * project with hundreds of tasks stays smooth.
 */

import { useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, ChevronsUpDown, GitBranch } from "lucide-react";
import { timeAgo } from "@/lib/dates";
import { priorityOrder } from "@/lib/taskStatuses";
import type { AllTasksRow } from "./useTasksGrid";
import { useBots } from "@/lib/useBots";
import { useContainerMinWidth } from "@/app/chat/useContainerMinWidth";
import { useBotColors } from "@/lib/bots/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import TaskStatusIcon, { taskStatusLabel } from "./TaskStatusIcon";
import { STATUS_BADGE_STYLES, STATUS_ORDER } from "@/app/tasks/taskStatus";
import { TaskLabels } from "@/app/tasks/TaskLabels";
import PriorityBadge from "./PriorityBadge";
import AllTasksMobileList from "./AllTasksMobileList";
import HighlightMatch from "./HighlightMatch";
import { useTaskModalStore } from "@/lib/useTaskModalStore";

type SortKey = "status" | "title" | "bot" | "priority" | "steps" | "updated";

/* Header + row share one column template so cells stay aligned. The widths are
 * fixed: a minmax() column would grow to its maximum before the title's 1fr got
 * anything. Sizes here are the grid's own, about 80px less than its page pane. */
const COLS =
  "grid-cols-[112px_minmax(180px,1fr)_110px_72px_94px_72px] @[55rem]:grid-cols-[136px_minmax(180px,1fr)_164px_84px_120px_72px]";
/** Narrower than this the table would scroll or clip, so the phone list shows instead. */
const TABLE_MIN_WIDTH = 750;

export interface TaskDataGridProps {
  tasks: AllTasksRow[];
  searchQuery?: string;
  maxHeightClass?: string;
}

/** The table, or the phone list where its columns don't fit. */
export default function TaskDataGrid({ tasks, searchQuery = "", maxHeightClass = "max-h-[68vh]" }: TaskDataGridProps) {
  const [containerRef, table] = useContainerMinWidth<HTMLDivElement>(TABLE_MIN_WIDTH);
  const openTask = useTaskModalStore((s) => s.openTask);
  const { bots } = useBots();
  const colorMap = useBotColors();
  return (
    <div ref={containerRef} className="@container">
      {table
        ? <TaskTable tasks={tasks} searchQuery={searchQuery} maxHeightClass={maxHeightClass} />
        : <AllTasksMobileList rows={tasks} bots={bots} colorMap={colorMap} loading={false} onOpenTask={openTask} showProject={false} />}
    </div>
  );
}

function TaskTable({
  tasks,
  searchQuery,
  maxHeightClass,
}: Required<TaskDataGridProps>) {
  const openTaskModal = useTaskModalStore((s) => s.openTask);
  const { bots } = useBots();
  const colorMap = useBotColors();
  const [sortKey, setSortKey] = useState<SortKey>("status");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  const botBySlug = useMemo(() => {
    const m = new Map<string, (typeof bots)[number]>();
    for (const b of bots) m.set(b.slug, b);
    return m;
  }, [bots]);

  const sorted = useMemo(() => {
    const arr = [...tasks];
    const dir = sortDir === "asc" ? 1 : -1;
    arr.sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case "status": cmp = STATUS_ORDER[a.status] - STATUS_ORDER[b.status]; break;
        case "priority": cmp = priorityOrder(a.priority) - priorityOrder(b.priority); break;
        case "title": cmp = a.title.localeCompare(b.title); break;
        case "bot": cmp = (a.agentBotId ?? "~").localeCompare(b.agentBotId ?? "~"); break;
        case "steps": {
          cmp = (a.stepsTotal ? a.stepsDone / a.stepsTotal : -1) - (b.stepsTotal ? b.stepsDone / b.stepsTotal : -1);
          break;
        }
        case "updated": cmp = new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime(); break;
      }
      if (cmp === 0) cmp = new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
      return cmp * dir;
    });
    return arr;
  }, [tasks, sortKey, sortDir]);

  const scrollRef = useRef<HTMLDivElement>(null);
  // TanStack Virtual owns mutable instance methods; React Compiler intentionally skips this component.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: sorted.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 46,
    overscan: 12,
  });

  function toggleSort(key: SortKey) {
    if (key === sortKey) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      // Status/priority/updated read best newest/most-urgent first.
      setSortDir(key === "updated" ? "desc" : "asc");
    }
  }

  function openTask(task: AllTasksRow) {
    openTaskModal(task.id);
  }

  const SortHeader = ({ label, k, className = "" }: { label: string; k: SortKey; className?: string }) => {
    const active = sortKey === k;
    const Icon = active ? (sortDir === "asc" ? ArrowUp : ArrowDown) : ChevronsUpDown;
    return (
      <button
        type="button"
        onClick={() => toggleSort(k)}
        className={`group inline-flex items-center gap-1 text-caption font-semibold uppercase tracking-wider transition-colors ${active ? "text-white/70" : "text-white/35 hover:text-white/55"} ${className}`}
      >
        {label}
        <Icon size={11} className={active ? "opacity-90" : "opacity-0 group-hover:opacity-60"} />
      </button>
    );
  };

  if (tasks.length === 0) {
    return (
      <div className="rounded-2xl border border-white/10 bg-white/[0.02] px-4 py-10 text-center text-body text-white/40">
        No tasks here yet.
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-2xl border border-white/10 bg-slate-900/40 shadow-2xl">
      {/* Header */}
      <div className={`grid ${COLS} items-center gap-3 border-b border-white/10 bg-white/[0.03] px-3 py-2`}>
        <SortHeader label="Status" k="status" />
        <SortHeader label="Task" k="title" />
        <SortHeader label="Assigned" k="bot" />
        <SortHeader label="Priority" k="priority" />
        <SortHeader label="Steps" k="steps" />
        <SortHeader label="Updated" k="updated" className="justify-self-end" />
      </div>

      {/* Virtualized body */}
      <div ref={scrollRef} className={`${maxHeightClass} overflow-y-auto overflow-x-hidden`}>
        <div className="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
          {virtualizer.getVirtualItems().map((vi) => {
            const task = sorted[vi.index];
            const bot = task.agentBotId ? botBySlug.get(task.agentBotId) : undefined;
            const palette = bot ? getPalette(colorMap, bot.color) : null;
            const { stepsDone: done, stepsTotal: total } = task;
            const pct = total ? Math.round((done / total) * 100) : 0;
            const live = task.status === "IN_PROGRESS";
            return (
              <div
                key={task.id}
                role="row"
                tabIndex={0}
                onClick={() => openTask(task)}
                onKeyDown={(e) => { if (e.key === "Enter") openTask(task); }}
                className={`group absolute left-0 grid ${COLS} w-full cursor-pointer items-center gap-3 border-b border-white/[0.04] px-3 text-body outline-none transition-colors hover:bg-white/[0.04] focus-visible:bg-white/[0.05] ${live ? "bg-blue-500/[0.04]" : ""}`}
                style={{ height: `${vi.size}px`, transform: `translateY(${vi.start}px)` }}
              >
                {/* Status */}
                <div className="min-w-0">
                  <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-caption font-medium ${STATUS_BADGE_STYLES[task.status]}`}>
                    <TaskStatusIcon status={task.status} size={11} />
                    <span className="truncate">{taskStatusLabel(task.status)}</span>
                  </span>
                </div>

                {/* Task: shortId + title (+ deps) */}
                <div className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0 font-mono text-caption text-white/30">{task.shortId}</span>
                  <span className="truncate text-white/90">
                    <HighlightMatch text={task.title} query={searchQuery} />
                  </span>
                  <TaskLabels labels={task.labels} max={2} oneLine className="max-w-1/2 shrink-0" />
                  {task.dependsOnIds.length > 0 && (
                    <span
                      className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-caption text-white/45"
                      title={`Depends on ${task.dependsOnIds.length} task${task.dependsOnIds.length === 1 ? "" : "s"}`}
                    >
                      <GitBranch size={9} />
                      {task.dependsOnIds.length}
                    </span>
                  )}
                </div>

                {/* Assigned bot */}
                <div className="flex min-w-0 items-center gap-1.5">
                  {bot ? (
                    <>
                      <span className="relative shrink-0">
                        <BotAvatar avatar={bot.avatar} palette={palette} size="xs" />
                        {live && (
                          <span className="absolute -right-0.5 -top-0.5 flex h-2 w-2">
                            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-blue-400 opacity-75" />
                            <span className="relative inline-flex h-2 w-2 rounded-full bg-blue-400" />
                          </span>
                        )}
                      </span>
                      <span className="truncate text-caption text-white/55">{bot.name}</span>
                    </>
                  ) : (
                    <span className="text-caption text-white/20">Unassigned</span>
                  )}
                </div>

                {/* Priority */}
                <div className="min-w-0">
                  {task.priority === "NONE" ? (
                    <span className="text-caption text-white/20">—</span>
                  ) : (
                    <PriorityBadge priority={task.priority} />
                  )}
                </div>

                {/* Steps progress */}
                <div className="min-w-0">
                  {total > 0 ? (
                    <div className="flex items-center gap-1.5" title={`${done}/${total} steps`}>
                      <div className="h-1.5 w-12 overflow-hidden rounded-full bg-white/10">
                        <div
                          className={`h-full rounded-full ${pct === 100 ? "bg-emerald-400/80" : "bg-blue-400/70"}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <span className="font-mono text-caption text-white/40">{done}/{total}</span>
                    </div>
                  ) : (
                    <span className="text-caption text-white/20">—</span>
                  )}
                </div>

                {/* Updated */}
                <div className="justify-self-end whitespace-nowrap font-mono text-caption text-white/35">
                  {timeAgo(task.updatedAt, undefined, { short: true })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
