"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { EditorDialog, type EditorDialogSize, SaveBarScope, useUnsavedChanges } from "@/lib/ui";
import { useSaveSection } from "@/lib/ui/SaveBar";
import { SectionCardOpen } from "./SectionCard";
import { requestedTool, type VoiceTool } from "./voiceTools";

/**
 * TASK-3711: the Voices page keeps every engine setting, studio and playback
 * control, each behind a header or provider button that opens it here. The
 * dialog has its own save bar, and closing with unsaved edits asks first, as
 * does a link that would open another tool in its place.
 */
export default function VoiceToolDialog({ tool, title, onClose, size = "form", children }: { tool: VoiceTool; title: string; onClose: () => void; size?: EditorDialogSize; children: ReactNode }) {
  const guardRef = useRef<() => Promise<boolean>>(async () => true);
  const close = async () => { if (await guardRef.current()) onClose(); };
  return (
    <EditorDialog label={title} onClose={close} size={size}
      header={<>
        <h2 className="flex-1 text-body font-semibold">{title}</h2>
        <button type="button" onClick={close} aria-label="Close" className="flex min-h-8 min-w-8 items-center justify-center rounded-md text-white/75 hover:bg-white/10 hover:text-white pointer-coarse:min-h-11 pointer-coarse:min-w-11">
          <X className="h-4 w-4" />
        </button>
      </>}>
      <SaveBarScope own>
        <LeaveGuard tool={tool} guardRef={guardRef} />
        <SectionCardOpen.Provider value>
          <div className="space-y-4">{children}</div>
        </SectionCardOpen.Provider>
      </SaveBarScope>
    </EditorDialog>
  );
}

function LeaveGuard({ tool, guardRef }: { tool: VoiceTool; guardRef: { current: () => Promise<boolean> } }) {
  const { confirmLeave } = useUnsavedChanges();
  useSaveSection({
    dirty: false, discard: () => {},
    leavesOn: (params, hash) => { const next = requestedTool(params, hash); return !!next && next !== tool; },
  });
  useEffect(() => { guardRef.current = confirmLeave; }, [guardRef, confirmLeave]);
  return null;
}
