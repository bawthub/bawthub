"use client";

import { useState, useCallback, useRef, useEffect, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "@/lib/routing";
import {
  Plus,
  Loader2,
  X,
  ChevronDown,
  ChevronRight,
  CornerDownLeft,
  Trash2,
  Copy,
  ExternalLink,
  Check,
  Pencil,
  PanelLeft,
} from "lucide-react";
import ProjectCreateDialog, { COLOR_PRESETS } from "./ProjectCreateDialog";
import ProjectDetailsDrawer from "./ProjectDetailsDrawer";
import { PROJECTS_QUERY, UNASSIGNED_QUERY, unassignedHeading, useProjectsView, type StatusFilter } from "./projectsView";
import ToolsPageShell from "../../tools/_components/ToolsPageShell";
import DataPanel from "../../tools/_components/DataPanel";
import ContextPromptEditor from "../_components/ContextPromptEditor";
import { CoreMarkdown } from "@/lib/MarkdownRenderer";
import TaskRow, { TASK_DRAG_TYPE } from "../_components/TaskRow";
import TaskCreateDialog from "../_components/TaskCreateDialog";
import SortableTaskList from "../_components/SortableTaskList";
import TaskDataGrid from "../_components/TaskDataGrid";
import type { TaskSortMode, TaskViewMode } from "./projectsView";
import InlineEdit from "../_components/InlineEdit";
import BotSelector from "../_components/BotSelector";
import ProjectChat from "../_components/ProjectChat";
import PlanDispatchButton from "../_components/PlanDispatchButton";
import HighlightMatch from "../_components/HighlightMatch";
import {
  buildProjectPlanPrompt,
  buildProjectPlanChatMessage,
  fetchProjectContext,
} from "@/app/tasks/taskDispatchPrompt";
import { useMutationFlash } from "../_components/useMutationFlash";
import { useBotBySlug } from "@/lib/useBots";
import { useBotColors } from "@/app/chat/useBotColors";
import { BotAvatar } from "@/app/chat/BotAvatar";
import { getPalette } from "@/lib/botColorUtils";
import { agentsApi, type AgentProject, type AgentTask, type TaskListResponse } from "@/app/tasks/api";
import { OPEN_STATUSES, CLOSED_STATUSES } from "@/app/tasks/taskStatus";
import { getClientOrigin } from "@/lib/agentOrigin";
import { copyToClipboard } from "@/lib/clipboard";
import { notifyRequestFailure } from "@/app/notifications/notifyRequestFailure";
import { PopupPortal } from "@/lib/ui/ViewportOverlay";
import { pushOverlayEscape } from "@/lib/ui/overlayStack";

type TaskContextMenuState =
  | {
      task: AgentTask;
      x: number;
      y: number;
    }
  | null;





function taskMatchesQuery(task: AgentTask, query: string): boolean {
  const q = query.toLowerCase();
  return (
    task.title.toLowerCase().includes(q) ||
    task.shortId.toLowerCase().includes(q) ||
    task.description?.toLowerCase().includes(q) ||
    task.status.toLowerCase().includes(q)
  );
}

function filterTasksByStatus(tasks: AgentTask[], filter: StatusFilter, exemptTaskId?: string | null): AgentTask[] {
  if (filter === "all") return tasks;
  const allowed = filter === "open" ? OPEN_STATUSES : CLOSED_STATUSES;
  return tasks.filter((task) => task.id === exemptTaskId || allowed.has(task.status));
}

/** Derive whether a project is visible under a status filter based on its tasks. */
function projectMatchesStatusFilter(project: AgentProject, filter: StatusFilter, exemptTaskId?: string | null): boolean {
  if (filter === "all") return true;
  const allTasks = project.tasks ?? [];
  // If any task in this project is the exempt (deep-linked) task, always show the project
  if (exemptTaskId && allTasks.some((t) => t.id === exemptTaskId)) return true;
  const totalCount = project._count?.tasks ?? allTasks.length;
  if (totalCount === 0) return filter === "open"; // new project → show under "open"
  const hasOpen = allTasks.some((t) => OPEN_STATUSES.has(t.status));
  return filter === "open" ? hasOpen : !hasOpen;
}

function filterProjects(projects: AgentProject[], query: string): AgentProject[] {
  if (!query.trim()) return projects;
  const q = query.toLowerCase();

  const filtered = projects
    .map((project) => {
      const projectMatches =
        project.name.toLowerCase().includes(q) ||
        project.description?.toLowerCase().includes(q);

      if (projectMatches) return project;

      const tasks = project.tasks ?? [];
      const matchingTasks = tasks.filter((task) => taskMatchesQuery(task, query));
      if (matchingTasks.length > 0) {
        return { ...project, tasks: matchingTasks };
      }

      return null;
    })
    .filter((proj): proj is AgentProject => proj !== null);

  // Re-sort by the most recently updated *visible* task so search results
  // reflect activity within the matching task set, not just project-level updatedAt.
  filtered.sort((a, b) => {
    const aLatest = Math.max(
      new Date(a.updatedAt).getTime(),
      ...(a.tasks ?? []).map((t) => new Date(t.updatedAt).getTime()),
    );
    const bLatest = Math.max(
      new Date(b.updatedAt).getTime(),
      ...(b.tasks ?? []).map((t) => new Date(t.updatedAt).getTime()),
    );
    return bLatest - aLatest;
  });

  return filtered;
}

function filterTasks(tasks: AgentTask[], query: string): AgentTask[] {
  if (!query.trim()) return tasks;
  return tasks.filter((task) => taskMatchesQuery(task, query));
}

/* ─── Quick-add task input ──────────────────────────────── */
function QuickAddTask({
  projectId,
  onCreated,
}: {
  projectId?: string;
  onCreated: () => void;
}) {
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleSubmit = async () => {
    const title = value.trim();
    if (!title || saving) return;
    setSaving(true);
    try {
      await agentsApi.createTask({ title, projectId, priority: "MEDIUM" });
      setValue("");
      onCreated();
      inputRef.current?.focus();
    } catch (err) {
      console.error("Failed to create task:", err);
      notifyRequestFailure(err, "Couldn't create the task", { source: "Tasks" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex items-center gap-2">
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") handleSubmit(); }}
        placeholder="Quick add task..."
        className="flex-1 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-caption text-white placeholder:text-white/25 focus:border-blue-400/30 focus:outline-none"
      />
      <button
        type="button"
        onClick={handleSubmit}
        disabled={!value.trim() || saving}
        className="inline-flex items-center gap-1 rounded-lg border border-blue-400/25 bg-blue-500/10 px-2 py-1 text-caption font-medium text-blue-300 hover:bg-blue-500/20 transition disabled:opacity-40 disabled:cursor-not-allowed"
      >
        {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3 w-3" />}
        Add
      </button>
      {!saving && value.trim() ? (
        <kbd className="inline-flex items-center text-caption text-white/30 shrink-0" title="Press Enter">
          <CornerDownLeft className="h-3 w-3" />
        </kbd>
      ) : null}
    </div>
  );
}

/* ─── Color picker (inline) ─────────────────────────────── */
function ColorPicker({
  color,
  onChange,
}: {
  color: string;
  onChange: (c: string) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div className="relative">
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setOpen(!open); }}
        className="h-4 w-4 rounded-full border-2 border-white/20 hover:border-white/50 transition shrink-0"
        style={{ backgroundColor: color }}
        title="Change color"
      />
      {open && (
        <div
          className="absolute top-6 left-0 z-20 flex items-center gap-1.5 rounded-xl border border-white/15 bg-slate-950/95 px-2 py-1.5 shadow-xl"
          onClick={(e) => e.stopPropagation()}
        >
          {COLOR_PRESETS.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => { onChange(c); setOpen(false); }}
              className={`h-5 w-5 rounded-full border-2 transition ${
                color === c ? "border-white scale-110" : "border-transparent hover:scale-110"
              }`}
              style={{ backgroundColor: c }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/* ─── Project bot section (collapsible) ─────────────────── */
function ProjectBotSection({
  project,
  projectBot,
  projectBotPalette,
  onBotChange,
}: {
  project: AgentProject;
  projectBot: ReturnType<typeof useBotBySlug>["bot"];
  projectBotPalette: ReturnType<typeof getPalette> | null;
  onBotChange: (slug: string | null) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex items-center gap-2 text-caption font-medium text-white/60 hover:text-white/80 transition mb-2"
      >
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        Project Bot
        {!open && projectBot && (
          <span
            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-caption font-medium ml-1"
            style={
              projectBotPalette
                ? {
                    background: `linear-gradient(135deg, ${projectBotPalette.avatarFrom}20, ${projectBotPalette.avatarTo}16)`,
                    border: `1px solid ${projectBotPalette.avatarFrom}35`,
                    color: projectBotPalette.textColor,
                  }
                : { background: "rgba(255,255,255,0.06)", border: "1px solid rgba(255,255,255,0.12)", color: "rgba(255,255,255,0.7)" }
            }
          >
            <BotAvatar avatar={projectBot.avatar} palette={projectBotPalette} size="xs" />
            {projectBot.name}
          </span>
        )}
        {!open && !projectBot && (
          <span className="text-caption text-white/25 ml-1">none</span>
        )}
      </button>
      {open && (
        <div className="space-y-2">
          {projectBot && (
            <button
              type="button"
              onClick={() => onBotChange(null)}
              className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-caption font-medium transition hover:scale-[1.01]"
              style={
                projectBotPalette
                  ? {
                      background: `linear-gradient(135deg, ${projectBotPalette.avatarFrom}20, ${projectBotPalette.avatarTo}16)`,
                      border: `1px solid ${projectBotPalette.avatarFrom}45`,
                      color: projectBotPalette.textColor,
                    }
                  : { background: "rgba(255,255,255,0.06)", border: "1px solid rgba(255,255,255,0.12)", color: "rgba(255,255,255,0.78)" }
              }
              title={`Unassign ${projectBot.name}`}
            >
              <BotAvatar avatar={projectBot.avatar} palette={projectBotPalette} size="xs" />
              <span>Assigned: {projectBot.name}</span>
              <X className="h-3 w-3 opacity-70" />
            </button>
          )}
          <BotSelector
            selectedSlug={project.agentBotId ?? ""}
            onSelect={(slug) => { onBotChange(slug || null); setOpen(false); }}
          />
        </div>
      )}
    </div>
  );
}

/* ─── Project card ──────────────────────────────────────── */
function ProjectCard({
  project,
  allProjects,
  expanded,
  onToggle,
  onUpdated,
  onTaskDropped,
  onOpenTaskContextMenu,
  targetTaskId,
  onTargetReached,
  searchQuery,
  statusFilterActive,
  sortMode,
  viewMode,
}: {
  project: AgentProject;
  allProjects: AgentProject[];
  expanded: boolean;
  onToggle: () => void;
  onUpdated: () => void;
  onTaskDropped: (taskId: string, targetProjectId: string) => void;
  onOpenTaskContextMenu: (task: AgentTask, position: { x: number; y: number }) => void;
  targetTaskId?: string | null;
  onTargetReached?: () => void;
  searchQuery?: string;
  statusFilterActive?: boolean;
  sortMode: TaskSortMode;
  viewMode: TaskViewMode;
}) {
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [copiedContext, setCopiedContext] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [descExpanded, setDescExpanded] = useState(false);
  const [editingDesc, setEditingDesc] = useState(false);
  const [descDraft, setDescDraft] = useState("");
  const { flashing: cardFlashing, flash: cardFlash } = useMutationFlash();
  const queryClient = useQueryClient();

  // Auto-close drawer when card collapses — diff during render to avoid the
  // cascading render that react-hooks/set-state-in-effect would flag.
  const [prevExpanded, setPrevExpanded] = useState(expanded);
  if (prevExpanded !== expanded) {
    setPrevExpanded(expanded);
    if (!expanded) setDetailsOpen(false);
  }

  // Project bot
  const colorMap = useBotColors();
  const { bot: projectBot } = useBotBySlug(project.agentBotId);
  const projectBotPalette = projectBot ? getPalette(colorMap, projectBot.color) : null;

  // Memoise the tasks array so the downstream useMemo deps stay referentially
  // stable across renders (`project.tasks ?? []` would otherwise allocate a
  // fresh array every render).
  const tasks = useMemo(() => project.tasks ?? [], [project.tasks]);
  const orderedTasks = useMemo(() => sortMode === "recent"
    ? [...tasks].sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    : tasks, [tasks, sortMode]);
  const taskCount = project._count?.tasks ?? tasks.length;
  const visibleTaskCount = tasks.length;
  const showTotalTaskIndicator = Boolean(statusFilterActive && taskCount > visibleTaskCount);
  const statusCounts = {
    active: tasks.filter((t) => t.status === "IN_PROGRESS" || t.status === "PLANNING").length,
    queued: tasks.filter((t) => t.status === "QUEUED").length,
    refined: tasks.filter((t) => t.status === "REFINED").length,
    review: tasks.filter((t) => t.status === "REVIEW").length,
    completed: tasks.filter((t) => t.status === "COMPLETED").length,
    failed: tasks.filter((t) => t.status === "FAILED").length,
    cancelled: tasks.filter((t) => t.status === "CANCELLED").length,
  };
  const activeTasks = statusCounts.active;

  const patchProject = useCallback(async (data: Record<string, unknown>) => {
    setSaving(true);
    cardFlash();
    try {
      // Cancel in-flight queries so a stale refetch (e.g. one started by a
      // task_changed event) can't overwrite the optimistic update.
      await queryClient.cancelQueries({ queryKey: ["agent-projects-detail"] });
      // Optimistic cache update so UI reflects the change immediately
      queryClient.setQueryData<AgentProject[]>(
        ["agent-projects-detail"],
        (old) => old?.map((p) => (p.id === project.id ? { ...p, ...data } : p)),
      );
      await agentsApi.updateProject(project.id, data as Parameters<typeof agentsApi.updateProject>[1]);
      onUpdated();
    } catch (err) {
      console.error("Failed to update project:", err);
      notifyRequestFailure(err, "Couldn't update the project", { source: "Tasks" });
      // Revert on failure by refetching
      onUpdated();
    } finally {
      setSaving(false);
    }
  }, [project.id, onUpdated, cardFlash, queryClient]);

  const handleDelete = useCallback(async () => {
    setSaving(true);
    try {
      await agentsApi.deleteProject(project.id);
      onUpdated();
    } catch (err) {
      console.error("Failed to delete project:", err);
      notifyRequestFailure(err, "Couldn't delete the project", { source: "Tasks" });
    } finally {
      setSaving(false);
      setConfirmDelete(false);
    }
  }, [project.id, onUpdated]);

  const handleCardDragOver = useCallback((e: React.DragEvent) => {
    if (e.dataTransfer.types.includes(TASK_DRAG_TYPE)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setDragOver(true);
    }
  }, []);

  const handleCardDragLeave = useCallback((e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false);
  }, []);

  const handleCardDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const raw = e.dataTransfer.getData(TASK_DRAG_TYPE);
    if (!raw) return;
    const data = JSON.parse(raw) as { taskId: string; sourceProjectId: string | null };
    if (data.sourceProjectId === project.id) return;
    onTaskDropped(data.taskId, project.id);
    cardFlash();
  }, [project.id, onTaskDropped, cardFlash]);

  // Server has been updated by the editor; trigger a refetch so the
  // optimistic value flows in via fresh props instead of mutating the
  // current `project` reference (react-hooks/immutability rejects that).
  const handleContextUpdated = onUpdated;

  const handleProjectBotChange = useCallback((slug: string | null) => {
    void patchProject({ agentBotId: slug });
  }, [patchProject]);

  const handleCopyContext = useCallback(async (e: React.MouseEvent) => {
    e.stopPropagation();
    const value = project.contextPrompt || "";
    if (!value) return;
    if (await copyToClipboard(value)) {
      setCopiedContext(true);
      setTimeout(() => setCopiedContext(false), 2000);
    }
  }, [project.contextPrompt]);

  const handleCopyLink = useCallback(async (e: React.MouseEvent) => {
    e.stopPropagation();
    const url = getClientOrigin() + "/api/tasks/projects/" + project.id;
    if (await copyToClipboard(url)) {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    }
  }, [project.id]);

  const overviewPanel = (
    <section
      className="rounded-[1.35rem] border border-white/10 bg-black/20 p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <span className="text-caption font-semibold uppercase tracking-[0.22em] text-white/45">
          Overview
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={handleCopyContext}
            className="inline-flex rounded-xl border border-white/12 bg-black/20 p-2 text-white/45 transition hover:border-white/20 hover:bg-white/[0.06] hover:text-white/80"
            title="Copy project context"
          >
            {copiedContext ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={handleCopyLink}
            className="inline-flex rounded-xl border border-white/12 bg-black/20 p-2 text-white/45 transition hover:border-white/20 hover:bg-white/[0.06] hover:text-white/80"
            title="Copy project API URL"
          >
            {copiedLink ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <ExternalLink className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      <div className="mt-2">
        {editingDesc ? (
          <div className="space-y-2" onClick={(e) => e.stopPropagation()}>
            <textarea
              autoFocus
              value={descDraft}
              onChange={(e) => setDescDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") { setEditingDesc(false); setDescDraft(project.description ?? ""); }
                if (e.key === "Enter" && e.metaKey) {
                  const trimmed = descDraft.trim();
                  if (trimmed !== (project.description ?? "")) patchProject({ description: trimmed || null });
                  setEditingDesc(false);
                }
              }}
              onBlur={() => {
                const trimmed = descDraft.trim();
                if (trimmed !== (project.description ?? "")) patchProject({ description: trimmed || null });
                setEditingDesc(false);
              }}
              placeholder="Project description (supports markdown)..."
              className="w-full rounded-xl border border-blue-400/40 bg-white/[0.06] px-3 py-2 text-caption text-white font-mono min-h-[120px] resize-y focus:outline-none"
            />
          </div>
        ) : (
          <div
            role="button"
            tabIndex={0}
            onClick={(e) => { e.stopPropagation(); setDescDraft(project.description ?? ""); setEditingDesc(true); }}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.stopPropagation(); setDescDraft(project.description ?? ""); setEditingDesc(true); } }}
            className="relative w-full text-left rounded-xl border border-white/8 bg-black/20 px-3 py-2 hover:border-white/20 hover:bg-white/[0.03] transition cursor-text group/desc"
            title="Click to edit"
          >
            {project.description ? (
              <div className={!descExpanded ? "line-clamp-4" : ""}>
                <CoreMarkdown content={project.description} className="markdown-body chat-markdown chat-compact text-caption text-white/70 leading-relaxed" />
              </div>
            ) : (
              <span className="text-caption text-white/30 italic">Add a description...</span>
            )}
            <span className="absolute top-2 right-2 opacity-0 group-hover/desc:opacity-100 inline-flex items-center gap-1 rounded-lg border border-white/15 bg-slate-900/90 px-2 py-1 text-caption text-white/60 transition pointer-events-none">
              <Pencil className="h-3 w-3" /> Edit
            </span>
          </div>
        )}
        {!editingDesc && (project.description?.length ?? 0) > 120 && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); setDescExpanded((v) => !v); }}
            className="mt-1 text-caption text-white/35 hover:text-white/60 transition"
          >
            {descExpanded ? "Show less" : "Show more"}
          </button>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2 text-caption text-white/55">
        <span className="rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-1">
          Tasks {visibleTaskCount}
          {showTotalTaskIndicator ? ` (${taskCount} total)` : ""}
        </span>
        {statusCounts.active > 0 && (
          <span className="rounded-full border border-blue-400/20 bg-blue-500/10 px-2.5 py-1 text-blue-200">
            Active {statusCounts.active}
          </span>
        )}
        {statusCounts.refined > 0 && (
          <span className="rounded-full border border-teal-400/20 bg-teal-500/10 px-2.5 py-1 text-teal-200">
            Refined {statusCounts.refined}
          </span>
        )}
        {statusCounts.queued > 0 && (
          <span className="rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-1">
            Queued {statusCounts.queued}
          </span>
        )}
        {statusCounts.review > 0 && (
          <span className="rounded-full border border-amber-400/20 bg-amber-500/10 px-2.5 py-1 text-amber-200">
            Review {statusCounts.review}
          </span>
        )}
        {statusCounts.completed > 0 && (
          <span className="rounded-full border border-emerald-400/20 bg-emerald-500/10 px-2.5 py-1 text-emerald-200">
            Done {statusCounts.completed}
          </span>
        )}
        {statusCounts.failed > 0 && (
          <span className="rounded-full border border-red-400/20 bg-red-500/10 px-2.5 py-1 text-red-200">
            Failed {statusCounts.failed}
          </span>
        )}
        {statusCounts.cancelled > 0 && (
          <span className="rounded-full border border-white/8 bg-white/[0.02] px-2.5 py-1 text-white/35">
            Cancelled {statusCounts.cancelled}
          </span>
        )}
      </div>
    </section>
  );

  const hasSearchMatch = Boolean(searchQuery?.trim());

  return (
    <>
      <div
        className={`group/projcard rounded-2xl border transition-all ${expanded ? "md:col-span-2" : ""} ${
          dragOver
            ? "border-blue-400/50 bg-blue-400/[0.06] ring-1 ring-blue-400/30 scale-[1.01]"
            : hasSearchMatch
              ? "border-cyan-400/40 bg-cyan-400/[0.04] ring-1 ring-cyan-400/20"
              : expanded
                ? "border-blue-400/30 bg-blue-500/[0.04] border-l-[3px] border-l-blue-400/65 shadow-[0_8px_24px_-12px_rgba(59,130,246,0.35)]"
                : "border-white/10 bg-white/[0.03] hover:border-white/15"
        } ${cardFlashing ? "animate-mutation-flash" : ""}`}
        onDragOver={handleCardDragOver}
        onDragLeave={handleCardDragLeave}
        onDrop={handleCardDrop}
      >
        {/* ── Card header ── */}
        <div
          role="button"
          tabIndex={0}
          onClick={onToggle}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") onToggle(); }}
          className="w-full px-3 py-3 text-left cursor-pointer select-none sm:px-5 sm:py-4"
        >
          {/* Header row */}
          <div className="flex items-center gap-2">
            <ColorPicker
              color={project.color}
              onChange={(c) => patchProject({ color: c })}
            />
            {/* Title inline on desktop, hidden on mobile (shown below instead) */}
            {!expanded ? (
              <span className="hidden sm:block min-w-0 flex-1 text-body font-semibold text-white/90 truncate"><HighlightMatch text={project.name} query={searchQuery} /></span>
            ) : (
              <div className="hidden sm:block min-w-0 flex-1">
                <InlineEdit
                  value={project.name}
                  placeholder="Project name"
                  onSave={(val) => patchProject({ name: val })}
                  className="text-body font-semibold text-white/90"
                />
              </div>
            )}
            <div className="flex-1 sm:hidden" />
            {projectBot && (
              <div className="relative" title={`Project bot: ${projectBot.name}`}>
                <BotAvatar avatar={projectBot.avatar} palette={projectBotPalette} size="sm" />
                {activeTasks > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75" />
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-blue-400" />
                  </span>
                )}
              </div>
            )}
            <div className={`flex items-center gap-1 shrink-0 sm:gap-1.5 transition-opacity ${expanded ? "opacity-65 hover:opacity-100 focus-within:opacity-100" : ""}`}>
              {visibleTaskCount > 0 && (
                <span className="text-caption font-medium text-white/30 tabular-nums mr-0.5">
                  {visibleTaskCount}
                </span>
              )}
              {statusCounts.active > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-blue-500/15 border border-blue-400/25 px-1.5 py-0.5 text-caption font-medium text-blue-300 tabular-nums">
                  <span className="relative flex h-1.5 w-1.5">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75" />
                    <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-blue-400" />
                  </span>
                  {statusCounts.active}
                </span>
              )}
              {statusCounts.refined > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-teal-500/10 border border-teal-400/20 px-1.5 py-0.5 text-caption font-medium text-teal-400/70 tabular-nums">
                  <span className="h-1.5 w-1.5 rounded-full bg-teal-400" />
                  {statusCounts.refined}
                </span>
              )}
              {statusCounts.queued > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-white/5 border border-white/10 px-1.5 py-0.5 text-caption font-medium text-white/40 tabular-nums">
                  <span className="h-1.5 w-1.5 rounded-full bg-white/40" />
                  {statusCounts.queued}
                </span>
              )}
              {statusCounts.review > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 border border-amber-400/20 px-1.5 py-0.5 text-caption font-medium text-amber-400/70 tabular-nums">
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                  {statusCounts.review}
                </span>
              )}
              {statusCounts.completed > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 border border-emerald-400/20 px-1.5 py-0.5 text-caption font-medium text-emerald-400/70 tabular-nums">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  {statusCounts.completed}
                </span>
              )}
              {statusCounts.failed > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-red-500/10 border border-red-400/20 px-1.5 py-0.5 text-caption font-medium text-red-400/70 tabular-nums">
                  <span className="h-1.5 w-1.5 rounded-full bg-red-400" />
                  {statusCounts.failed}
                </span>
              )}
              {statusCounts.cancelled > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-white/5 border border-white/8 px-1.5 py-0.5 text-caption font-medium text-white/30 tabular-nums">
                  <span className="h-1.5 w-1.5 rounded-full bg-white/30" />
                  {statusCounts.cancelled}
                </span>
              )}
              {visibleTaskCount === 0 && (
                <span className="text-caption text-white/25">No tasks</span>
              )}
            </div>
            {/* Action icons — fade in on card hover so the resting state stays quiet */}
            <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover/projcard:opacity-100 focus-within:opacity-100">
              <button
                type="button"
                onClick={handleCopyContext}
                className="inline-flex shrink-0 p-1 rounded-lg text-white/35 hover:text-white/80 hover:bg-white/5 transition"
                title="Copy project context"
              >
                {copiedContext ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              </button>
              <button
                type="button"
                onClick={handleCopyLink}
                className="inline-flex shrink-0 p-1 rounded-lg text-white/35 hover:text-white/80 hover:bg-white/5 transition"
                title="Copy project API URL"
              >
                {copiedLink ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <ExternalLink className="h-3.5 w-3.5" />}
              </button>
            </div>
            {saving && <Loader2 className="h-3.5 w-3.5 text-white/40 animate-spin" />}
            {expanded
              ? <ChevronDown className="h-4 w-4 text-white/30" />
              : <ChevronRight className="h-4 w-4 text-white/30" />
            }
          </div>

          {/* Title — mobile only (full width row) */}
          <div className="mt-1 min-w-0 sm:hidden">
            {expanded ? (
              <InlineEdit
                value={project.name}
                placeholder="Project name"
                onSave={(val) => patchProject({ name: val })}
                className="text-body font-semibold text-white/90"
              />
            ) : (
              <span className="block text-body font-semibold text-white/90"><HighlightMatch text={project.name} query={searchQuery} /></span>
            )}
          </div>
          {/* Description — both viewports, collapsed only */}
          {!expanded && project.description && (
            <span className="block text-caption text-white/45 truncate mt-0.5 sm:mt-1"><HighlightMatch text={project.description} query={searchQuery} /></span>
          )}
        </div>

        {/* ── Expanded body ── */}
        {expanded && (
          <div className="border-t border-white/8 px-3 py-3 sm:px-5 sm:py-4">
            <section className="rounded-[1.35rem] border border-white/10 bg-black/20 p-4">
              <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="text-body font-semibold text-white/82">
                    Tasks{visibleTaskCount > 0 ? ` (${visibleTaskCount})` : ""}
                    {showTotalTaskIndicator ? ` (${taskCount} total)` : ""}
                  </h3>
                  <p className="mt-1 text-caption text-white/40">
                    Drag tasks here to assign work and keep the execution lane active.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setDetailsOpen(true)}
                    className="inline-flex items-center gap-1 rounded-xl border border-[var(--border-default)] bg-[var(--surface-0)] px-3 py-1.5 text-caption font-medium text-[var(--text-secondary)] transition hover:bg-[var(--surface-2)] hover:text-white"
                  >
                    <PanelLeft className="h-3 w-3" /> Project Details
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowCreateDialog(true)}
                    className="inline-flex items-center gap-1 rounded-xl border border-blue-400/20 bg-blue-500/10 px-3 py-1.5 text-caption font-medium text-blue-300 transition hover:bg-blue-500/20"
                  >
                    <Plus className="h-3 w-3" /> New task
                  </button>
                </div>
              </div>
              <div className="space-y-2.5">
                <QuickAddTask projectId={project.id} onCreated={onUpdated} />
                {orderedTasks.length > 0 ? (
                  viewMode === "grid" ? (
                    <TaskDataGrid tasks={orderedTasks} searchQuery={searchQuery} showProject={false} maxHeightClass="max-h-[60vh]" />
                  ) : (
                    <SortableTaskList tasks={orderedTasks} projectId={project.id} onUpdated={onUpdated} targetTaskId={targetTaskId} onTargetReached={onTargetReached} searchQuery={searchQuery} onOpenAppContextMenu={onOpenTaskContextMenu} sortMode={sortMode} />
                  )
                ) : (
                  <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-6 text-center">
                    <p className="text-body text-white/55">No tasks yet for this project.</p>
                    <p className="mt-1 text-caption text-white/30">Use quick add or drag an unassigned task into this lane.</p>
                  </div>
                )}
              </div>
            </section>
          </div>
        )}

        {detailsOpen && (
          <ProjectDetailsDrawer title={project.name} subtitle={project.description} onClose={() => setDetailsOpen(false)}>
                {overviewPanel}

                <section className="rounded-2xl border border-white/10 bg-black/20 p-4">
                  <div className="flex items-center gap-2">
                    {projectBot ? (
                      <>
                        <BotAvatar avatar={projectBot.avatar} palette={projectBotPalette} size="sm" />
                        <div className="min-w-0">
                          <p className="text-caption font-semibold uppercase tracking-[0.18em] text-white/35">Assigned Bot</p>
                          <p className="truncate text-body text-white/78">{projectBot.name}</p>
                        </div>
                      </>
                    ) : (
                      <div>
                        <p className="text-caption font-semibold uppercase tracking-[0.18em] text-white/35">Assigned Bot</p>
                        <p className="text-body text-white/45">No project bot assigned yet.</p>
                      </div>
                    )}
                  </div>
                  <div className="mt-4">
                    <ProjectBotSection project={project} projectBot={projectBot} projectBotPalette={projectBotPalette} onBotChange={handleProjectBotChange} />
                  </div>
                  <div className="mt-4 border-t border-white/8 pt-4">
                    <p className="text-caption font-semibold uppercase tracking-[0.18em] text-white/35">Project Plan</p>
                    <div className="mt-3">
                      <PlanDispatchButton
                        botId={project.agentBotId}
                        buildMessages={async (origin) => {
                          const projCtx = await fetchProjectContext(project.id);
                          return {
                            systemPrompt: await buildProjectPlanPrompt(project, origin, projCtx),
                            visibleMessage: buildProjectPlanChatMessage(project),
                          };
                        }}
                      />
                    </div>
                  </div>
                  <div className="mt-4 border-t border-white/8 pt-4">
                    {!confirmDelete ? (
                      <button type="button" onClick={() => setConfirmDelete(true)} className="inline-flex items-center gap-1 rounded-lg border border-white/8 px-2.5 py-1.5 text-caption text-white/30 transition hover:border-red-400/25 hover:bg-red-500/10 hover:text-red-400">
                        <Trash2 className="h-3 w-3" /> Delete project
                      </button>
                    ) : (
                      <div className="space-y-2">
                        <p className="text-caption text-red-300">Delete project and unlink tasks?</p>
                        <div className="flex items-center gap-1.5">
                          <button type="button" onClick={handleDelete} disabled={saving} className="rounded-lg border border-red-400/30 bg-red-500/15 px-2 py-1 text-caption font-semibold text-red-300 hover:bg-red-500/25 transition disabled:opacity-40">Yes</button>
                          <button type="button" onClick={() => setConfirmDelete(false)} className="rounded-lg border border-white/10 px-2 py-1 text-caption text-white/50 hover:text-white hover:bg-white/5 transition">No</button>
                        </div>
                      </div>
                    )}
                  </div>
                </section>

                {project.agentBotId && (
                  <section className="space-y-2 rounded-2xl border border-white/10 bg-black/20 p-4">
                    <div>
                      <h3 className="text-body font-semibold text-white/75">Project Chat</h3>
                      <p className="mt-1 text-caption text-white/38">Shared conversation with the assigned bot for the selected user.</p>
                    </div>
                    <ProjectChat project={project} />
                  </section>
                )}

                <section className="rounded-2xl border border-white/10 bg-black/20 p-4">
                  <ContextPromptEditor projectId={project.id} value={project.contextPrompt} onUpdated={handleContextUpdated} />
                </section>
          </ProjectDetailsDrawer>
        )}
      </div>

      {showCreateDialog && (
        <TaskCreateDialog
          projects={allProjects}
          defaultProjectId={project.id}
          onClose={() => setShowCreateDialog(false)}
          onCreated={onUpdated}
        />
      )}
    </>
  );
}

