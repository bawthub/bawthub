"use client";

import { useState, useCallback, useEffect, useEffectEvent, useMemo, useRef } from "react";
import {
  ChevronDown,
  ChevronRight,
  ImageIcon,
  Copy,
  Check,
  Loader2,
  GripVertical,
  Link,
} from "lucide-react";
import { useTaskModalStore } from "@/lib/useTaskModalStore";
import { useQuery } from "@tanstack/react-query";
import { PROJECT_LIST_QUERY, type TaskStatus, type TaskPriority } from "@/app/tasks/api";
import { useTaskMutation, type TaskEdit } from "@/app/tasks/taskEdits";
import { Select } from "@/lib/ui";
import type { SelectOption } from "@/lib/ui";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { useBotBySlug } from "@/lib/useBots";
import { useBotColors } from "@/lib/bots/useBotColors";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import { getPalette } from "@/lib/botColorUtils";
import { taskStatusLabel } from "./TaskStatusIcon";
import { STATUS_BADGE_STYLES, PICKABLE_STATUSES } from "@/app/tasks/taskStatus";
import { BlockedReason, useBlockedStatusChange, type StatusChange } from "./BlockedReasonDialog";
import { PRIORITY_OPTIONS } from "@/app/tasks/taskPriority";
import PriorityBadge from "./PriorityBadge";
import { useMutationFlash } from "./useMutationFlash";
import { useTaskCopyActions } from "./useTaskCopyActions";
import type { ProjectTask } from "../projects/projectsView";
import HighlightMatch from "./HighlightMatch";
import TaskDetailView from "./TaskDetailView";
import { TaskLoadError, useTaskLoad } from "./TaskLoad";
import { rowHeaderToggles } from "./rowHeaderKey";
import { notifyRequestFailure } from "@/lib/notifications/notifyRequestFailure";
import { timeAgo } from "@/lib/dates";

export const TASK_DRAG_TYPE = "application/x-agent-task";

const STATUS_OPTIONS: SelectOption<TaskStatus>[] = PICKABLE_STATUSES.map((s) => ({ value: s, label: taskStatusLabel(s) }));

function StatusBadge({ status }: { status: TaskStatus }) {
  return (
    <span className={`shrink-0 inline-flex items-center rounded-full border px-2 py-0.5 text-caption font-medium ${STATUS_BADGE_STYLES[status]}`}>
      {taskStatusLabel(status)}
    </span>
  );
}

/* ─── Inline status picker (custom trigger shows badge) ──────────── */
function StatusPicker({
  status,
  onChange,
  disabled,
}: {
  status: TaskStatus;
  onChange: (s: TaskStatus) => void;
  disabled?: boolean;
}) {
  return (
    <Select<TaskStatus>
      value={status}
      onChange={onChange}
      options={STATUS_OPTIONS}
      disabled={disabled}
      size="sm"
      className="shrink-0"
      triggerClassName="disabled:cursor-not-allowed disabled:opacity-50"
      renderTrigger={() => <StatusBadge status={status} />}
    />
  );
}

/* ─── Inline priority picker (custom trigger shows badge) ────────── */
function PriorityPicker({
  priority,
  onChange,
  disabled,
}: {
  priority: TaskPriority;
  onChange: (p: TaskPriority) => void;
  disabled?: boolean;
}) {
  return (
    <Select<TaskPriority>
      value={priority}
      onChange={onChange}
      options={PRIORITY_OPTIONS}
      disabled={disabled}
      size="sm"
      className="shrink-0"
      triggerClassName="disabled:cursor-not-allowed disabled:opacity-50"
      renderTrigger={() => (
        <>
          <PriorityBadge priority={priority} />
          {priority === "NONE" && (
            <span className="inline-flex items-center rounded-full border border-white/10 bg-white/[0.03] px-2 py-0.5 text-caption font-medium text-white/40">
              —
            </span>
          )}
        </>
      )}
    />
  );
}

