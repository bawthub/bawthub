import type { ReactNode } from "react";
import { EmojiPicker } from "@/lib/ui/EmojiPicker";
import { PopupShell } from "@/lib/ui/PopupShell";

/** The shared emoji picker in a popup. */
export function EmojiPickerPopup({ title = "Choose a bot icon", above, onPick, onClose }: {
  title?: string;
  /** Shown over the emoji, e.g. the bot's colours. */
  above?: ReactNode;
  onPick: (emoji: string) => void;
  onClose: () => void;
}) {
  return <PopupShell label={title} onClose={onClose}>
    <div className="flex shrink-0 items-center justify-between gap-2 p-3">
      <h3 className="text-body font-semibold text-white">{title}</h3>
      <button type="button" onClick={onClose} className="min-h-11 rounded-lg px-3 text-body text-cyan-100">Done</button>
    </div>
    {above}
    <EmojiPicker className="h-[36rem] min-h-60 w-[36rem] max-w-full shrink" onPick={(emoji) => { onPick(emoji); onClose(); }} />
  </PopupShell>;
}
