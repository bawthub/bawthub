"use client";

import { TaskLabels } from "@/app/tasks/TaskLabels";
import { TaskTag } from "@/app/tasks/TaskTag";
import { useMemo, useState } from "react";
import { ChevronRight, ListChecks } from "lucide-react";
import { PRIORITY_META } from "@/app/tasks/taskPriority";
import { STATUS_BADGE_STYLES, STATUS_ORDER } from "@/app/tasks/taskStatus";
import { BotChip } from "@/lib/bots/BotChip";
import { getPalette } from "@/lib/botColorUtils";
import type { useBotColors } from "@/lib/bots/useBotColors";
import type { BotRecord } from "@/lib/useBots";
import { Button, Select } from "@/lib/ui";
import TaskStatusIcon, { taskStatusLabel } from "./TaskStatusIcon";
import type { AllTasksRow } from "./useTasksGrid";
import { useDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";

type MobileSort = "updated" | "task" | "priority" | "status" | "title";

const MOBILE_SORT_OPTIONS = [
  { value: "updated", label: "Recently updated" },
  { value: "task", label: "Newest task ID" },
  { value: "priority", label: "Highest priority" },
  { value: "status", label: "Status" },
  { value: "title", label: "Title A–Z" },
] satisfies Array<{ value: MobileSort; label: string }>;

/** Saved as JSON (`"task"`), the way this list has always stored it. */
const SORT_FORMAT = {
  read: (raw: string | null): MobileSort => MOBILE_SORT_OPTIONS.find((option) => JSON.stringify(option.value) === raw)?.value ?? "updated",
  write: (sort: MobileSort) => JSON.stringify(sort),
};

interface AllTasksMobileListProps {
  rows: AllTasksRow[];
  bots: BotRecord[];
  colorMap: ReturnType<typeof useBotColors>;
  loading: boolean;
  onOpenTask: (id: string) => void;
  /** Off inside a project, where every card would repeat its name. */
  showProject?: boolean;
}

export default function AllTasksMobileList({
  rows,
  bots,
  colorMap,
  loading,
  onOpenTask,
  showProject = true,
}: AllTasksMobileListProps) {
  const [sort, setSort] = useDevicePreference(DEVICE_PREF_KEYS.taskMobileSort, SORT_FORMAT);
  const [visibleCount, setVisibleCount] = useState(30);
  const botBySlug = useMemo(() => new Map(bots.map((bot) => [bot.slug, bot])), [bots]);
  const sortedRows = useMemo(() => sortRows(rows, sort), [rows, sort]);
  const visibleRows = sortedRows.slice(0, visibleCount);
  const remaining = Math.max(0, sortedRows.length - visibleRows.length);

  if (loading) return <MobileTaskSkeleton />;
  if (sortedRows.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-sky-200/[0.14] bg-[var(--surface-1)] px-4 py-10 text-center">
        <p className="text-body font-semibold text-[var(--text-primary)]">No matching tasks</p>
        <p className="mt-1 text-caption text-[var(--text-secondary)]">Try another status, project, date, or search.</p>
      </div>
    );
  }

  return (
    <section aria-label="Task list" className="@container space-y-2">
      <div className="flex min-h-10 items-center justify-between gap-3">
        <p className="text-caption tabular-nums text-[var(--text-secondary)]">
          {sortedRows.length} matching task{sortedRows.length === 1 ? "" : "s"}
        </p>
        <Select
          value={sort}
          onChange={setSort}
          options={MOBILE_SORT_OPTIONS}
          size="sm"
          align="end"
          className="w-40"
          triggerClassName="min-h-11"
        />
      </div>

      <div className="grid gap-1.5 @[40rem]:grid-cols-2 @[40rem]:gap-2">
        {visibleRows.map((task) => {
          const bot = task.agentBotId ? botBySlug.get(task.agentBotId) : undefined;
          const palette = bot ? getPalette(colorMap, bot.color) : null;
          const hasSteps = task.stepsTotal > 0;
          const stepPercent = hasSteps ? Math.round((task.stepsDone / task.stepsTotal) * 100) : 0;
          return (
            // A click anywhere opens the task; its button (keyboard, screen readers) sits beside the labels, which are buttons too.
            <div
              key={task.id}
              onClick={() => onOpenTask(task.id)}
              className="group relative w-full cursor-pointer rounded-xl border border-sky-200/[0.12] bg-[var(--surface-1)] px-3 py-2.5 text-left transition duration-150 hover:bg-sky-300/[0.065] has-[>button:focus-visible]:ring-2 has-[>button:focus-visible]:ring-[var(--focus-ring)] active:bg-sky-300/[0.09]"
            >
              <button
                type="button"
                aria-label={`${task.shortId}: ${task.title}`}
                onClick={(e) => { e.stopPropagation(); onOpenTask(task.id); }}
                className="sr-only"
              />
              <div className="flex items-center justify-between gap-3 text-caption">
                <TaskTag shortId={task.shortId} />
                <span className="whitespace-nowrap font-mono text-caption text-[var(--text-muted)]" title={new Date(task.updatedAt).toLocaleString()}>
                  {relativeTime(task.updatedAt)}
                </span>
              </div>

              <h2 className="mt-0.5 line-clamp-2 break-words text-body font-semibold leading-5 text-[var(--text-primary)] group-hover:text-sky-50">
                {task.title}
              </h2>

              <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-caption text-white/55">
                <span className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-caption font-medium ${STATUS_BADGE_STYLES[task.status]}`}>
                  <TaskStatusIcon status={task.status} size={11} />
                  {taskStatusLabel(task.status)}
                </span>
                {task.priority !== "NONE" ? <span className={`font-medium ${PRIORITY_META[task.priority].text}`}>{PRIORITY_META[task.priority].label}</span> : null}
                {bot && palette ? <BotChip name={bot.name} avatar={bot.avatar} avatarRender={bot.avatar_render} palette={palette} variant="plain" size="xs" uppercase={false} className="font-normal" /> : <span className="text-white/30">Unassigned</span>}
                {showProject && task.project ? <span className="inline-flex min-w-0 items-center gap-1.5" title={task.project.name}><span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: task.project.color }} /><span className="truncate">{task.project.name}</span></span> : null}
                {hasSteps ? (
                  <span className="inline-flex items-center gap-1" title={`${task.stepsDone}/${task.stepsTotal} steps complete`}>
                    <ListChecks className="h-3.5 w-3.5 text-white/35" />
                    <span>{task.stepsDone}/{task.stepsTotal}</span>
                    <span className="h-1 w-8 overflow-hidden rounded-full bg-white/10" aria-hidden="true">
                      <span className={`block h-full rounded-full ${stepPercent === 100 ? "bg-emerald-400/80" : "bg-sky-400/75"}`} style={{ width: `${stepPercent}%` }} />
                    </span>
                  </span>
                ) : null}
                <span className="ml-auto inline-flex items-center text-white/30 transition group-hover:text-sky-200" aria-hidden="true">
                  <ChevronRight className="h-3.5 w-3.5" />
                </span>
              </div>
              <TaskLabels labels={task.labels} max={3} className="mt-2" />
            </div>
          );
        })}
      </div>

      {remaining > 0 ? (
        <div className="flex flex-col items-center gap-2 pt-2">
          <p className="text-caption tabular-nums text-[var(--text-muted)]">
            Showing {visibleRows.length} of {sortedRows.length}
          </p>
          <Button type="button" variant="secondary" size="lg" onClick={() => setVisibleCount((count) => count + 30)} className="min-h-11 w-full">
            Show 30 more <span className="text-white/35">({remaining} left)</span>
          </Button>
        </div>
      ) : null}
    </section>
  );
}

export function sortRows(rows: AllTasksRow[], sort: MobileSort): AllTasksRow[] {
  return [...rows].sort((a, b) => {
    switch (sort) {
      case "task":
        return taskNumber(b.shortId) - taskNumber(a.shortId);
      case "priority":
        return PRIORITY_META[a.priority].order - PRIORITY_META[b.priority].order
          || new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
      case "status":
        return STATUS_ORDER[a.status] - STATUS_ORDER[b.status]
          || new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
      case "title":
        return a.title.localeCompare(b.title);
      case "updated":
      default:
        return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    }
  });
}

function taskNumber(shortId: string): number {
  return Number(shortId.replace(/\D/g, "")) || 0;
}

function relativeTime(value: string): string {
  const elapsed = Date.now() - new Date(value).getTime();
  const minutes = Math.max(0, Math.floor(elapsed / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  return months < 12 ? `${months}mo ago` : `${Math.floor(months / 12)}y ago`;
}

function MobileTaskSkeleton() {
  return (
    <div className="space-y-3" aria-label="Loading tasks">
      <div className="ml-auto h-11 w-40 animate-pulse rounded-xl bg-white/[0.06]" />
      {[0, 1, 2, 3].map((item) => (
        <div key={item} className="rounded-2xl border border-sky-200/[0.08] bg-[var(--surface-1)] p-4">
          <div className="flex justify-between"><span className="h-3 w-16 animate-pulse rounded bg-white/[0.07]" /><span className="h-3 w-12 animate-pulse rounded bg-white/[0.05]" /></div>
          <div className="mt-3 h-5 w-4/5 animate-pulse rounded bg-white/[0.08]" />
          <div className="mt-3 flex gap-2"><span className="h-7 w-20 animate-pulse rounded-full bg-white/[0.06]" /><span className="h-7 w-14 animate-pulse rounded-full bg-white/[0.05]" /></div>
          <div className="mt-3 h-10 animate-pulse border-t border-white/[0.05] pt-3"><span className="block h-4 w-32 rounded bg-white/[0.05]" /></div>
        </div>
      ))}
    </div>
  );
}