/* ─── Main page ─────────────────────────────────────────── */
export default function AgentsPage() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [showCreateTask, setShowCreateTask] = useState(false);
  const [unassignedDragOver, setUnassignedDragOver] = useState(false);
  // Search, status, sort, view and New project live in the Tasks section bar
  // (ProjectsControls), so they come from the shared store (TASK-2010).
  const searchQuery = useProjectsView((s) => s.query);
  const clearSearch = useProjectsView((s) => s.clearQuery);
  const statusFilter = useProjectsView((s) => s.status);
  const statusPicks = useProjectsView((s) => s.statusPicks);
  const taskSortMode = useProjectsView((s) => s.sort);
  const viewMode = useProjectsView((s) => s.view);
  const showCreateProject = useProjectsView((s) => s.createProjectOpen);
  const setShowCreateProject = useProjectsView((s) => s.setCreateProjectOpen);
  const [debouncedSearch, setDebouncedSearch] = useState("");

  // Debounce search to avoid re-rendering on every keystroke. queueMicrotask
  // wraps the immediate clear in a callback (react-hooks/set-state-in-effect).
  useEffect(() => {
    if (!searchQuery.trim()) {
      queueMicrotask(() => setDebouncedSearch(""));
      return;
    }
    const t = setTimeout(() => setDebouncedSearch(searchQuery), 200);
    return () => clearTimeout(t);
  }, [searchQuery]);
  const [taskContextMenu, setTaskContextMenu] = useState<TaskContextMenuState>(null);

  // Deep-link: ?task=<id|shortId>
  const searchParamsString = searchParams.toString();
  const deepLinkedTaskParam = searchParams.get("task")?.trim() || null;
  const isShortIdParam = deepLinkedTaskParam ? /^TASK-\d+$/i.test(deepLinkedTaskParam) : false;
  // For UUID params we can set state immediately; shortIds need resolution from loaded data
  const [targetTaskId, setTargetTaskId] = useState<string | null>(isShortIdParam ? null : deepLinkedTaskParam);
  // Keeps the deep-linked task visible even after highlight animation clears targetTaskId.
  // Cleared when user manually changes the status filter or navigates away.
  const [exemptTaskId, setExemptTaskId] = useState<string | null>(isShortIdParam ? null : deepLinkedTaskParam);
  // Track the raw param for shortId resolution
  const [pendingShortId, setPendingShortId] = useState<string | null>(isShortIdParam ? deepLinkedTaskParam!.toUpperCase() : null);
  // Picking a status in the bar ends a deep link's exemption, as it did when
  // the switch was on the page. queueMicrotask: react-hooks/set-state-in-effect.
  useEffect(() => {
    if (statusPicks > 0) queueMicrotask(() => setExemptTaskId(null));
  }, [statusPicks]);

  // Persist expanded project across refreshes
  const [expandedProjectId, setExpandedProjectId] = useState<string | null>(null);

  // Restore expanded project from localStorage after hydration. queueMicrotask
  // defers the setState into a callback to satisfy react-hooks/set-state-in-effect.
  useEffect(() => {
    const stored = window.localStorage.getItem("agents-expanded-project");
    if (stored) queueMicrotask(() => setExpandedProjectId(stored));
  }, []);
  const setExpandedProject = useCallback((id: string | null) => {
    setExpandedProjectId(id);
    if (id) {
      window.localStorage.setItem("agents-expanded-project", id);
    } else {
      window.localStorage.removeItem("agents-expanded-project");
    }
  }, []);

  // Single query: all projects with tasks. No poll: task_changed (task writes,
  // TASK-1396) and project_changed (project create/rename/delete, TASK-1402)
  // events on the unified stream refresh it.
  const { data: projects = [], isLoading: projectsLoading, error: projectsError } = useQuery(PROJECTS_QUERY);
  // Unassigned tasks; refreshed by task_changed like the query above.
  const { data: unassignedData, isLoading: unassignedLoading } = useQuery(UNASSIGNED_QUERY);
  const unassignedTasks = useMemo(() => unassignedData?.tasks ?? [], [unassignedData?.tasks]);
  const hasSearch = debouncedSearch.length > 0;
  // When a deep link is active, use the user's filter but exempt the target task
  // so it's always visible. This preserves the user's filter preference.
  const effectiveStatusFilter: StatusFilter = statusFilter;

  const statusFilteredProjects = useMemo(
    () => projects
      .filter((project) => projectMatchesStatusFilter(project, effectiveStatusFilter, exemptTaskId))
      .map((project) => ({
        ...project,
        tasks: filterTasksByStatus(project.tasks ?? [], effectiveStatusFilter, exemptTaskId),
      })),
    [projects, effectiveStatusFilter, exemptTaskId]
  );

  const filteredProjects = useMemo(
    () =>
      filterProjects(statusFilteredProjects, debouncedSearch),
    [statusFilteredProjects, debouncedSearch]
  );

  const filteredUnassignedTasks = useMemo(() => {
    const base = filterTasks(filterTasksByStatus(unassignedTasks, effectiveStatusFilter, exemptTaskId), debouncedSearch);
    if (taskSortMode === "recent") {
      return [...base].sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
    }
    return base;
  }, [unassignedTasks, effectiveStatusFilter, exemptTaskId, debouncedSearch, taskSortMode]);

  const openProject = projects.find((project) => project.id === expandedProjectId) ?? null;
  const noVisibleTasks = !projectsLoading && !unassignedLoading && filteredProjects.length === 0 && filteredUnassignedTasks.length === 0;
  const invalidateAll = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["agent-projects-detail"] });
    queryClient.invalidateQueries({ queryKey: ["agent-tasks-unassigned"] });
    // Keep the summary view (Agents overview) in sync so navigating away
    // after a mutation doesn't show stale statuses.
    queryClient.invalidateQueries({ queryKey: ["agent-summary-tasks"] });
  }, [queryClient]);

  // When URL param changes, update local state. queueMicrotask defers the
  // setState calls into a callback (react-hooks/set-state-in-effect).
  useEffect(() => {
    if (!deepLinkedTaskParam) {
      queueMicrotask(() => {
        setTargetTaskId(null);
        setPendingShortId(null);
      });
      return;
    }
    const isShort = /^TASK-\d+$/i.test(deepLinkedTaskParam);
    queueMicrotask(() => {
      if (isShort) {
        setPendingShortId(deepLinkedTaskParam.toUpperCase());
        clearSearch();
      } else {
        setTargetTaskId(deepLinkedTaskParam);
        setExemptTaskId(deepLinkedTaskParam);
        setPendingShortId(null);
        clearSearch();
      }
    });
  }, [deepLinkedTaskParam, clearSearch]);

  // Resolve pendingShortId → UUID once project/task data is loaded. The
  // setState calls run in a microtask callback (react-hooks/set-state-in-effect).
  useEffect(() => {
    if (!pendingShortId) return;
    const allTasks = [
      ...projects.flatMap((p) => p.tasks ?? []),
      ...unassignedTasks,
    ];
    const match = allTasks.find((t) => t.shortId === pendingShortId);
    if (match) {
      queueMicrotask(() => {
        setTargetTaskId(match.id);
        setExemptTaskId(match.id);
        setPendingShortId(null);
      });
    }
  }, [pendingShortId, projects, unassignedTasks]);

  useEffect(() => {
    if (!taskContextMenu) return;
    const close = () => setTaskContextMenu(null);
    const releaseEscape = pushOverlayEscape(window, close);
    document.addEventListener("click", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      releaseEscape();
      document.removeEventListener("click", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [taskContextMenu]);

  const toggleProject = useCallback((id: string) => {
    setExpandedProject(expandedProjectId === id ? null : id);
  }, [expandedProjectId, setExpandedProject]);

  const handleOpenTaskContextMenu = useCallback((task: AgentTask, position: { x: number; y: number }) => {
    const menuWidth = 260;
    const menuHeight = 140;
    setTaskContextMenu({
      task,
      x: Math.max(8, Math.min(position.x, window.innerWidth - menuWidth - 8)),
      y: Math.max(8, Math.min(position.y, window.innerHeight - menuHeight - 8)),
    });
  }, []);

  // Deep-link: auto-expand the project containing the target task once data
  // loads. queueMicrotask defers setState into a callback (satisfies
  // react-hooks/set-state-in-effect).
  useEffect(() => {
    const lookupId = targetTaskId || pendingShortId;
    if (!lookupId || projects.length === 0) return;
    const ownerProject = projects.find((p) =>
      p.tasks?.some((t) => t.id === lookupId || t.shortId === lookupId),
    );
    if (ownerProject) {
      queueMicrotask(() => setExpandedProject(ownerProject.id));
    }
  }, [targetTaskId, pendingShortId, projects, setExpandedProject]);

  // Deep-link: ?project=<id> — expand the matching project once data loads,
  // then strip the param so reloads/back behave. Mirrors the ?task= flow above.
  // Used by Spotlight's Projects provider (href = /tasks/projects?project=<id>).
  const deepLinkedProjectParam = searchParams.get("project")?.trim() || null;
  useEffect(() => {
    if (!deepLinkedProjectParam || projects.length === 0) return;
    const match = projects.find((p) => p.id === deepLinkedProjectParam);
    if (!match) return;
    queueMicrotask(() => setExpandedProject(match.id));
    const nextParams = new URLSearchParams(searchParamsString);
    nextParams.delete("project");
    const nextHref = nextParams.toString() ? `${pathname}?${nextParams.toString()}` : pathname;
    router.replace(nextHref, { scroll: false });
  }, [deepLinkedProjectParam, projects, setExpandedProject, searchParamsString, pathname, router]);

  // Called by TaskRow after scroll + highlight completes — clear the URL param
  // AND drop the filter exemption so future status changes can move the task
  // out of view normally. Without this, deep-linking to a task would pin it
  // visible under any filter forever, hiding the effect of status changes.
  const handleTargetReached = useCallback(() => {
    setTargetTaskId(null);
    setExemptTaskId(null);
    const nextParams = new URLSearchParams(searchParamsString);
    nextParams.delete("task");
    const nextHref = nextParams.toString() ? `${pathname}?${nextParams.toString()}` : pathname;
    router.replace(nextHref, { scroll: false });
  }, [pathname, router, searchParamsString]);


  // Move task between projects (optimistic cache update + API call)
  const handleMoveTask = useCallback(async (taskId: string, targetProjectId: string | null) => {
    // Optimistic: update project caches
    queryClient.setQueryData<AgentProject[]>(["agent-projects-detail"], (old) => {
      if (!old) return old;
      let movedTask: AgentTask | undefined;
      const updated = old.map((p) => {
        const filtered = (p.tasks ?? []).filter((t) => {
          if (t.id === taskId) { movedTask = t; return false; }
          return true;
        });
        return { ...p, tasks: filtered, _count: { tasks: filtered.length } };
      });
      if (movedTask && targetProjectId) {
        return updated.map((p) =>
          p.id === targetProjectId
            ? { ...p, tasks: [{ ...movedTask!, projectId: targetProjectId, project: { id: p.id, name: p.name, color: p.color, icon: p.icon } }, ...(p.tasks ?? [])], _count: { tasks: (p.tasks?.length ?? 0) + 1 } }
            : p
        );
      }
      return updated;
    });

    // Optimistic: update unassigned cache
    queryClient.setQueryData<TaskListResponse>(["agent-tasks-unassigned"], (old) => {
      if (!old) return old;
      let movedTask: AgentTask | undefined;
      const tasks = old.tasks.filter((t) => {
        if (t.id === taskId) { movedTask = t; return false; }
        return true;
      });
      if (targetProjectId === null && movedTask) {
        return { tasks: [{ ...movedTask, projectId: null, project: null }, ...tasks], total: tasks.length + 1 };
      }
      return { tasks, total: tasks.length };
    });

    try {
      await agentsApi.updateTask(taskId, { projectId: targetProjectId });
    } catch (err) {
      console.error("Failed to move task:", err);
      notifyRequestFailure(err, "Couldn't move the task", { source: "Tasks" });
    }
    invalidateAll();
  }, [queryClient, invalidateAll]);

  const handleUnassignedDragOver = useCallback((e: React.DragEvent) => {
    if (e.dataTransfer.types.includes(TASK_DRAG_TYPE)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setUnassignedDragOver(true);
    }
  }, []);

  const handleUnassignedDragLeave = useCallback((e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) setUnassignedDragOver(false);
  }, []);

  const handleUnassignedDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setUnassignedDragOver(false);
    const raw = e.dataTransfer.getData(TASK_DRAG_TYPE);
    if (!raw) return;
    const data = JSON.parse(raw) as { taskId: string; sourceProjectId: string | null };
    if (data.sourceProjectId === null) return;
    handleMoveTask(data.taskId, null);
  }, [handleMoveTask]);

  const handleSendTaskToOpenProject = useCallback(async () => {
    if (!taskContextMenu || !openProject || taskContextMenu.task.projectId === openProject.id) {
      setTaskContextMenu(null);
      return;
    }
    await handleMoveTask(taskContextMenu.task.id, openProject.id);
    setTaskContextMenu(null);
  }, [taskContextMenu, openProject, handleMoveTask]);

  return (
    <>
      <ToolsPageShell
        header={null}
      >
        {/* ── Projects grid ── */}
        <DataPanel
          title={`Projects (${filteredProjects.length})`}
          loading={projectsLoading}
          error={projectsError?.message ?? null}
          empty={!projectsLoading && !hasSearch && projects.length === 0 && unassignedTasks.length === 0}
          emptyTitle="No projects yet"
          emptyDescription="Create a project to organize agent tasks, or add unassigned tasks below"
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {filteredProjects.map((project) => (
              <ProjectCard
                key={project.id}
                project={project}
                allProjects={projects}
                expanded={hasSearch || expandedProjectId === project.id}
                onToggle={() => toggleProject(project.id)}
                onUpdated={invalidateAll}
                onTaskDropped={(taskId, targetId) => handleMoveTask(taskId, targetId)}
                onOpenTaskContextMenu={handleOpenTaskContextMenu}
                targetTaskId={targetTaskId}
                onTargetReached={handleTargetReached}
                searchQuery={debouncedSearch}
                statusFilterActive={effectiveStatusFilter !== "all"}
                sortMode={taskSortMode}
                viewMode={viewMode}
              />
            ))}
          </div>
        </DataPanel>

        {hasSearch && filteredProjects.length === 0 && filteredUnassignedTasks.length === 0 && (
          <div className="mt-4 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-6 text-center">
            <p className="text-body font-medium text-white/70">No results for &quot;{searchQuery}&quot;</p>
            <p className="mt-1 text-caption text-white/40">Try searching by project name, task title, short id, description, or status.</p>
          </div>
        )}

        {!hasSearch && noVisibleTasks && (
          <div className="mt-4 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-6 text-center">
            <p className="text-body font-medium text-white/70">
              {effectiveStatusFilter === "open"
                ? "No open tasks"
                : effectiveStatusFilter === "closed"
                  ? "No closed tasks"
                  : "No tasks"}
            </p>
            <p className="mt-1 text-caption text-white/40">
              {effectiveStatusFilter === "open"
                ? "Try switching the filter to Closed or All to see archived work."
                : effectiveStatusFilter === "closed"
                  ? "Try switching to Open or All to see active work."
                  : "Create a task or project to get started."}
            </p>
          </div>
        )}

        {/* ── Unassigned tasks ── */}
        <div
          className={`mt-6 rounded-3xl transition-all ${
            unassignedDragOver
              ? "ring-1 ring-blue-400/30 bg-blue-400/[0.04]"
              : ""
          }`}
          onDragOver={handleUnassignedDragOver}
          onDragLeave={handleUnassignedDragLeave}
          onDrop={handleUnassignedDrop}
        >
          <DataPanel
            title={unassignedHeading(filteredUnassignedTasks.length, unassignedTasks.length, unassignedData?.total)}
            loading={unassignedLoading}
            error={null}
            empty={!unassignedLoading && filteredUnassignedTasks.length === 0}
            emptyTitle={
              effectiveStatusFilter === "open"
                ? "No open unassigned tasks"
                : effectiveStatusFilter === "closed"
                  ? "No closed unassigned tasks"
                  : "No unassigned tasks"
            }
            emptyDescription={
              effectiveStatusFilter === "open"
                ? "All open tasks are assigned to projects"
                : effectiveStatusFilter === "closed"
                  ? "No archived unassigned tasks"
                  : "All tasks are assigned to projects"
            }
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between mb-1">
                <span className="text-caption text-white/35">Drag project tasks here to unassign</span>
                <button
                  type="button"
                  onClick={() => setShowCreateTask(true)}
                  className="inline-flex items-center gap-1 text-caption text-blue-400 hover:text-blue-300 transition"
                >
                  <Plus className="h-3 w-3" /> New task
                </button>
              </div>
              <QuickAddTask onCreated={invalidateAll} />
              {viewMode === "grid" && filteredUnassignedTasks.length > 0 ? (
                <TaskDataGrid tasks={filteredUnassignedTasks} searchQuery={debouncedSearch} showProject={false} maxHeightClass="max-h-[60vh]" />
              ) : (
                filteredUnassignedTasks.map((task) => (
                  <TaskRow key={task.id} task={task} onUpdated={invalidateAll} draggable targetTaskId={targetTaskId} onTargetReached={handleTargetReached} searchQuery={debouncedSearch} onOpenAppContextMenu={handleOpenTaskContextMenu} />
                ))
              )}
            </div>
          </DataPanel>
        </div>
      </ToolsPageShell>

      {taskContextMenu ? (
        <PopupPortal>
        <div
          className="fixed z-[135] min-w-[260px] rounded-xl border border-white/15 bg-slate-900/95 p-2 shadow-2xl backdrop-blur"
          style={{ left: taskContextMenu.x, top: taskContextMenu.y }}
          onClick={(event) => event.stopPropagation()}
        >
          <p className="px-2 pb-1 text-caption uppercase tracking-[0.12em] text-white/55">
            Quick Send
          </p>
          <button
            type="button"
            onClick={() => void handleSendTaskToOpenProject()}
            disabled={!openProject || taskContextMenu.task.projectId === openProject.id}
            className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-body transition ${
              !openProject || taskContextMenu.task.projectId === openProject.id
                ? "cursor-not-allowed text-white/35"
                : "text-white/85 hover:bg-white/10"
            }`}
          >
            <span>{openProject ? `Send to ${openProject.name}` : "Expand a project first"}</span>
            {openProject && taskContextMenu.task.projectId === openProject.id ? (
              <span className="text-caption text-white/35">Current</span>
            ) : null}
          </button>
        </div>
        </PopupPortal>
      ) : null}

      {showCreateProject && (
        <ProjectCreateDialog
          onClose={() => setShowCreateProject(false)}
          onCreated={invalidateAll}
        />
      )}

      {showCreateTask && (
        <TaskCreateDialog
          projects={projects}
          onClose={() => setShowCreateTask(false)}
          onCreated={invalidateAll}
        />
      )}
    </>
  );
}
