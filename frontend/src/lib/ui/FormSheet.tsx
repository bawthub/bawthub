"use client";

import type { ReactNode } from "react";
import { X } from "lucide-react";
import { useBackClosesViewer } from "@/lib/navigationGuard";
import { Button } from "./Button";
import { PopupShell } from "./PopupShell";

/**
 * Bottom sheet on mobile, centered dialog on desktop. Shared by the Models
 * catalog editors and the Integrations detail view so both read as one system.
 * The browser's Back closes it.
 * `toolbar` renders pinned under the header (tabs, filters) outside the scroller, `footer` under it.
 */
export function FormSheet({ title, description, icon, toolbar, footer, onClose, children, bodyClassName = "flex-1 p-4 sm:p-6 lg:p-8", keyboardViewport }: {
  title: string; description: ReactNode; icon?: ReactNode; toolbar?: ReactNode; footer?: ReactNode; onClose: () => void; children: ReactNode;
  /** The scroller's size and padding; give it a height when filtering must not resize the sheet. */
  bodyClassName?: string;
  /** Keep the sheet above a phone's keyboard. */
  keyboardViewport?: boolean;
}) {
  useBackClosesViewer();
  return <PopupShell label={title} presentation="sheet" onClose={onClose} keyboardViewport={keyboardViewport}
    overlayClassName="bg-slate-950/75 backdrop-blur-[3px]" panelClassName="!bg-slate-950">
      <div className="flex-none border-b border-white/10 bg-white/[0.025] px-4 py-4 sm:px-6">
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/15 sm:hidden" />
        <div className="flex items-start gap-3">{icon}<div className="min-w-0 flex-1"><h2 className="text-title font-semibold text-white">{title}</h2><div className="mt-1 text-caption leading-relaxed text-white/40">{description}</div></div><Button variant="icon" onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></Button></div>
        {toolbar ? <div className="mt-4">{toolbar}</div> : null}
      </div>
      <div className={`min-h-0 overflow-y-auto overscroll-contain ${bodyClassName}`}>
        {children}
      </div>
      {footer ? <div className="flex flex-none flex-wrap items-center gap-2 border-t border-white/10 px-4 py-3 sm:px-6">{footer}</div> : null}
  </PopupShell>;
}
