import { useState, useCallback } from "react";
import { TASK_DRAG_TYPE } from "../_components/TaskRow";

/** A place tasks are dropped on to move them: a project, or null for unassigned. */
export function useTaskDrop(projectId: string | null, onMove: (taskId: string) => void) {
  const [dragOver, setDragOver] = useState(false);

  const onDragOver = useCallback((e: React.DragEvent) => {
    if (e.dataTransfer.types.includes(TASK_DRAG_TYPE)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setDragOver(true);
    }
  }, []);

  const onDragLeave = useCallback((e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false);
  }, []);

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const raw = e.dataTransfer.getData(TASK_DRAG_TYPE);
    if (!raw) return;
    const data = JSON.parse(raw) as { taskId: string; sourceProjectId: string | null };
    if (data.sourceProjectId === projectId) return;
    onMove(data.taskId);
  }, [projectId, onMove]);

  return { dragOver, dropHandlers: { onDragOver, onDragLeave, onDrop } };
}
