"use client";

import { useState, useCallback, useMemo } from "react";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  rectSortingStrategy,
  useSortable,
  arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useQueryClient } from "@tanstack/react-query";
import { GripVertical } from "lucide-react";
import TaskRow from "./TaskRow";
import { agentsApi } from "@/app/tasks/api";
import { MOUSE_DRAG_START_PX } from "@/lib/mouseDragStart";
import { notifyRequestFailure } from "@/lib/notifications/notifyRequestFailure";
import { changeCachedTasks } from "@/app/tasks/taskEdits";
import { createReorderReconciler } from "./reorderReconciler";
import type { ProjectTask, TaskSortMode } from "../projects/projectsView";

function SortableTaskItem({
  task,
  targetTaskId,
  onTargetReached,
  searchQuery,
  onOpenAppContextMenu,
  expanded,
  onExpandChange,
  allowDrag,
  dependencyWarning,
}: {
  task: ProjectTask;
  targetTaskId?: string | null;
  onTargetReached?: () => void;
  searchQuery?: string;
  onOpenAppContextMenu?: (task: ProjectTask, position: { x: number; y: number }) => void;
  expanded: boolean;
  onExpandChange: (expanded: boolean) => void;
  allowDrag: boolean;
  dependencyWarning?: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id, disabled: !allowDrag });

  const style = {
    // Position only: the strategy also scales a row to the slot it moves into, which squashes its text.
    transform: CSS.Translate.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    zIndex: isDragging ? 50 : undefined,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`relative min-w-0 ${expanded ? "lg:col-span-2" : ""}`}
    >
      <TaskRow
        task={task}
        targetTaskId={targetTaskId}
        onTargetReached={onTargetReached}
        searchQuery={searchQuery}
        onOpenAppContextMenu={onOpenAppContextMenu}
        onExpandChange={onExpandChange}
        dependencyWarning={dependencyWarning}
      />

      {allowDrag && (
        <button
          type="button"
          className="absolute bottom-2.5 right-2.5 z-20 inline-flex items-center gap-1 rounded-md border border-white/[0.05] p-1.5 text-white/15 transition hover:border-white/15 hover:text-white/40 cursor-grab active:cursor-grabbing"
          style={{ touchAction: "none", WebkitUserSelect: "none", userSelect: "none" }}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          {...attributes}
          {...listeners}
          aria-label="Reorder task"
          title="Hold and drag to reorder"
        >
          <GripVertical className="h-3.5 w-3.5" />
          <span className="sm:hidden text-caption font-medium uppercase tracking-wide">Drag</span>
        </button>
      )}
    </div>
  );
}

