"use client";

// TASK-3015: the board with no tasks at all. One panel that says what tasks
// are and how to start one, instead of five empty columns.

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ListTodo, Plus } from "lucide-react";
import { agentsApi } from "@/app/tasks/api";
import TaskCreateDialog from "../_components/TaskCreateDialog";
import { TASKS_GRID_QUERY_KEY } from "../_components/useTasksGrid";

export function BoardEmptyState() {
  const [creating, setCreating] = useState(false);
  const queryClient = useQueryClient();
  const { data: projects } = useQuery({
    queryKey: ["agent-projects-detail"],
    queryFn: () => agentsApi.listProjects({ detail: true }),
    staleTime: 30_000,
    enabled: creating,
  });
  return (
    <div className="flex min-h-0 flex-1 items-start justify-center px-2 pt-6 sm:pt-12">
      <section
        aria-labelledby="board-empty-title"
        className="w-full max-w-lg rounded-2xl border border-white/[0.08] bg-white/[0.025] px-5 py-8 text-center sm:px-8"
      >
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-cyan-200">
          <ListTodo className="h-6 w-6" aria-hidden />
        </div>
        <h2 id="board-empty-title" className="text-title font-semibold text-white/90">No tasks yet</h2>
        <p className="mx-auto mt-2 max-w-md text-body leading-6 text-white/60">
          A task is a piece of work you or your bots keep track of here, from To do to Done. Ask a bot in chat to take something on, or add one yourself.
        </p>
        <button
          type="button"
          onClick={() => setCreating(true)}
          className="mx-auto mt-5 inline-flex min-h-11 items-center gap-2 rounded-lg border border-cyan-300/30 bg-cyan-300/10 px-4 text-label font-semibold text-cyan-100 transition-colors hover:bg-cyan-300/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60"
        >
          <Plus className="h-4 w-4" aria-hidden /> New task
        </button>
      </section>
      {creating && (
        <TaskCreateDialog
          projects={projects ?? []}
          onClose={() => setCreating(false)}
          onCreated={() => void queryClient.invalidateQueries({ queryKey: TASKS_GRID_QUERY_KEY })}
        />
      )}
    </div>
  );
}
