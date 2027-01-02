"use client";

import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FileText, RotateCw } from "lucide-react";
import PageShell from "@/app/_components/PageShell";
import FullFileViewer from "@/app/diffs/FullFileViewer";
import FullFileModal from "@/app/diffs/FullFileModal";
import { useToolsPageControls } from "@/app/tools/toolsPageControls";
import { filesystemFileSource } from "@/app/diffs/fullFileSource";
import { useRepoWorkspaceLayout } from "../useRepoWorkspaceLayout";
import FileTree from "@/app/diffs/FileTree";
import { WORKSPACE_HEIGHT } from "../pageScroll";

export default function FilesBrowser() {
  const [selected, setSelected] = useState<string | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const { containerRef, layout } = useRepoWorkspaceLayout();
  const source = useMemo(() => selected ? filesystemFileSource(selected) : null, [selected]);
  const qc = useQueryClient();
  // Refresh sits in the page header row with every other page's controls (TASK-2168).
  useToolsPageControls("/repos/files", {
    actions: [{
      label: "Refresh", Icon: RotateCw,
      onClick: () => {
        void qc.invalidateQueries({ queryKey: ["repo-files-tree"] });
        if (source) void qc.invalidateQueries({ queryKey: ["full-file", source.key] });
      },
    }],
  });
  if (layout === "workspace" && mobileOpen) setMobileOpen(false);
  // The desktop workspace fills the viewport; on a phone the tree scrolls with
  // the page, so the section bar rolls up under the app nav like Tasks (TASK-2500).
  const workspace = layout === "workspace";
  return <PageShell className="min-w-0 pt-0" noScrollButton flushTop>
    <div ref={containerRef} className={`flex min-w-0 flex-col ${workspace ? `${WORKSPACE_HEIGHT} min-h-0` : ""}`}>
      {/* The Files tab already names the page; one line says what it shows. */}
      <p className="min-w-0 shrink-0 px-1 pt-2 text-caption text-white/55">
        <span className="font-medium text-sky-200/75">Read-only</span> · every file in your repos folder, hidden and ignored entries included; symlinks shown, not followed.
      </p>
      <div className={`flex min-w-0 gap-2 py-2 ${workspace ? "min-h-0 flex-1" : ""}`}>
        <aside aria-label="File browser" style={workspace ? { width: 320 } : undefined}
          className={`flex min-w-0 flex-col rounded-xl border border-sky-200/15 bg-slate-900/45 ${workspace ? "min-h-0 shrink-0 overflow-hidden" : "flex-1 overflow-clip"}`}>
          <FileTree pageScroll={!workspace} selected={selected} onSelect={(path) => { setSelected(path); if (layout === "mobile") setMobileOpen(true); }} />
        </aside>
        {layout === "workspace" && <main aria-label="File contents" className="min-h-0 min-w-0 flex-1 overflow-hidden rounded-xl border border-sky-200/15">
          {source ? <FullFileViewer source={source} /> : <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-body text-white/50">
            <FileText aria-hidden className="h-7 w-7 text-sky-200/40" />Select a file to read its current contents.<span className="text-caption">No Git registration or working-tree changes required.</span>
          </div>}
        </main>}
      </div>
      {layout === "mobile" && mobileOpen && source && <FullFileModal source={source} onClose={() => setMobileOpen(false)} />}
    </div>
  </PageShell>;
}
