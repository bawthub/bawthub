"use client";

import { create } from "zustand";

interface TaskModalStore {
  /** Real DB id of the task whose detail popup is open, or null when closed. */
  taskId: string | null;
  /** Open the shared task detail popup for the given task id. */
  openTask: (taskId: string) => void;
  /** Close the popup. */
  closeTask: () => void;
}

/**
 * Single source of truth for "which task detail popup is open".
 *
 * The shared <TaskModal> is mounted exactly once at the app root via
 * <GlobalTaskModal>. Every place that used to navigate to /tasks/tasks/<id>
 * (the all-tasks grid, the overview "needs attention" panel, the activity
 * feed, the notification center) instead calls openTask(id) so the popup
 * opens in place without leaving the current page.
 *
 * Keyed on the real DB id (cuid), which is what agentsApi.getTask expects.
 */
export const useTaskModalStore = create<TaskModalStore>((set) => ({
  taskId: null,
  openTask: (taskId) => set({ taskId }),
  closeTask: () => set({ taskId: null }),
}));
