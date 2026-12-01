"use client";

import { PopupShell } from "@/lib/ui";
import { useQuery } from "@tanstack/react-query";
import { ListChecks, X } from "lucide-react";
import { shouldCloseOnEscape } from "./escapeToClose";
import { toolsApi } from "@/app/tools/api";
import { settingAppliesTo } from "@/app/tools/configSchema";
import { WorkingMemorySection } from "@/app/(app)/(dashboard)/tools/bots/_components/WorkingMemorySection";
import { WORKING_MEMORY_SETTING } from "@/app/(app)/(dashboard)/tools/bots/_lib/workingMemoryApi";

/**
 * Whether the chat menu offers Working memory for this bot: the same registry
 * applies_to gate the bot editor uses. Hidden while the schema loads so the
 * grid doesn't flash a tile it then drops; shown if the schema can't load
 * (the editor's fallback too).
 */
export function useWorkingMemoryApplies(isAgentBot: boolean): boolean {
  const schema = useQuery({
    queryKey: ["config-schema"],
    queryFn: () => toolsApi.getConfigSchema(),
    staleTime: 5 * 60_000,
  });
  if (schema.isError) return true;
  if (!schema.data) return false;
  return settingAppliesTo(schema.data.settings, WORKING_MEMORY_SETTING, isAgentBot ? "agent" : "chat");
}

interface WorkingMemoryDialogProps {
  selectedBot: string;
  selectedUser: string | null;
  onClose: () => void;
}

/** The bot editor's working-memory owner view, opened from chat's actions
 *  popover (TASK-1333). Portaled to <body> like the Bot color and Personas
 *  dialogs; the section itself is shared, not copied. The overlay has no
 *  backdrop blur: chat-settings-popover carries its own, and backdrop filters
 *  must not nest. */
export function WorkingMemoryDialog({ selectedBot, selectedUser, onClose }: WorkingMemoryDialogProps) {
  return (
    <PopupShell onClose={onClose} label="Working memory" zClassName="z-[1000]"
      overlayClassName="bg-black/55"
      panelClassName="chat-settings-popover"
      escapeGuard={(event) => shouldCloseOnEscape(event.nativeEvent)}
      dataAttribute="working-memory"
    >
        <div className="flex items-center gap-2.5 border-b border-white/5 px-4 py-3">
          <ListChecks className="h-4 w-4 text-emerald-300" />
          <h2 className="min-w-0 flex-1 truncate text-body font-semibold text-white/90">
            Working memory <span className="font-normal text-white/50">· {selectedBot}</span>
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="flex h-11 w-11 items-center justify-center rounded-lg text-white/60 transition-colors hover:bg-white/[0.06] hover:text-white/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3">
          <WorkingMemorySection
            key={`${selectedBot}\u0000${selectedUser ?? ""}`}
            botId={selectedBot}
            user={selectedUser}
          />
        </div>
    </PopupShell>
  );
}
