"use client";

import { useState, useCallback, useEffect, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import ProjectCreateDialog from "./ProjectCreateDialog";
import { UNASSIGNED_LIMIT, unassignedHeading, useProjectTasks, useProjectsView, type ProjectTask } from "./projectsView";
import ToolsPageShell from "../../tools/_components/ToolsPageShell";
import DataPanel from "../../tools/_components/DataPanel";
import TaskRow from "../_components/TaskRow";
import TaskCreateDialog from "../_components/TaskCreateDialog";
import TaskDataGrid from "../_components/TaskDataGrid";
import { PROJECT_LIST_QUERY } from "@/app/tasks/api";
import { useTaskMutation } from "@/app/tasks/taskEdits";
import { useTaskTextMatches } from "../_components/useTasksGrid";
import { notifyRequestFailure } from "@/lib/notifications/notifyRequestFailure";
import { readDevicePreference, writeDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";
import { useLabelFilter } from "@/app/tasks/TaskLabels";
import { normalizeLabels, parseLabelQuery } from "@/lib/taskLabels";
import { filterProjects, filterTasks, filterTasksByStatus, projectMatchesStatusFilter, tasksWithLabels, withLabels } from "./projectFilters";
import { ProjectCard } from "./ProjectCard";
import { QuickAddTask } from "./QuickAddTask";
import { TaskSendMenu, type TaskSendMenuState } from "./TaskSendMenu";
import { useTaskDeepLinks } from "./useTaskDeepLinks";
import { useTaskDrop } from "./useTaskDrop";

export default function AgentsPage() {
  const queryClient = useQueryClient();
  const [showCreateTask, setShowCreateTask] = useState(false);
  // Search, status, sort, view and New project live in the Tasks section bar
  // (ProjectsControls), so they come from the shared store (TASK-2010).
  const searchQuery = useProjectsView((s) => s.query);
  const statusFilter = useProjectsView((s) => s.status);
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
  const [taskContextMenu, setTaskContextMenu] = useState<TaskSendMenuState | null>(null);
  const closeTaskContextMenu = useCallback(() => setTaskContextMenu(null), []);

  // Persist expanded project across refreshes
  const [expandedProjectId, setExpandedProjectId] = useState<string | null>(null);

  // Restore the expanded project after hydration. queueMicrotask
  // defers the setState into a callback to satisfy react-hooks/set-state-in-effect.
  useEffect(() => {
    const stored = readDevicePreference(DEVICE_PREF_KEYS.projectsExpanded);
    if (stored) queueMicrotask(() => setExpandedProjectId(stored));
  }, []);
  const setExpandedProject = useCallback((id: string | null) => {
    setExpandedProjectId(id);
    writeDevicePreference(DEVICE_PREF_KEYS.projectsExpanded, id || null);
  }, []);

  // Projects and every task's light row, both kept current by the unified
  // stream: task_changed writes changed rows in place (TASK-3987) and
  // project_changed (TASK-1402) reloads both.
  const textSearch = useTaskTextMatches(debouncedSearch);
  const { projects, unassigned, isLoading, isFetching, error, refresh } = useProjectTasks(textSearch.matches);
  const unassignedTasks = useMemo(() => unassigned.slice(0, UNASSIGNED_LIMIT), [unassigned]);
  // The label filter and the search's `label:` terms narrow alike; the rest of the search is words.
  const { label } = useLabelFilter();
  const { labels, text: searchText } = useMemo(() => {
    const parsed = parseLabelQuery(debouncedSearch);
    return label ? { ...parsed, labels: normalizeLabels([...parsed.labels, label]) } : parsed;
  }, [debouncedSearch, label]);
  const hasSearch = searchText.trim().length > 0 || labels.length > 0;
  // A linked task stays visible whatever the status filter says, until it has been shown.
  const { targetTaskId, exemptTaskId, handleTargetReached } = useTaskDeepLinks({ projects, unassignedTasks, setExpandedProject });

  const statusFilteredProjects = useMemo(
    () => projects
      .filter((project) => projectMatchesStatusFilter(project, statusFilter, exemptTaskId))
      .map((project) => ({
        ...project,
        tasks: filterTasksByStatus(project.tasks, statusFilter, exemptTaskId),
      })),
    [projects, statusFilter, exemptTaskId]
  );

  const filteredProjects = useMemo(
    () =>
      filterProjects(withLabels(statusFilteredProjects, labels), searchText),
    [statusFilteredProjects, labels, searchText]
  );

  const filteredUnassignedTasks = useMemo(() => {
    const base = filterTasks(tasksWithLabels(filterTasksByStatus(unassignedTasks, statusFilter, exemptTaskId), labels), searchText);
    if (taskSortMode === "recent") {
      return [...base].sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
    }
    return base;
  }, [unassignedTasks, statusFilter, exemptTaskId, labels, searchText, taskSortMode]);

  const openProject = projects.find((project) => project.id === expandedProjectId) ?? null;
  const noVisibleTasks = !isLoading && !error && filteredProjects.length === 0 && filteredUnassignedTasks.length === 0;
  const refreshProjects = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: PROJECT_LIST_QUERY.queryKey });
  }, [queryClient]);

  const toggleProject = useCallback((id: string) => {
    setExpandedProject(expandedProjectId === id ? null : id);
  }, [expandedProjectId, setExpandedProject]);

  const handleOpenTaskContextMenu = useCallback((task: ProjectTask, position: { x: number; y: number }) => {
    const menuWidth = 260;
    const menuHeight = 140;
    setTaskContextMenu({
      task,
      x: Math.max(8, Math.min(position.x, window.innerWidth - menuWidth - 8)),
      y: Math.max(8, Math.min(position.y, window.innerHeight - menuHeight - 8)),
    });
  }, []);

  const { mutate: editTask } = useTaskMutation((_edit, _message, err) => notifyRequestFailure(err, "Couldn't move the task", { source: "Tasks" }));
  const handleMoveTask = useCallback((id: string, projectId: string | null) => editTask({ id, projectId }), [editTask]);
  const { dragOver: unassignedDragOver, dropHandlers } = useTaskDrop(null, (taskId) => handleMoveTask(taskId, null));

  return (
    <>
      <ToolsPageShell
        header={null}
      >
        {/* ── Projects grid ── */}
        <DataPanel
          title={error ? "Projects" : `Projects (${filteredProjects.length})`}
          loading={isLoading}
          error={error?.message ?? null}
          onRetry={() => void refresh()}
          retrying={isFetching}
          empty={!isLoading && !hasSearch && projects.length === 0 && unassignedTasks.length === 0}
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
                onUpdated={refreshProjects}
                onTaskDropped={handleMoveTask}
                onOpenTaskContextMenu={handleOpenTaskContextMenu}
                targetTaskId={targetTaskId}
                onTargetReached={handleTargetReached}
                searchQuery={searchText}
                statusFilterActive={statusFilter !== "all"}
                sortMode={taskSortMode}
                viewMode={viewMode}
              />
            ))}
          </div>
        </DataPanel>

        {textSearch.state === "error" && (
          <div className="mt-4 flex items-center gap-2 text-caption text-amber-300/80">
            <span>Couldn&apos;t search full descriptions, so some tasks may be missing.</span>
            <button type="button" onClick={textSearch.retry} className="underline underline-offset-2 hover:text-amber-200">Retry</button>
          </div>
        )}

        {hasSearch && textSearch.state !== "pending" && filteredProjects.length === 0 && filteredUnassignedTasks.length === 0 && (
          <div className="mt-4 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-6 text-center">
            <p className="text-body font-medium text-white/70">
              {searchText.trim() ? <>No results for &quot;{searchQuery}&quot;</> : <>No {statusFilter === "all" ? "" : `${statusFilter} `}tasks labeled {labels.map((l) => `“${l}”`).join(" and ")}</>}
            </p>
            <p className="mt-1 text-caption text-white/40">
              {searchText.trim()
                ? "Try searching by project name, task title, short id, description, label, or status."
                : "Try switching to All, or pick another label."}
            </p>
          </div>
        )}

        {!hasSearch && noVisibleTasks && (
          <div className="mt-4 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-6 text-center">
            <p className="text-body font-medium text-white/70">
              {statusFilter === "open"
                ? "No open tasks"
                : statusFilter === "closed"
                  ? "No closed tasks"
                  : "No tasks"}
            </p>
            <p className="mt-1 text-caption text-white/40">
              {statusFilter === "open"
                ? "Try switching the filter to Closed or All to see archived work."
                : statusFilter === "closed"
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
          {...dropHandlers}
        >
          <DataPanel
            title={error ? "Unassigned Tasks" : unassignedHeading(filteredUnassignedTasks.length, unassignedTasks.length, unassigned.length)}
            loading={isLoading}
            error={error?.message ?? null}
            onRetry={() => void refresh()}
            retrying={isFetching}
            empty={!isLoading && filteredUnassignedTasks.length === 0}
            emptyTitle={
              statusFilter === "open"
                ? "No open unassigned tasks"
                : statusFilter === "closed"
                  ? "No closed unassigned tasks"
                  : "No unassigned tasks"
            }
            emptyDescription={
              statusFilter === "open"
                ? "All open tasks are assigned to projects"
                : statusFilter === "closed"
                  ? "No archived unassigned tasks"
                  : "All tasks are assigned to projects"
            }
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between mb-1">
                {/* Only card rows drag, and their grip shows from sm up. */}
                {viewMode !== "grid" && <span className="hidden text-caption text-white/35 sm:inline">Drag project tasks here to unassign</span>}
                <button
                  type="button"
                  onClick={() => setShowCreateTask(true)}
                  className="ml-auto inline-flex items-center gap-1 text-caption text-blue-400 hover:text-blue-300 transition"
                >
                  <Plus className="h-3 w-3" /> New task
                </button>
              </div>
              <QuickAddTask />
              {viewMode === "grid" && filteredUnassignedTasks.length > 0 ? (
                <TaskDataGrid tasks={filteredUnassignedTasks} searchQuery={searchText} maxHeightClass="max-h-[60vh]" />
              ) : (
                filteredUnassignedTasks.map((task) => (
                  <TaskRow key={task.id} task={task} targetTaskId={targetTaskId} onTargetReached={handleTargetReached} searchQuery={searchText} onOpenAppContextMenu={handleOpenTaskContextMenu} />
                ))
              )}
            </div>
          </DataPanel>
        </div>
      </ToolsPageShell>

      {taskContextMenu && (
        <TaskSendMenu menu={taskContextMenu} openProject={openProject} onMove={handleMoveTask} onClose={closeTaskContextMenu} />
      )}

      {showCreateProject && (
        <ProjectCreateDialog
          onClose={() => setShowCreateProject(false)}
          onCreated={refreshProjects}
        />
      )}

      {showCreateTask && (
        <TaskCreateDialog
          projects={projects}
          onClose={() => setShowCreateTask(false)}
        />
      )}
    </>
  );
}