/* ─── Project combobox (filterable popup) ────────────────── */
function ProjectCombobox({
  projectId,
  project,
  onChange,
  disabled,
  variant = "badge",
}: {
  projectId: string | null;
  project: ProjectTask["project"];
  onChange: (projectId: string | null) => void;
  disabled?: boolean;
  variant?: "badge" | "select";
}) {
  const { data: projects } = useQuery(PROJECT_LIST_QUERY);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlightIdx, setHighlightIdx] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const filtered = useMemo(() => {
    const noProjectOption = { id: "", name: "No project", color: "#666" } as const;
    const all = projects ?? [];
    if (!query.trim()) return [noProjectOption, ...all];
    const q = query.toLowerCase();
    const matched = all.filter((p) => p.name.toLowerCase().includes(q));
    return [noProjectOption, ...matched];
  }, [projects, query]);

  // Reset highlight when query / open state changes — done during render
  // so we don't trigger react-hooks/set-state-in-effect.
  const [prevQuery, setPrevQuery] = useState(query);
  if (prevQuery !== query) {
    setPrevQuery(query);
    setHighlightIdx(0);
  }
  const [prevOpenForReset, setPrevOpenForReset] = useState(open);
  if (prevOpenForReset !== open) {
    setPrevOpenForReset(open);
    if (open) {
      setQuery("");
      setHighlightIdx(0);
    }
  }
  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function handleClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [open]);

  const select = useCallback((id: string) => {
    onChange(id || null);
    setOpen(false);
  }, [onChange]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightIdx((i) => Math.min(i + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightIdx((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (filtered[highlightIdx]) select(filtered[highlightIdx].id);
    }
  }, [filtered, highlightIdx, select]);
  useOverlayEscape(open, () => setOpen(false));

  const trigger = variant === "badge" ? (
    project ? (
      <button
        type="button"
        disabled={disabled}
        onClick={(e) => { e.stopPropagation(); setOpen(!open); }}
        className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-caption font-medium text-white/70 hover:border-white/20 transition cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
      >
        <span className="inline-block h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: project.color }} />
        <span className="truncate max-w-[8rem]">{project.name}</span>
      </button>
    ) : (
      <button
        type="button"
        disabled={disabled}
        onClick={(e) => { e.stopPropagation(); setOpen(!open); }}
        className="inline-flex items-center rounded-full border border-dashed border-white/15 bg-white/[0.02] px-2 py-0.5 text-caption font-medium text-white/30 hover:border-white/25 hover:text-white/50 transition cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
      >
        No project
      </button>
    )
  ) : (
    <button
      type="button"
      disabled={disabled}
        onClick={(e) => { e.stopPropagation(); setOpen(!open); }}
      className="max-w-[10rem] truncate rounded-lg border border-white/15 bg-white/[0.06] px-2.5 py-1.5 text-caption text-white hover:border-white/25 transition cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 text-left"
    >
      {project ? project.name : "No project"}
    </button>
  );

  return (
    <div className="relative shrink-0" ref={containerRef}>
      {trigger}
      {open && (
        <div
          className="absolute left-0 top-full z-50 mt-1 w-56 rounded-xl border border-white/15 bg-slate-900/95 backdrop-blur shadow-2xl overflow-hidden"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="p-2">
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Filter projects..."
              className="w-full rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-caption text-white/90 placeholder:text-white/25 focus:border-white/25 focus:outline-none"
            />
          </div>
          <div className="max-h-48 overflow-y-auto px-1 pb-1">
            {filtered.map((p, i) => (
              <button
                key={p.id || "__none__"}
                type="button"
                onClick={() => select(p.id)}
                onMouseEnter={() => setHighlightIdx(i)}
                className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-caption text-left transition ${
                  i === highlightIdx ? "bg-white/[0.08] text-white" : "text-white/60 hover:bg-white/[0.04]"
                } ${p.id === (projectId ?? "") ? "text-white/90" : ""}`}
              >
                {p.id ? (
                  <span className="inline-block h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: p.color }} />
                ) : (
                  <span className="inline-block h-2 w-2 rounded-full shrink-0 border border-dashed border-white/25" />
                )}
                <span className="truncate">{p.name}</span>
                {p.id === (projectId ?? "") && (
                  <Check className="ml-auto h-3 w-3 shrink-0 text-white/50" />
                )}
              </button>
            ))}
            {filtered.length === 0 && (
              <p className="px-2.5 py-2 text-caption text-white/25 italic">No matches</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/* ─── Main component ────────────────────────────────────── */
export default function TaskRow({
  task: t,
  targetTaskId,
  onTargetReached,
  searchQuery,
  onOpenAppContextMenu,
  onExpandChange,
  dependencyWarning,
}: {
  task: ProjectTask;
  targetTaskId?: string | null;
  onTargetReached?: () => void;
  searchQuery?: string;
  onOpenAppContextMenu?: (task: ProjectTask, position: { x: number; y: number }) => void;
  onExpandChange?: (expanded: boolean) => void;
  dependencyWarning?: boolean;
}) {
  const isTarget = t.id === targetTaskId;
  const openTaskModal = useTaskModalStore((s) => s.openTask);
  const [expanded, setExpanded] = useState(isTarget);
  // The row holds counts and excerpts; the expanded view reads the whole task,
  // under the popup's key, so edits and task_changed keep it current the same way.
  // A task found missing can't be changed from its row either.
  const { load: fullLoad, task: fullTask, missing } = useTaskLoad(t.id, expanded);
  // Every row can be dragged to another project (useTaskDrop). Not while open, where a drag selects text.
  const draggable = !expanded && !missing;

  // Notify parent of expand/collapse changes. useEffectEvent captures the
  // latest onExpandChange without forcing it into the dep array.
  const notifyExpandChange = useEffectEvent(() => onExpandChange?.(expanded));
  useEffect(() => {
    notifyExpandChange();
  }, [expanded]);
  const [highlight, setHighlight] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const hasDependencies = t.dependsOn.length > 0;
  const dependenciesResolved = hasDependencies && t.dependsOn.every((dep) => dep.status === "COMPLETED");

  const { flashing, flash } = useMutationFlash();

  // Bot avatar for the row header
  const colorMap = useBotColors();
  const { bot: assignedBot } = useBotBySlug(t.agentBotId);
  const assignedPalette = assignedBot ? getPalette(colorMap, assignedBot.color) : null;

  // Auto-expand, scroll, and highlight when this is the deep-link target.
  // Expand-on-mount setState is queued via queueMicrotask so it lives in a
  // callback (satisfies react-hooks/set-state-in-effect).
  useEffect(() => {
    if (!isTarget) return;
    queueMicrotask(() => setExpanded(true));
    let frame = 0;
    let nestedFrame = 0;
    let clearHighlightTimer: ReturnType<typeof setTimeout> | null = null;

    frame = requestAnimationFrame(() => {
      nestedFrame = requestAnimationFrame(() => {
        rowRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
        setHighlight(true);
        clearHighlightTimer = setTimeout(() => {
          setHighlight(false);
          onTargetReached?.();
        }, 1500);
      });
    });

    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(nestedFrame);
      if (clearHighlightTimer) clearTimeout(clearHighlightTimer);
      setHighlight(false);
    };
  }, [isTarget, onTargetReached]);


  const { copied, linkCopied, handleCopy, handleCopyLink } = useTaskCopyActions(t, fullTask);

  // Status changes report their rejection through useBlockedStatusChange.
  const edit = useTaskMutation((change, _message, error) => {
    if (change.status === undefined) notifyRequestFailure(error, "The task service rejected the change.", { source: "Tasks" });
  });
  const { mutateAsync: saveEdit } = edit;
  /** Resolves to the server's error message, or null once saved. */
  const patchTask = useCallback((data: Omit<TaskEdit, "id">): Promise<string | null> => {
    // A Blocked or Waiting reason can still be on screen when the task goes missing.
    if (missing) return Promise.resolve("This task can’t be found.");
    flash();
    return saveEdit({ ...data, id: t.id }).then(() => null, (err: Error) => err.message || "The task service rejected the change.");
  }, [t.id, missing, flash, saveEdit]);

  const handleDragStart = useCallback((e: React.DragEvent) => {
    e.dataTransfer.setData(TASK_DRAG_TYPE, JSON.stringify({ taskId: t.id, sourceProjectId: t.projectId }));
    e.dataTransfer.effectAllowed = "move";
    if (e.currentTarget instanceof HTMLElement) e.currentTarget.style.opacity = "0.4";
  }, [t.id, t.projectId]);

  const handleDragEnd = useCallback((e: React.DragEvent) => {
    if (e.currentTarget instanceof HTMLElement) e.currentTarget.style.opacity = "1";
  }, []);

  const applyStatus = useCallback((change: StatusChange) => patchTask(change), [patchTask]);
  const statusChange = useBlockedStatusChange(t.shortId, applyStatus);

  const handleContextMenu = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!onOpenAppContextMenu || missing) return;
    e.preventDefault();
    e.stopPropagation();
    onOpenAppContextMenu(t, { x: e.clientX, y: e.clientY });
  }, [onOpenAppContextMenu, missing, t]);

  const taskSearchMatch = Boolean(searchQuery?.trim()) && (
    t.textMatch ||
    t.title.toLowerCase().includes((searchQuery ?? "").toLowerCase()) ||
    t.shortId.toLowerCase().includes((searchQuery ?? "").toLowerCase()) ||
    t.description?.toLowerCase().includes((searchQuery ?? "").toLowerCase()) ||
    t.outcome?.toLowerCase().includes((searchQuery ?? "").toLowerCase()) ||
    t.status.toLowerCase().includes((searchQuery ?? "").toLowerCase())
  );

  return (
    <>
    <div
      ref={rowRef}
      className={`group/row rounded-2xl border transition-all overflow-hidden ${
        taskSearchMatch
          ? "border-cyan-400/40 bg-cyan-400/[0.04] ring-1 ring-cyan-400/20"
          : t.status === "BLOCKED"
            ? "border-orange-400/35 bg-orange-500/[0.05] border-l-[3px] border-l-orange-400/70"
          : t.status === "NEEDS_USER"
            ? "border-amber-400/30 bg-amber-500/[0.03] border-l-2 border-l-amber-400/50"
            : expanded
              ? "border-blue-400/30 bg-blue-500/[0.04] border-l-[3px] border-l-blue-400/65 shadow-[0_8px_24px_-12px_rgba(59,130,246,0.35)]"
              : "border-white/10 bg-white/[0.03] hover:border-white/15"
      } ${flashing ? "animate-mutation-flash" : ""} ${highlight ? "animate-task-highlight" : ""} ${draggable ? "cursor-grab active:cursor-grabbing" : ""}`}
      draggable={draggable}
      onDragStart={draggable ? handleDragStart : undefined}
      onDragEnd={draggable ? handleDragEnd : undefined}
      onContextMenu={handleContextMenu}
    >
      {dependencyWarning && (
        <div className="h-[2px] w-full bg-amber-400/70" title="This position puts the task above one of its dependencies" />
      )}

      {/* ── Row header ── */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => setExpanded(!expanded)}
        onKeyDown={(e) => { if (rowHeaderToggles(e)) setExpanded(!expanded); }}
        className="w-full px-2.5 py-2 text-left cursor-pointer select-none sm:px-4 sm:py-3"
      >
        {/* Top row: metadata badges + action icons */}
        <div className="flex items-center gap-2">
          {draggable && (
            <GripVertical className="hidden h-4 w-4 text-white/0 group-hover/row:text-white/20 transition shrink-0 -ml-1 sm:block" />
          )}
          <div className="min-w-0 flex-1">
            <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-white/38 sm:gap-x-3 transition-opacity ${expanded ? "opacity-70 hover:opacity-100 focus-within:opacity-100" : ""}`}>
            {/* Picking an option isn't a click on the header, which would open or close the row.
                The pickers' keys close a menu left open when the task goes missing. */}
            <span className="pt-0.5" onClick={(e) => e.stopPropagation()}>
              <StatusPicker
                key={`status-${missing}`}
                status={t.status}
                onChange={(s) => { if (s !== t.status) statusChange.change(s); }}
                disabled={missing}
              />
            </span>
            <span className="font-mono text-white/42">
              <HighlightMatch text={t.shortId} query={searchQuery} />
            </span>

            {assignedBot && (
              <span className="inline-flex items-center gap-1.5 text-white/42" title={`Assigned: ${assignedBot.name}`}>
                <span className="relative">
                  <BotAvatar avatar={assignedBot.avatar} palette={assignedPalette} size="xs" />
                  {t.status === "IN_PROGRESS" && (
                    <span className="absolute -top-0.5 -right-0.5 flex h-2 w-2">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75" />
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-blue-400" />
                    </span>
                  )}
                </span>
                <span className="hidden md:inline">{assignedBot.name}</span>
              </span>
            )}

            {t.modelId && (
              <span className="rounded-md border border-white/10 bg-white/[0.06] px-1.5 py-0.5 font-mono text-white/44" title="Model">
                {t.modelId}
              </span>
            )}

            {t.imageCount > 0 && (
              <span className="inline-flex items-center gap-1 text-white/36" title={`${t.imageCount} image${t.imageCount > 1 ? "s" : ""}`}>
                <ImageIcon className="h-3.5 w-3.5" />
                <span>{t.imageCount}</span>
              </span>
            )}

            <span className="inline-flex" onClick={(e) => e.stopPropagation()}>
              <PriorityPicker
                key={`priority-${missing}`}
                priority={t.priority}
                onChange={(p) => patchTask({ priority: p })}
                disabled={missing}
              />
            </span>

            <ProjectCombobox
              key={`project-${missing}`}
              projectId={t.projectId}
              project={t.project}
              onChange={(pid) => patchTask({ projectId: pid })}
              disabled={missing}
              variant="badge"
            />

            <span className="text-white/30">
              {timeAgo(t.updatedAt)}
            </span>

            {edit.isPending && (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-400" />
            )}
          </div>
          {/* Title inline on desktop — hidden when expanded (shown in detail panel) */}
          {!expanded && (
            <span className="hidden sm:block min-w-0 flex-1 text-body font-medium text-white/90 truncate">
              <HighlightMatch text={t.title} query={searchQuery} />
            </span>
          )}
        </div>

          {/* Action icons — fade in on row hover so the resting state stays clean.
              Touch devices generate hover on first tap, so the actions remain reachable. */}
          <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover/row:opacity-100 focus-within:opacity-100">
            <button
              type="button"
              onClick={handleCopyLink}
              className="shrink-0 rounded-lg p-1 text-white/35 transition hover:bg-white/5 hover:text-white/80"
              title="Copy quicklink"
            >
              {linkCopied
                ? <Check className="h-3.5 w-3.5 text-emerald-400" />
                : <Link className="h-3.5 w-3.5" />
              }
            </button>
            <button
              type="button"
              onClick={handleCopy}
              className="shrink-0 rounded-lg p-1 text-white/35 transition hover:bg-white/5 hover:text-white/80"
              title="Copy agent prompt"
            >
              {copied
                ? <Check className="h-3.5 w-3.5 text-emerald-400" />
                : <Copy className="h-3.5 w-3.5" />
              }
            </button>
          </div>

          {expanded
            ? <ChevronDown className="h-4 w-4 text-white/30 shrink-0 mt-0.5" />
            : <ChevronRight className="h-4 w-4 text-white/30 shrink-0 mt-0.5" />
          }
        </div>

        {/* Title — mobile only, hidden when expanded (since expanded view shows title) */}
        {!expanded && (
          <div className="mt-1 px-1 sm:hidden">
            <span className="block text-body font-medium leading-5 text-white/92">
              <HighlightMatch text={t.title} query={searchQuery} />
            </span>
          </div>
        )}

        {!expanded && <BlockedReason status={t.status} reason={t.blockedReason} className="mt-1.5" />}

        {/* Dependency chip strip — collapsed view only (expanded view has its own Dependencies section) */}
        {hasDependencies && !expanded && (
          <div className="mt-1 flex flex-wrap items-center gap-1 px-1 sm:px-0">
            <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-caption ${dependenciesResolved ? "border-emerald-400/25 bg-emerald-500/10 text-emerald-300" : "border-amber-400/25 bg-amber-500/10 text-amber-300"}`}>
              <span>→</span>
              <span>depends on</span>
            </span>
            {t.dependsOn.map((dep) => (
              <button
                key={dep.id}
                type="button"
                onClick={(event) => { event.stopPropagation(); openTaskModal(dep.id); }}
                className="rounded-full border border-white/12 bg-white/[0.04] px-2 py-0.5 text-caption text-white/70 hover:text-white hover:border-white/25 transition"
              >
                {dep.shortId}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* ── Expanded detail (shared view) ── */}
      {expanded && (
        <div className="border-t border-white/10 bg-slate-950/30 px-3 py-4 overflow-hidden sm:px-5 sm:py-5">
          <TaskLoadError load={fullLoad} className="mb-3" />
          {fullTask ? (
            <TaskDetailView
              task={fullTask}
              editable
              searchQuery={searchQuery}
              variant="embedded"
            />
          ) : fullLoad.error || missing ? null : (
            <p className="py-4 text-center text-caption text-white/40">Loading task…</p>
          )}
        </div>
      )}
    </div>
    {statusChange.dialog}
    </>
  );
}
