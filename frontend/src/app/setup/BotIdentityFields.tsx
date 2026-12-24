import { useState } from "react";
import { BotAvatar } from "@/app/chat/BotAvatar";
import { getPalette } from "@/lib/botColorUtils";
import { useIdentityColorMap, useIdentityColorOptions } from "@/lib/useIdentityColors";
import { EmojiPicker } from "@/lib/ui/EmojiPicker";
import { PopupShell } from "@/lib/ui/PopupShell";
import type { FirstBotDraft } from "./FirstBotPanel";

export function BotIdentityPreview({ draft }: { draft: Pick<FirstBotDraft, "avatar" | "color" | "name"> }) {
  const colors = useIdentityColorMap();
  return <div className="flex min-w-0 items-center gap-3" aria-label="Bot avatar preview">
    <BotAvatar size="hero" avatar={draft.avatar} palette={getPalette(colors, draft.color)} />
    <div className="min-w-0">
      <p className="break-words text-title font-semibold text-white/90">{draft.name || "Your bot"}</p>
      <p className="text-body text-white/60">This is how your bot will look in chat.</p>
    </div>
  </div>;
}

/** The shared emoji picker in a popup. */
export function EmojiPickerPopup({ title = "Choose a bot icon", onPick, onClose }: { title?: string; onPick: (emoji: string) => void; onClose: () => void }) {
  return <PopupShell label={title} onClose={onClose} zClassName="z-[1200]">
    <div className="flex shrink-0 items-center justify-between gap-2 p-3">
      <h3 className="text-body font-semibold text-white">{title}</h3>
      <button type="button" onClick={onClose} className="min-h-11 rounded-lg px-3 text-body text-cyan-100">Done</button>
    </div>
    <EmojiPicker className="h-[36rem] min-h-60 w-[36rem] max-w-full shrink" onPick={(emoji) => { onPick(emoji); onClose(); }} />
  </PopupShell>;
}

export function BotIdentityFields({ draft, onChange }: { draft: FirstBotDraft; onChange: (draft: FirstBotDraft) => void }) {
  const colors = useIdentityColorOptions();
  const [picking, setPicking] = useState(false);
  const field = "min-h-11 w-full rounded-xl border border-white/15 bg-slate-950/70 px-3 text-reading text-white focus-visible:outline-2 focus-visible:outline-cyan-300";
  return <div className="space-y-4 rounded-xl border border-white/15 bg-white/[0.025] p-3">
    <BotIdentityPreview draft={draft} />
    <div className="grid gap-3 @[32rem]:grid-cols-2">
      <label className="space-y-2 text-body text-white/75">
        <span className="block">Icon or avatar</span>
        <input value={draft.avatar} maxLength={2048} onChange={(event) => onChange({ ...draft, avatar: event.target.value })} className={field} aria-describedby="bot-avatar-hint" />
      </label>
      <label className="space-y-2 text-body text-white/75">
        <span className="block">Bot color</span>
        <select aria-label="Bot color" value={draft.color} onChange={(event) => onChange({ ...draft, color: event.target.value })} className={field}>
          {colors.map((color) => <option key={color.richName} value={color.richName}>{color.label}</option>)}
        </select>
      </label>
    </div>
    <p id="bot-avatar-hint" className="text-body text-white/60">Use an emoji or the same avatar value supported in Tools → Bots. The default works too.</p>
    <button type="button" onClick={() => setPicking(!picking)} aria-expanded={picking} className="min-h-11 rounded-lg border border-white/20 px-4 text-body text-white/85 focus-visible:outline-2 focus-visible:outline-cyan-300">{picking ? "Close icon picker" : "Choose an icon"}</button>
    {picking && <EmojiPickerPopup onPick={(avatar) => onChange({ ...draft, avatar })} onClose={() => setPicking(false)} />}
  </div>;
}
