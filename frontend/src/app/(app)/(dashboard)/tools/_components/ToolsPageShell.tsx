"use client";

import clsx from "clsx";
import type { ReactNode } from "react";
import { SaveBarScope } from "@/lib/ui/SaveBar";

export default function ToolsPageShell({
  children,
  header,
  kpis,
  sidebar,
  className,
  contentClassName,
  mainClassName,
  sidebarClassName,
  mainId = "tools-main-content",
}: {
  children: ReactNode;
  header: ReactNode;
  kpis?: ReactNode;
  sidebar?: ReactNode;
  className?: string;
  contentClassName?: string;
  mainClassName?: string;
  sidebarClassName?: string;
  mainId?: string;
}) {
  // Every tools page gets one save bar (TASK-3230); editors register into it.
  return (
    <SaveBarScope>
    <div className={clsx("min-h-0 flex flex-col gap-4 pb-6", className)}>
      <a
        href={`#${mainId}`}
        className="sr-only rounded-xl border border-cyan-300/30 bg-slate-950/95 px-3 py-2 text-body text-cyan-100 focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:outline-none focus:ring-2 focus:ring-cyan-400/50"
      >
        Skip to content
      </a>

      {header}
      {kpis}

      <div className={clsx("tools-page-shell-grid grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-12", contentClassName)}>
        <main
          id={mainId}
          className={clsx(
            "tools-page-shell-main",
            sidebar ? "min-h-0 min-w-0 xl:col-span-8" : "min-h-0 min-w-0 xl:col-span-12",
            mainClassName
          )}
        >
          {children}
        </main>
        {sidebar ? (
          <aside className={clsx("tools-page-shell-sidebar min-h-0 min-w-0 xl:col-span-4", sidebarClassName)} aria-label="Activity rail">
            {sidebar}
          </aside>
        ) : null}
      </div>
    </div>
    </SaveBarScope>
  );
}