export default function SortableTaskList({
  tasks,
  projectId,
  targetTaskId,
  onTargetReached,
  searchQuery,
  onOpenAppContextMenu,
  sortMode = "manual",
}: {
  tasks: ProjectTask[];
  projectId: string;
  targetTaskId?: string | null;
  onTargetReached?: () => void;
  searchQuery?: string;
  onOpenAppContextMenu?: (task: ProjectTask, position: { x: number; y: number }) => void;
  sortMode?: TaskSortMode;
}) {
  const queryClient = useQueryClient();
  const allowDrag = sortMode === "manual";
  const [items, setItems] = useState(tasks);
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(
    targetTaskId ?? null,
  );
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [overTaskId, setOverTaskId] = useState<string | null>(null);
  const [reorders] = useState(() => createReorderReconciler<ProjectTask[]>());

  // Mirror the `tasks` prop into local state during render (the recommended
  // React pattern for resetting state when a prop changes). useEffect →
  // setState would trigger react-hooks/set-state-in-effect.
  const [prevTasksRef, setPrevTasksRef] = useState(tasks);
  if (prevTasksRef !== tasks) {
    setPrevTasksRef(tasks);
    setItems(tasks);
  }

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: MOUSE_DRAG_START_PX } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 120, tolerance: 12 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const dependencyWarningTaskId = useMemo(() => {
    if (!allowDrag || !activeTaskId || !overTaskId || activeTaskId === overTaskId) return null;
    const oldIndex = items.findIndex((task) => task.id === activeTaskId);
    const newIndex = items.findIndex((task) => task.id === overTaskId);
    if (oldIndex === -1 || newIndex === -1 || newIndex >= oldIndex) return null;

    const activeTask = items[oldIndex];
    if (!activeTask) return null;
    const dependsOnIds = new Set(activeTask.dependsOn.map((dep) => dep.id));
    if (!dependsOnIds.has(overTaskId)) return null;

    return activeTaskId;
  }, [allowDrag, activeTaskId, overTaskId, items]);

  const handleDragOver = useCallback((event: DragOverEvent) => {
    if (!allowDrag) return;
    setOverTaskId(event.over?.id ? String(event.over.id) : null);
  }, [allowDrag]);

  const handleDragEnd = useCallback(async (event: DragEndEvent) => {
    setActiveTaskId(null);
    setOverTaskId(null);
    if (!allowDrag) return;

    const { active, over } = event;
    if (!over || active.id === over.id) return;

    // Side effects stay out of the setItems updater: StrictMode runs updaters
    // twice, which would send the reorder twice.
    const oldIndex = items.findIndex((task) => task.id === active.id);
    const newIndex = items.findIndex((task) => task.id === over.id);
    if (oldIndex === -1 || newIndex === -1) return;
    const reordered = arrayMove(items, oldIndex, newIndex);
    setItems(reordered);

    reorders.begin(items, reordered);
    // The grid holds the new order too, so another task's change arriving
    // before the server answers doesn't put the old order back.
    const positions = new Map(reordered.map((task, i) => [task.id, items[i].position]));
    const undoOrder = changeCachedTasks(queryClient, ({ id }) => positions.has(id) ? { position: positions.get(id) } : null);

    const settle = (ok: boolean) => {
      const done = reorders.settle(ok);
      if (!done) return; // other reorders still outstanding
      if (done.restore) setItems(done.restore);
    };
    void agentsApi
      .reorderTasks(projectId, reordered.map((task) => task.id))
      .then(
        () => settle(true),
        (err) => {
          console.error("Failed to reorder tasks:", err);
          notifyRequestFailure(err, "Couldn't save the new order", { source: "Tasks" });
          undoOrder();
          settle(false);
        },
      );
  }, [allowDrag, items, projectId, queryClient, reorders]);

  if (!allowDrag) {
    return (
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-2">
        {items.map((task) => (
          <TaskRow
            key={task.id}
            task={task}
            targetTaskId={targetTaskId}
            onTargetReached={onTargetReached}
            searchQuery={searchQuery}
            onOpenAppContextMenu={onOpenAppContextMenu}
            onExpandChange={(isExpanded) =>
              setExpandedTaskId((prev) =>
                isExpanded ? task.id : prev === task.id ? null : prev
              )
            }
          />
        ))}
      </div>
    );
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={(event) => setActiveTaskId(String(event.active.id))}
      onDragOver={handleDragOver}
      onDragEnd={handleDragEnd}
      onDragCancel={() => {
        setActiveTaskId(null);
        setOverTaskId(null);
      }}
    >
      <SortableContext items={items.map((task) => task.id)} strategy={rectSortingStrategy}>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-2">
          {items.map((task) => (
            <SortableTaskItem
              key={task.id}
              task={task}
              targetTaskId={targetTaskId}
              onTargetReached={onTargetReached}
              searchQuery={searchQuery}
              onOpenAppContextMenu={onOpenAppContextMenu}
              expanded={expandedTaskId === task.id}
              onExpandChange={(isExpanded) =>
                setExpandedTaskId((prev) =>
                  isExpanded ? task.id : prev === task.id ? null : prev
                )
              }
              allowDrag={allowDrag}
              dependencyWarning={dependencyWarningTaskId === task.id}
            />
          ))}
        </div>
      </SortableContext>
    </DndContext>
  );
}
