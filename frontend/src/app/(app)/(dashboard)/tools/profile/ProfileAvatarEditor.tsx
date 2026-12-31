import { useId, useState } from "react";
import { Pencil, X } from "lucide-react";
import { PopupShell } from "@/lib/ui/PopupShell";
import { EmojiPicker } from "@/lib/ui/EmojiPicker";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import { getPalette } from "@/lib/botColorUtils";
import { useIdentityColorMap } from "@/lib/useIdentityColors";

export function ProfileAvatarEditor({ entityType, avatar, avatarRender, color, compact = false, onChange }: {
  entityType: "bot" | "user";
  avatar: string;
  avatarRender?: string | null;
  color?: string | null;
  /** A small "Icon" button, for a bot whose portrait has the big spot. */
  compact?: boolean;
  onChange: (avatar: string) => void;
}) {
  const id = useId();
  const colors = useIdentityColorMap();
  const palette = getPalette(colors, color);
  const [open, setOpen] = useState(false);

  return (
    <div className="min-w-0">
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label="Change avatar"
        className={compact
          ? "flex min-h-11 items-center gap-2 rounded-lg px-1 text-body text-white/85 hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-cyan-300"
          : "group relative rounded-full p-1 hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-cyan-300"}
      >
        <BotAvatar size={compact ? "inline" : "hero"} entityType={entityType} avatar={avatar} avatarRender={avatarRender} palette={palette} />
        {compact ? <>Icon <Pencil className="h-3.5 w-3.5" aria-hidden /></> : (
          <span className="absolute -bottom-0.5 -right-0.5 inline-flex h-6 w-6 items-center justify-center rounded-full border border-white/20 bg-slate-900 text-white/75 group-hover:text-white">
            <Pencil className="h-3 w-3" aria-hidden />
          </span>
        )}
      </button>
      {open && (
        <PopupShell label="Change avatar" onClose={() => setOpen(false)} presentation="sheet" keyboardViewport>
          <div className="flex items-center justify-between gap-3 border-b border-white/10 px-3 py-1">
            <h3 className="text-reading font-semibold text-white">Change avatar</h3>
            <button
              type="button"
              aria-label="Close avatar picker"
              onClick={() => setOpen(false)}
              className="grid h-11 w-11 shrink-0 place-items-center rounded-lg hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-cyan-300"
            >
              <X className="h-5 w-5" aria-hidden />
            </button>
          </div>
          <div id={id} className="flex min-h-0 w-[36rem] min-w-full max-w-full flex-col overflow-y-auto">
            <EmojiPicker className="h-[36rem] min-h-60 shrink" onPick={(emoji) => { onChange(emoji); setOpen(false); }} />
            <label className="block shrink-0 p-3 text-body text-white/75">
              Avatar text or image URL
              <input value={avatar} onChange={(event) => onChange(event.target.value)} className="selection-focus-yellow mt-1 min-h-11 w-full rounded-lg border border-white/10 bg-white/5 px-3 text-white" />
            </label>
          </div>
        </PopupShell>
      )}
    </div>
  );
}
