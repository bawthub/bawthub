"use client";

import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import { X } from "lucide-react";
import { PopupShell } from "@/lib/ui";

/**
 * Project details on the shared popup shell. Phones get the full-screen
 * popup (safe-area header, internal scroll); desktop keeps the deliberate
 * right-side slide-over with its drag-to-resize edge.
 */
export default function ProjectDetailsDrawer({
  title,
  subtitle,
  onClose,
  children,
}: {
  title: string;
  subtitle?: string | null;
  onClose: () => void;
  children: ReactNode;
}) {
  const [panelWidth, setPanelWidth] = useState<number | null>(null);
  const resizingRef = useRef(false);

  return (
    <PopupShell
      onClose={onClose}
      labelledBy="project-details-title"
      zClassName="z-[100]"
      overlayClassName="bg-black/50 backdrop-blur-sm animate-fade-in"
      presentation="drawer"
      /* A drag-resized width applies from sm up only, so a phone-width window stays full screen. */
      panelClassName={`animate-slide-in-right ${panelWidth ? "sm:w-[var(--project-drawer-w)]" : "sm:w-[560px] lg:w-[640px]"}`}
      panelStyle={panelWidth ? ({ "--project-drawer-w": `${panelWidth}px` } as CSSProperties) : undefined}
      dataAttribute="project-details"
    >
      {/* Resize handle (desktop) */}
      <div
        className="group absolute inset-y-0 left-0 z-20 -ml-1 hidden w-2 cursor-col-resize items-center justify-center sm:flex"
        aria-hidden="true"
        onMouseDown={(e) => {
          e.preventDefault();
          resizingRef.current = true;
          const startX = e.clientX;
          const startW = (e.currentTarget.parentElement as HTMLElement).offsetWidth;
          const onMove = (ev: MouseEvent) => {
            if (!resizingRef.current) return;
            const delta = startX - ev.clientX;
            setPanelWidth(Math.max(360, Math.min(window.innerWidth * 0.85, startW + delta)));
          };
          const onUp = () => {
            resizingRef.current = false;
            document.removeEventListener("mousemove", onMove);
            document.removeEventListener("mouseup", onUp);
            document.body.style.cursor = "";
            document.body.style.userSelect = "";
          };
          document.addEventListener("mousemove", onMove);
          document.addEventListener("mouseup", onUp);
          document.body.style.cursor = "col-resize";
          document.body.style.userSelect = "none";
        }}
      >
        <div className="h-8 w-1 rounded-full bg-white/15 transition group-hover:bg-white/30" />
      </div>
      <div className="z-10 flex shrink-0 items-center justify-between border-b border-[var(--border-default)] px-5 py-4">
        <div className="min-w-0">
          <h3 id="project-details-title" className="text-body font-semibold text-[var(--text-primary)]">{title}</h3>
          {subtitle && <p className="mt-0.5 truncate text-caption text-[var(--text-tertiary)]">{subtitle}</p>}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="touch-target ml-3 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-[var(--border-default)] text-[var(--text-tertiary)] transition hover:bg-[var(--surface-2)] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/60 sm:h-9 sm:w-9"
          aria-label="Close"
          title="Close (Esc)"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-5">{children}</div>
    </PopupShell>
  );
}
