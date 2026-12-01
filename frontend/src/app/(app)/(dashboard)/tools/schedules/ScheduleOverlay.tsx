import { useEffect, useRef, type ReactNode } from "react";
import { PopupShell } from "@/lib/ui/PopupShell";

/** Full-screen work surface; keep the schedule list mounted at its scroll position. */
export default function ScheduleOverlay({ children, onClose, title }: { children: ReactNode; onClose: () => void; title: string }) {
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
      zClassName="z-[900]" panelClassName="schedules !bg-slate-950">
      {children}
    </PopupShell>
  );
}
