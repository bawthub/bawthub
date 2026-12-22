"use client";

// Projects options in the Tasks section bar, after the Tasks tabs (TASK-2010):
// the agent bot strip, Open / Closed / All, search, Grid / Cards, Manual /
// Recent, the pending-review count, Refresh and New project.

import { useCallback, useMemo, useRef, useState, type ComponentType } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, Eye, GripVertical, LayoutGrid, Plus, RefreshCw, Table2 } from "lucide-react";
import AnchoredPopover from "@/app/AnchoredPopover";
import { TaskTag } from "@/app/tasks/TaskTag";
import { useTaskModalStore } from "@/app/tasks/useTaskModalStore";
import type { AgentTask } from "@/app/tasks/api";
import { CONTROL, SearchControl, toolButton } from "../board/BoardViewControls";
import BotStatusStrip from "./BotStatusStrip";
import {
  PROJECTS_QUERY,
  STATUS_FILTERS,
  UNASSIGNED_QUERY,
  useProjectsView,
  type TaskSortMode,
  type TaskViewMode,
} from "./projectsView";

const SEGMENTS = "flex shrink-0 items-center gap-0.5 rounded-lg border border-white/[0.08] bg-white/[0.03] p-0.5";
const segment = (on: boolean) =>
  `touch-hit inline-flex h-7 items-center gap-1 rounded-md px-2 text-caption transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 ${
    on ? "bg-white/10 text-white/90" : "text-white/55 hover:text-white/85"
  }`;

interface Option<T> { value: T; label: string; Icon?: ComponentType<{ className?: string }> }

function Segments<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: Option<T>[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className={SEGMENTS}>
      {options.map(({ value: v, label: text, Icon }) => (
        <button
          key={v}
          type="button"
          aria-pressed={value === v}
          title={text}
          onClick={() => onChange(v)}
          className={segment(value === v)}
        >
          {Icon ? <Icon className="h-3 w-3" aria-hidden /> : null}
          {text}
        </button>
      ))}
    </div>
  );
}

const VIEW_OPTIONS: Option<TaskViewMode>[] = [
  { value: "grid", label: "Grid", Icon: Table2 },
  { value: "cards", label: "Cards", Icon: LayoutGrid },
];
const SORT_OPTIONS: Option<TaskSortMode>[] = [
  { value: "manual", label: "Manual", Icon: GripVertical },
  { value: "recent", label: "Recent", Icon: Clock },
];

type ReviewItem = AgentTask & { projectName: string | null; projectColor: string | null };

/** Tasks waiting in REVIEW; picking one shows all statuses and opens it. */
function ReviewMenu({ items }: { items: ReviewItem[] }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const setStatus = useProjectsView((s) => s.setStatus);
  const openTask = useTaskModalStore((s) => s.openTask);
  if (items.length === 0) return null;
  return (
    <>
      <button
        ref={trigger}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${items.length} pending review`}
        title="Pending review"
        className="touch-hit inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-amber-400/30 bg-amber-500/10 px-2 text-caption font-medium text-amber-300 transition hover:bg-amber-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
      >
        <Eye className="h-3.5 w-3.5" aria-hidden />
        <span className="tabular-nums">{items.length}</span>
      </button>
      <AnchoredPopover open={open} onClose={close} anchorRef={trigger} align="right" offset={6} className="floating-glass-surface z-[220] w-72 overflow-hidden rounded-xl border sm:w-80">
        <div role="dialog" aria-label="Pending review">
          <div className="border-b border-white/8 px-3 py-2 text-caption font-semibold uppercase tracking-wider text-amber-300/70">
            Pending review ({items.length})
          </div>
          <div className="max-h-64 overflow-y-auto">
            {items.map((task) => (
              <button
                key={task.id}
                type="button"
                onClick={() => {
                  close();
                  setStatus("all");
                  openTask(task.id);
                }}
                className="flex w-full flex-col gap-1 border-b border-white/5 px-3 py-2.5 text-left transition last:border-b-0 hover:bg-white/[0.06]"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <TaskTag shortId={task.shortId} />
                  {task.projectName ? (
                    <span
                      className="truncate rounded-md border px-1.5 py-0.5 text-caption font-medium"
                      style={{
                        borderColor: `${task.projectColor}30`,
                        backgroundColor: `${task.projectColor}15`,
                        color: `${task.projectColor}cc`,
                      }}
                    >
                      {task.projectName}
                    </span>
                  ) : null}
                </span>
                <span className="truncate text-caption text-white/75">{task.title}</span>
              </button>
            ))}
          </div>
        </div>
      </AnchoredPopover>
    </>
  );
}

export default function ProjectsControls() {
  const queryClient = useQueryClient();
  const view = useProjectsView();
  const [refreshing, setRefreshing] = useState(false);
  const { data: projects = [] } = useQuery(PROJECTS_QUERY);
  const { data: unassigned } = useQuery(UNASSIGNED_QUERY);

  const reviewItems = useMemo(() => {
    const items: ReviewItem[] = [];
    for (const p of projects) {
      for (const t of p.tasks ?? []) {
        if (t.status === "REVIEW") items.push({ ...t, projectName: p.name, projectColor: p.color });
      }
    }
    for (const t of unassigned?.tasks ?? []) {
      if (t.status === "REVIEW") items.push({ ...t, projectName: null, projectColor: null });
    }
    return items;
  }, [projects, unassigned]);

  const refresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([
        queryClient.refetchQueries({ queryKey: PROJECTS_QUERY.queryKey }),
        queryClient.refetchQueries({ queryKey: UNASSIGNED_QUERY.queryKey }),
      ]);
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <>
      <BotStatusStrip projects={projects} />
      <Segments label="Task status" options={STATUS_FILTERS} value={view.status} onChange={view.pickStatus} />
      {/* SearchControl owns its draft text; a page-side clear remounts it so the box empties too. */}
      <SearchControl key={view.clearCount} query={view.query} setQuery={view.setQuery} />
      <Segments label="Task layout" options={VIEW_OPTIONS} value={view.view} onChange={view.setView} />
      <Segments label="Task order" options={SORT_OPTIONS} value={view.sort} onChange={view.setSort} />
      <ReviewMenu items={reviewItems} />
      <button
        type="button"
        onClick={refresh}
        disabled={refreshing}
        aria-label="Refresh"
        title="Refresh data"
        className={`${toolButton(false)} w-8 px-0 disabled:opacity-40`}
      >
        <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} aria-hidden />
      </button>
      <button
        type="button"
        onClick={() => view.setCreateProjectOpen(true)}
        title="New project"
        className={`${CONTROL} inline-flex items-center justify-center gap-1.5 border-violet-400/30 bg-violet-500/15 font-medium text-violet-200 hover:bg-violet-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 px-2.5`}
      >
        <Plus className="h-3.5 w-3.5" aria-hidden />
        New project
      </button>
    </>
  );
}
