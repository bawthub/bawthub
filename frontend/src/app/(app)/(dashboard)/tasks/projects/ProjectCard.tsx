import { useState, useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Loader2, ChevronDown, ChevronRight, PanelLeft } from "lucide-react";
import { COLOR_PRESETS } from "./ProjectCreateDialog";
import { type ProjectTask, type ProjectWithTasks } from "./projectsView";
import TaskCreateDialog from "../_components/TaskCreateDialog";
import SortableTaskList from "../_components/SortableTaskList";
import TaskDataGrid from "../_components/TaskDataGrid";
import type { TaskSortMode, TaskViewMode } from "./projectsView";
import InlineEdit from "../_components/InlineEdit";
import HighlightMatch from "../_components/HighlightMatch";
import { useMutationFlash } from "../_components/useMutationFlash";
import { useBotBySlug } from "@/lib/useBots";
import { useBotColors } from "@/lib/bots/useBotColors";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import { getPalette } from "@/lib/botColorUtils";
import { PROJECT_LIST_QUERY, agentsApi, type AgentProject } from "@/app/tasks/api";
import { countByStatus, STATUS_META } from "@/app/tasks/taskStatus";
import { notifyRequestFailure } from "@/lib/notifications/notifyRequestFailure";
import { ProjectCopyButtons } from "./ProjectCopyButtons";
import { ProjectDetails } from "./ProjectDetails";
import { QuickAddTask } from "./QuickAddTask";
import { useTaskDrop } from "./useTaskDrop";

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

