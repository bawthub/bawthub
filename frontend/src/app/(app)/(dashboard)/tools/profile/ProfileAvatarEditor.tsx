import { useEffect, useId, useState } from "react";
import { Pencil, X } from "lucide-react";
import { PopupShell } from "@/lib/ui/PopupShell";
import dynamic from "@/lib/lazyImport";
import { BotAvatar } from "@/app/chat/BotAvatar";
import { getPalette } from "@/lib/botColorUtils";
import { useIdentityColorMap } from "@/lib/useIdentityColors";

// From Bot Edit: keep the large avatar and lazy-load the emoji set on demand.
const EmojiPicker = dynamic(() => import("@emoji-mart/react"), { ssr: false });

export function ProfileAvatarEditor({ entityType, avatar, avatarRender, color, onChange }: {
  entityType: "bot" | "user";
  avatar: string;
  avatarRender?: string | null;
  color?: string | null;
  onChange: (avatar: string) => void;
}) {
  const id = useId();
  const colors = useIdentityColorMap();
  const palette = getPalette(colors, color);
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<unknown>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open || data) return;
    let cancelled = false;
    void import("@emoji-mart/data/sets/14/twitter.json").then(
      (module) => { if (!cancelled) setData(module.default); },
      () => { if (!cancelled) setFailed(true); },
    );
    return () => { cancelled = true; };
  }, [open, data]);

  return (
    <div className="min-w-0 space-y-2">
      <button
        type="button"
        onClick={() => { setFailed(false); setOpen(true); }}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label="Change avatar"
        className="group relative rounded-full p-1 hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-cyan-300"
      >
        <BotAvatar size="hero" entityType={entityType} avatar={avatar} avatarRender={avatarRender} palette={palette} />
        <span className="absolute -bottom-0.5 -right-0.5 inline-flex h-6 w-6 items-center justify-center rounded-full border border-white/20 bg-slate-900 text-white/75 group-hover:text-white">
          <Pencil className="h-3 w-3" aria-hidden />
        </span>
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
          <div id={id} className="min-h-0 min-w-0 flex-1 space-y-2 overflow-y-auto p-2">
            {data ? (
              <div className="max-w-full overflow-x-auto">
                <EmojiPicker
                  data={data} theme="dark" set="twitter" previewPosition="none" skinTonePosition="none" dynamicWidth
                  onEmojiSelect={(emoji: { native: string }) => { onChange(emoji.native); setOpen(false); }}
                />
              </div>
            ) : failed ? (
              <p role="alert" className="px-2 py-1 text-caption text-red-200">Couldn&apos;t load the emoji set. Close and reopen to retry.</p>
            ) : <p role="status" className="px-2 py-1 text-caption text-white/65">Loading emoji set…</p>}
            <label className="block text-body text-white/75">
              Avatar text or image URL
              <input value={avatar} onChange={(event) => onChange(event.target.value)} className="selection-focus-yellow mt-1 min-h-11 w-full rounded-lg border border-white/10 bg-white/5 px-3 text-white" />
            </label>
          </div>
        </PopupShell>
      )}
    </div>
  );
}
