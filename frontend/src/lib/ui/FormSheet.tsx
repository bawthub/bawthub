"use client";

import type { ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "./Button";
import { PopupShell } from "./PopupShell";

/**
 * Bottom sheet on mobile, centered dialog on desktop. Shared by the Models
 * catalog editors and the Integrations detail view so both read as one system.
 * `toolbar` renders pinned under the header (tabs, filters) outside the scroller.
 */
export function FormSheet({ title, description, icon, toolbar, onClose, children, zClassName = "z-[100]" }: {
  title: string; description: ReactNode; icon?: ReactNode; toolbar?: ReactNode; onClose: () => void; children: ReactNode;
  zClassName?: string;
}) {
  return <PopupShell label={title} presentation="sheet" onClose={onClose} zClassName={zClassName}
    overlayClassName="bg-slate-950/75 backdrop-blur-[3px]" panelClassName="!bg-slate-950">
      <div className="flex-none border-b border-white/10 bg-white/[0.025] px-4 py-4 sm:px-6">
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/15 sm:hidden" />
        <div className="flex items-start gap-3">{icon}<div className="min-w-0 flex-1"><h2 className="text-title font-semibold text-white">{title}</h2><div className="mt-1 text-caption leading-relaxed text-white/40">{description}</div></div><Button variant="icon" onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></Button></div>
        {toolbar ? <div className="mt-4">{toolbar}</div> : null}
      </div>
      <div className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6 lg:p-8">
        {children}
      </div>
  </PopupShell>;
}
