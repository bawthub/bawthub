"use client";

import { useLocation } from "react-router-dom";
import MainMenuSubNav from "@/app/MainMenuSubNav";
import { tasksPageToolbar } from "./TasksToolbar";

/**
 * The Tasks section bar: the section's pages as tabs under the app nav, then
 * the current page's own options (TasksToolbar) on the same row (TASK-1514).
 */
export default function TasksSubNav() {
  const { pathname } = useLocation();
  const toolbar = tasksPageToolbar(pathname);
  if (!toolbar) return <MainMenuSubNav destinationKey="tasks" />;
  const { Controls, label, foldSteps } = toolbar;
  return (
    <MainMenuSubNav
      destinationKey="tasks"
      controls={<Controls />}
      controlSteps={foldSteps}
      controlsLabel={label}
    />
  );
}
