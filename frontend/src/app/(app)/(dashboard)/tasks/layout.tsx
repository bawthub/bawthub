"use client";

import { useLocation } from "react-router-dom";
import TasksSubNav from "./TasksSubNav";
import PageShell from "@/app/_components/PageShell";
import { TasksViewProvider, useTasksView } from "./TasksViewContext";

export default function AgentsLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <TasksViewProvider>
      <TasksLayoutShell>{children}</TasksLayoutShell>
    </TasksViewProvider>
  );
}

/**
 * Inner shell — must live inside <TasksViewProvider> so it can read mode.
 * Two nav levels: the app nav, then the Tasks section bar (TasksSubNav,
 * portaled under the app nav): the Tasks tabs and the current page's own
 * options on one row (TASK-1514).
 *
 * The Relay grid page opts into edge-to-edge (drops PageShell's padding and
 * max-width) so the card wall paints flush with the viewport. All other
 * /tasks sub-routes keep the padded shell.
 */
function TasksLayoutShell({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  const { mode } = useTasksView();
  const edgeToEdge = pathname === "/tasks/relay" && mode === "grid";

  return (
    <div className="tools-surface">
      <PageShell className="pt-2" edgeToEdge={edgeToEdge}>
        <TasksSubNav />
        {children}
      </PageShell>
    </div>
  );
}
