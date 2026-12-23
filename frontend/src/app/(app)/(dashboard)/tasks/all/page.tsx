"use client";

import nextDynamic from "@/lib/lazyImport";
import ToolsPageShell from "../../tools/_components/ToolsPageShell";
import PageHeader from "../../tools/_components/PageHeader";

// AG Grid touches browser-only APIs — never server-render it.
const AllTasksGrid = nextDynamic(() => import("../_components/AllTasksGrid"), {
  ssr: false,
  loading: () => <div className="px-4 py-10 text-center text-body text-white/40">Loading grid…</div>,
});

// Entirely interactive page — skip prerender.
export const dynamic = "force-dynamic";

export default function AllTasksPage() {
  return (
    <ToolsPageShell
      header={
        <PageHeader
          title="All Tasks"
          description="Find a task by name, ID, project, or agent. Select a row to open it here."
        />
      }
    >
      <div className="min-h-[420px] task-grid:h-[calc(100dvh-150px-var(--ops-strip-offset,0px))]">
        <AllTasksGrid />
      </div>
    </ToolsPageShell>
  );
}