/** One project: its header, and its tasks once expanded. */
export function ProjectCard({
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
  project: ProjectWithTasks;
  allProjects: ProjectWithTasks[];
  expanded: boolean;
  onToggle: () => void;
  onUpdated: () => void;
  onTaskDropped: (taskId: string, targetProjectId: string) => void;
  onOpenTaskContextMenu: (task: ProjectTask, position: { x: number; y: number }) => void;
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
  /** A full-width line under the header row, which the title shares with the status chips. */
  const [noticeSlot, setNoticeSlot] = useState<HTMLDivElement | null>(null);
  const { flashing: cardFlashing, flash: cardFlash } = useMutationFlash();
  const queryClient = useQueryClient();

  // Auto-close drawer when card collapses — diff during render to avoid the
  // cascading render that react-hooks/set-state-in-effect would flag.
  const [prevExpanded, setPrevExpanded] = useState(expanded);
  if (prevExpanded !== expanded) {
    setPrevExpanded(expanded);
    if (!expanded) setDetailsOpen(false);
  }

  const colorMap = useBotColors();
  const { bot: projectBot } = useBotBySlug(project.agentBotId);
  const projectBotPalette = projectBot ? getPalette(colorMap, projectBot.color) : null;

  const { tasks } = project;
  const orderedTasks = useMemo(() => sortMode === "recent"
    ? [...tasks].sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    : tasks, [tasks, sortMode]);
  const taskCount = project._count?.tasks ?? tasks.length;
  const visibleTaskCount = tasks.length;
  const showTotalTaskIndicator = Boolean(statusFilterActive && taskCount > visibleTaskCount);
  const totalSuffix = showTotalTaskIndicator ? ` (${taskCount} total)` : "";
  const statusCounts = countByStatus(tasks);
  const working = tasks.some((t) => t.status === "IN_PROGRESS");

  const patchProject = useCallback(async (data: Record<string, unknown>) => {
    setSaving(true);
    cardFlash();
    try {
      // Cancel in-flight queries so a stale refetch (e.g. one started by a
      // task_changed event) can't overwrite the optimistic update.
      await queryClient.cancelQueries({ queryKey: PROJECT_LIST_QUERY.queryKey });
      // Optimistic cache update so UI reflects the change immediately
      queryClient.setQueryData<AgentProject[]>(
        PROJECT_LIST_QUERY.queryKey,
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
    }
  }, [project.id, onUpdated]);

  const { dragOver, dropHandlers } = useTaskDrop(project.id, (taskId) => {
    onTaskDropped(taskId, project.id);
    cardFlash();
  });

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
        {...dropHandlers}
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
                  noticeSlot={noticeSlot}
                />
              </div>
            )}
            <div className="flex-1 sm:hidden" />
            {projectBot && (
              <div className="relative" title={`Project bot: ${projectBot.name}`}>
                <BotAvatar avatar={projectBot.avatar} palette={projectBotPalette} size="sm" />
                {working && (
                  <span className="absolute -top-0.5 -right-0.5 flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75" />
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-blue-400" />
                  </span>
                )}
              </div>
            )}
            <div className={`flex min-w-0 flex-wrap items-center justify-end gap-1 sm:gap-1.5 transition-opacity ${expanded ? "opacity-65 hover:opacity-100 focus-within:opacity-100" : ""}`}>
              {visibleTaskCount > 0 && (
                <span className="text-caption font-medium text-white/30 tabular-nums mr-0.5">
                  {visibleTaskCount}
                </span>
              )}
              {statusCounts.map(({ status, count }) => (
                <span
                  key={status}
                  title={`${STATUS_META[status].label}: ${count}`}
                  className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-caption font-medium tabular-nums ${STATUS_META[status].badge}`}
                >
                  <span className="relative flex h-1.5 w-1.5">
                    {STATUS_META[status].spin && <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-current opacity-75" />}
                    <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-current" />
                  </span>
                  {count}
                </span>
              ))}
              {visibleTaskCount === 0 && (
                <span className="text-caption text-white/25">No tasks</span>
              )}
            </div>
            {/* Action icons — fade in on card hover so the resting state stays quiet */}
            <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover/projcard:opacity-100 focus-within:opacity-100">
              <ProjectCopyButtons project={project} className="inline-flex shrink-0 p-1 rounded-lg text-white/35 hover:text-white/80 hover:bg-white/5 transition" />
            </div>
            {saving && <Loader2 className="h-3.5 w-3.5 text-white/40 animate-spin" />}
            {expanded
              ? <ChevronDown className="h-4 w-4 shrink-0 text-white/30" />
              : <ChevronRight className="h-4 w-4 shrink-0 text-white/30" />
            }
          </div>

          <div ref={setNoticeSlot} className="mt-2 empty:hidden" />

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
              <div className="@container mb-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="text-body font-semibold text-white/82">
                      Tasks{visibleTaskCount > 0 ? ` (${visibleTaskCount})` : ""}
                      {totalSuffix}
                    </h3>
                    {/* Only card rows drag, and they need the room for a grip. */}
                    {viewMode !== "grid" && (
                      <p className="mt-1 hidden text-caption text-white/40 @md:block">Drag a task here to move it to this project.</p>
                    )}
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
              </div>
              <div className="space-y-2.5">
                <QuickAddTask projectId={project.id} />
                {orderedTasks.length > 0 ? (
                  viewMode === "grid" ? (
                    <TaskDataGrid tasks={orderedTasks} searchQuery={searchQuery} maxHeightClass="max-h-[60vh]" />
                  ) : (
                    <SortableTaskList tasks={orderedTasks} projectId={project.id} targetTaskId={targetTaskId} onTargetReached={onTargetReached} searchQuery={searchQuery} onOpenAppContextMenu={onOpenTaskContextMenu} sortMode={sortMode} />
                  )
                ) : (
                  <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-6 text-center">
                    <p className="text-body text-white/55">No tasks yet for this project.</p>
                    <p className="mt-1 text-caption text-white/30">Use quick add to create the first one.</p>
                  </div>
                )}
              </div>
            </section>
          </div>
        )}

        {detailsOpen && (
          <ProjectDetails
            project={project}
            totalSuffix={totalSuffix}
            saving={saving}
            onPatch={(data) => void patchProject(data)}
            onDelete={handleDelete}
            onUpdated={onUpdated}
            onClose={() => setDetailsOpen(false)}
          />
        )}
      </div>

      {showCreateDialog && (
        <TaskCreateDialog
          projects={allProjects}
          defaultProjectId={project.id}
          onClose={() => setShowCreateDialog(false)}
        />
      )}
    </>
  );
}
