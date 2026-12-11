"use client";

import { useState } from "react";
import { PopupShell } from "@/lib/ui/PopupShell";
import { Palette, X } from "lucide-react";
import IdentityColorPicker from "@/app/_components/IdentityColorPicker";
import { useSaveProfileFields } from "@/app/tools/profileEditorApi";

interface BotColorPickerProps {
  botColorName: string;
  selectedBot: string;
  onClose: () => void;
}

/** Bot identity-color dialog. Portaled to <body> so it can never be clipped by
 *  the actions popover's scroll area or a narrow split pane; same backdrop/
 *  z-layer pattern as the Personas and Conversations dialogs. */
export function BotColorPicker({
  botColorName,
  selectedBot,
  onClose,
}: BotColorPickerProps) {
  const save = useSaveProfileFields({ type: "bot", id: selectedBot });
  const saving = save.isPending;
  const [error, setError] = useState<string | null>(null);

  const saveColor = async (color: string) => {
    if (!selectedBot || saving || color === botColorName) return;
    setError(null);
    try {
      await save.mutateAsync({ color });
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Failed to update bot color");
    }
  };

  return (
    <PopupShell label="Bot color" onClose={onClose} presentation="sheet"
      overlayClassName="bg-black/55 backdrop-blur-sm" panelClassName="chat-settings-popover !border-cyan-200/15">
        <div className="flex items-center gap-2.5 border-b border-white/5 px-4 py-3">
          <Palette className="h-4 w-4 text-fuchsia-300" />
          <h2 className="min-w-0 flex-1 truncate text-body font-semibold text-white/90">
            Bot color <span className="font-normal text-white/50">· {selectedBot}</span>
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
        <div className="min-h-0 overflow-y-auto overscroll-contain px-4 py-3">
          <IdentityColorPicker
            value={botColorName}
            onSave={saveColor}
            saving={saving}
            label="Bot color"
            hideLegend
            previewLabel={selectedBot}
          />
          {error && (
            <p className="mt-2 rounded-lg border border-red-400/25 bg-red-500/10 px-2.5 py-2 text-caption text-red-200">
              {error}
            </p>
          )}
        </div>
    </PopupShell>
  );
}
