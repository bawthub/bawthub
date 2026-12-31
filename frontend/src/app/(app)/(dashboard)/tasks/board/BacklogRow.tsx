"use client";

// TASK-1401: one Backlog task as a compact row, about a quarter of a board
// card's height, so the drawer reads as a list to pick focus from: ID and a
// two-line title, then priority, project and age, with a one-click Focus
// (TaskFocusQuick) at the end. A click opens the task; the row still drags
// (BoardDraggable) into the focus order.

import { TaskLabels } from "@/app/tasks/TaskLabels";
import { TaskTag } from "@/app/tasks/TaskTag";
import { BACKLOG_SORTS, type BacklogSort } from "./backlogSort";
import TaskFocusQuick from "../_components/TaskFocusQuick";
import { ageLabel } from "../_components/useTimelineData";
import type { AllTasksRow } from "../_components/useTasksGrid";

export function BacklogRow({ task, now, onOpen }: { task: AllTasksRow; now: number; onOpen: (id: string) => void }) {
  const created = Date.parse(task.createdAt);
  const priority = task.priority && task.priority !== "NONE" ? task.priority : null;
  return (
    <div
      onClick={() => onOpen(task.id)}
      data-backlog-row=""
      className="group relative flex shrink-0 cursor-pointer items-start gap-2 rounded-lg border border-white/[0.06] bg-white/[0.025] px-2.5 py-1.5 transition-colors hover:bg-white/[0.06] has-[>button:focus-visible]:outline-2 has-[>button:focus-visible]:outline-offset-1 has-[>button:focus-visible]:outline-white/60"
    >
      <button
        type="button"
        aria-label={`${task.shortId}: ${task.title}`}
        onClick={(e) => { e.stopPropagation(); onOpen(task.id); }}
        className="sr-only"
      />
      <div className="min-w-0 flex-1">
        <p className="line-clamp-2 break-words text-label leading-5 text-white/85">
          <TaskTag shortId={task.shortId} className="mr-1.5 align-[1px]" />
          {task.title}
        </p>
        <div className="mt-1 flex min-w-0 items-center gap-1.5 text-caption text-white/45">
          {priority && (
            <span className="shrink-0 rounded border border-white/15 px-1 font-mono uppercase tracking-wider text-white/65">
              {priority}
            </span>
          )}
          {task.project && (
            <span className="min-w-0 truncate" style={{ color: task.project.color }}>
              {task.project.name}
            </span>
          )}
          {Number.isFinite(created) && (
            <span className="ml-auto shrink-0 tabular-nums" title={`Created ${new Date(created).toLocaleString()}`}>
              {ageLabel(created, now)}
            </span>
          )}
        </div>
        <TaskLabels labels={task.labels} max={3} className="mt-1" />
      </div>
      <TaskFocusQuick task={task} className="mt-0.5" />
    </div>
  );
}

/** The open Backlog's sort, a row of small toggles under its header. */
export function BacklogSortBar({ value, onChange }: { value: BacklogSort; onChange: (sort: BacklogSort) => void }) {
  return (
    <div role="radiogroup" aria-label="Sort backlog" className="flex shrink-0 items-center gap-1 overflow-x-auto px-2 pb-2">
      <span className="mr-0.5 shrink-0 text-caption text-white/40">Sort</span>
      {BACKLOG_SORTS.map((s) => (
        <button
          key={s.id}
          type="button"
          role="radio"
          aria-checked={value === s.id}
          onClick={() => onChange(s.id)}
          className={`touch-hit shrink-0 rounded-md px-2 py-0.5 text-caption transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 ${
            value === s.id ? "bg-white/[0.1] text-white/90" : "text-white/50 hover:text-white/80"
          }`}
        >
          {s.label}
        </button>
      ))}
    </div>
  );
}
