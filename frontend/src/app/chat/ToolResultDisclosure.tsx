"use client";

import React, { useState } from "react";
import { Maximize2 } from "lucide-react";
import { useAppStore } from "@/lib/useAppStore";
import { toolResultNeedsInspector, type ToolResultMeta } from "./activity/toolResultApi";
import ToolResultInspector from "./ToolResultInspector";
import { useChatPaneBot } from "./chatPaneBot";
import { useCompleteToolResult } from "./toolResults/useCompleteToolResult";
import { useToolFullView } from "./toolFullView";

interface ToolResultDisclosureProps {
  meta?: ToolResultMeta;
  title: string;
}

export default function ToolResultDisclosure({ meta, title }: ToolResultDisclosureProps) {
  const [open, setOpen] = useState(false);
  // Records are read under the pane's bot, not the global selection.
  const botId = useChatPaneBot();
  const userId = useAppStore((state) => state.selectedUser);
  // Read-only: whichever body fetched the complete result decides the marker.
  const full = useCompleteToolResult(meta, { enabled: false });

  const opened = useToolFullView();

  if (!meta || !toolResultNeedsInspector(meta)) return null;
  // The card already shows all of it, so there is nothing more to open.
  if (opened && full.text != null) return null;

  const status = disclosureStatus(meta, full.text != null, full.failed);

  return (
    <>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-white/[0.06] pt-1.5 text-caption text-white/50">
        <span data-result-status>{status}</span>
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            setOpen(true);
          }}
          className="inline-flex min-h-7 shrink-0 items-center gap-1.5 rounded-md border border-cyan-300/20 bg-cyan-400/[0.06] px-2 py-1 text-caption leading-4 font-medium text-cyan-100/80 hover:border-cyan-300/35 hover:bg-cyan-400/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70"
        >
          <Maximize2 className="h-3.5 w-3.5" />
          View full output
        </button>
      </div>
      {open && (
        <ToolResultInspector
          key={`${meta.recordId ?? "legacy"}:${botId ?? ""}:${userId ?? ""}`}
          meta={meta}
          botId={botId || ""}
          userId={userId || ""}
          title={title}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

/** What the card above is showing: the complete output or a cut preview. */
export function disclosureStatus(meta: ToolResultMeta, fullShown: boolean, failed: boolean): string {
  const total = meta.totalChars != null ? `${meta.totalChars.toLocaleString()} chars` : null;
  if (fullShown) return `Full output shown${total ? ` · ${total}` : ""}`;
  const cut = total ? `Showing first ${meta.previewChars.toLocaleString()} of ${total}` : "Preview shown · complete size unknown";
  return failed ? `${cut} · full output could not be loaded` : cut;
}
