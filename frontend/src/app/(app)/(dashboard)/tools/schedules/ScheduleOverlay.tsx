import { useEffect, useRef, type ReactNode } from "react";
import { useBackClosesViewer } from "@/lib/navigationGuard";
import { PopupShell } from "@/lib/ui/PopupShell";

/** Full-screen work surface; keep the schedule list mounted at its scroll position. Back does what Escape does. */
export default function ScheduleOverlay({ children, onClose, title }: { children: ReactNode; onClose: () => void; title: string }) {
  useBackClosesViewer();
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const background = document.querySelector<HTMLElement>("main.schedules");
    const wasInert = background?.inert ?? false;
    if (background) background.inert = true;
    panel.current?.querySelector<HTMLElement>("input, button")?.focus({ preventScroll: true });
    return () => { if (background) background.inert = wasInert; };
  }, []);
  return (
    <PopupShell label={title} presentation="fullscreen" onClose={onClose} panelRef={panel}
      panelClassName="schedules !bg-slate-950">
      {children}
    </PopupShell>
  );
}
