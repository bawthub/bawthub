"use client";

import ToolsSubNav from "@/app/tools/ToolsSubNav";

/**
 * Repos' section bar (Changes · Files) with each page's header row beneath it
 * (TASK-2168), the same chrome as Bots, Ops and Settings.
 */
export default function ReposLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <>
    <ToolsSubNav />
    {children}
  </>;
}
