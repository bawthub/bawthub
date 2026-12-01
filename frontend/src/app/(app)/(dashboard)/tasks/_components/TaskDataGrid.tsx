"use client";

/**
 * TaskDataGrid — a rich, virtualized, sortable table view of tasks.
 *
 * The visual language is intentionally identical to TaskRow: same status pill
 * palette (STATUS_BADGE_STYLES), the same PriorityBadge / ProjectBadge, and the
 * same bot avatar + derived color palette wiring (useBotColors + getPalette +
 * BotAvatar). It is the "grid" half of the grid/cards toggle on the tasks page;
 * drag-to-reorder lives in the cards view (SortableTaskList), so this grid is a
 * read + sort surface. Rows are virtualized via @tanstack/react-virtual so a
 * project with hundreds of tasks stays smooth.
 */

import { useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, ChevronsUpDown, GitBranch } from "lucide-react";
import type { AgentTask, TaskPriority } from "@/app/tasks/api";
import { useBots } from "@/lib/useBots";
import { useBotColors } from "@/app/chat/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import { BotAvatar } from "@/app/chat/BotAvatar";
import TaskStatusIcon, { taskStatusLabel } from "./TaskStatusIcon";
import { STATUS_BADGE_STYLES, STATUS_ORDER } from "@/app/tasks/taskStatus";
import PriorityBadge from "./PriorityBadge";
import ProjectBadge from "./ProjectBadge";
import HighlightMatch from "./HighlightMatch";
import { useTaskModalStore } from "@/app/tasks/useTaskModalStore";

/* Sort weight — severity order for priority (status order lives in taskStatus.ts). */
const PRIORITY_ORDER: Record<TaskPriority, number> = {
  URGENT: 0, HIGH: 1, MEDIUM: 2, LOW: 3, NONE: 4,
};

type SortKey = "status" | "title" | "project" | "bot" | "priority" | "steps" | "updated";

/* Header + row share one column template so cells stay aligned. The Project
 * column is dropped entirely (not just hidden) when showProject is false so the
 * remaining columns reclaim the space. */
const COLS_WITH_PROJECT =
  "grid-cols-[136px_minmax(200px,1fr)_150px_164px_84px_120px_72px]";
const COLS_NO_PROJECT =
  "grid-cols-[136px_minmax(200px,1fr)_164px_84px_120px_72px]";

function timeAgo(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d`;
  return `${Math.floor(days / 30)}mo`;
}

function stepProgress(task: AgentTask): { done: number; total: number } {
  const steps = task.steps ?? [];
  const done = steps.filter((s) => s.status === "COMPLETED").length;
  return { done, total: steps.length };
}

export interface TaskDataGridProps {
  tasks: AgentTask[];
  searchQuery?: string;
  /** When false, hides the Project column (e.g. inside a single project). */
  showProject?: boolean;
  maxHeightClass?: string;
}

export default function TaskDataGrid({
  tasks,
  searchQuery = "",
  showProject = true,
  maxHeightClass = "max-h-[68vh]",
}: TaskDataGridProps) {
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
        case "priority": cmp = PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority]; break;
        case "title": cmp = a.title.localeCompare(b.title); break;
        case "project": cmp = (a.project?.name ?? "~").localeCompare(b.project?.name ?? "~"); break;
        case "bot": cmp = (a.agentBotId ?? "~").localeCompare(b.agentBotId ?? "~"); break;
        case "steps": {
          const pa = stepProgress(a); const pb = stepProgress(b);
          cmp = (pa.total ? pa.done / pa.total : -1) - (pb.total ? pb.done / pb.total : -1);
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

  function openTask(task: AgentTask) {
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

  const cols = showProject ? COLS_WITH_PROJECT : COLS_NO_PROJECT;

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
      <div className={`grid ${cols} items-center gap-3 border-b border-white/10 bg-white/[0.03] px-3 py-2`}>
        <SortHeader label="Status" k="status" />
        <SortHeader label="Task" k="title" />
        {showProject && <SortHeader label="Project" k="project" />}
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
            const { done, total } = stepProgress(task);
            const pct = total ? Math.round((done / total) * 100) : 0;
            const live = task.status === "IN_PROGRESS";
            return (
              <div
                key={task.id}
                role="row"
                tabIndex={0}
                onClick={() => openTask(task)}
                onKeyDown={(e) => { if (e.key === "Enter") openTask(task); }}
                className={`group absolute left-0 grid ${cols} w-full cursor-pointer items-center gap-3 border-b border-white/[0.04] px-3 text-body outline-none transition-colors hover:bg-white/[0.04] focus-visible:bg-white/[0.05] ${live ? "bg-blue-500/[0.04]" : ""}`}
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
                  {task.dependsOn?.length > 0 && (
                    <span
                      className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-caption text-white/45"
                      title={`Depends on ${task.dependsOn.length} task${task.dependsOn.length === 1 ? "" : "s"}`}
                    >
                      <GitBranch size={9} />
                      {task.dependsOn.length}
                    </span>
                  )}
                </div>

                {/* Project */}
                {showProject && (
                  <div className="min-w-0">
                    {task.project ? (
                      <ProjectBadge name={task.project.name} color={task.project.color} />
                    ) : (
                      <span className="text-caption text-white/20">—</span>
                    )}
                  </div>
                )}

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
                  {timeAgo(task.updatedAt)}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
