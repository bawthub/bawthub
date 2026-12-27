import { useEffect } from "react";
import { type ProjectTask, type ProjectWithTasks } from "./projectsView";
import { PopupPortal } from "@/lib/ui/ViewportOverlay";
import { pushOverlayEscape } from "@/lib/ui/overlayStack";
import { useTaskLoad } from "../_components/TaskLoad";

export interface TaskSendMenuState {
  task: ProjectTask;
  x: number;
  y: number;
}

/** A task's right-click menu: sends it to the project that is open. */
export function TaskSendMenu({ menu, openProject, onMove, onClose }: {
  menu: TaskSendMenuState;
  openProject: ProjectWithTasks | null;
  onMove: (taskId: string, projectId: string) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const releaseEscape = pushOverlayEscape(window, onClose);
    document.addEventListener("click", onClose);
    window.addEventListener("scroll", onClose, true);
    window.addEventListener("resize", onClose);
    return () => {
      releaseEscape();
      document.removeEventListener("click", onClose);
      window.removeEventListener("scroll", onClose, true);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);

  // The open row does the reading; a menu already up closes if its task turns out to be gone.
  const { missing } = useTaskLoad(menu.task.id, false);
  useEffect(() => {
    if (missing) onClose();
  }, [missing, onClose]);

  const send = () => {
    if (openProject && menu.task.projectId !== openProject.id) onMove(menu.task.id, openProject.id);
    onClose();
  };

  return (
    <PopupPortal>
    <div
      className="fixed z-popup min-w-[260px] rounded-xl border border-white/15 bg-slate-900/95 p-2 shadow-2xl backdrop-blur"
      style={{ left: menu.x, top: menu.y }}
      onClick={(event) => event.stopPropagation()}
    >
      <p className="px-2 pb-1 text-caption uppercase tracking-[0.12em] text-white/55">
        Quick Send
      </p>
      <button
        type="button"
        onClick={() => send()}
        disabled={!openProject || menu.task.projectId === openProject.id}
        className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-body transition ${
          !openProject || menu.task.projectId === openProject.id
            ? "cursor-not-allowed text-white/35"
            : "text-white/85 hover:bg-white/10"
        }`}
      >
        <span>{openProject ? `Send to ${openProject.name}` : "Expand a project first"}</span>
        {openProject && menu.task.projectId === openProject.id ? (
          <span className="text-caption text-white/35">Current</span>
        ) : null}
      </button>
    </div>
    </PopupPortal>
  );
}
