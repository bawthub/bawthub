import { useEffect, useState } from "react";
import dynamic from "@/lib/lazyImport";
import { BotAvatar } from "@/app/chat/BotAvatar";
import { getPalette } from "@/lib/botColorUtils";
import { useIdentityColorMap, useIdentityColorOptions } from "@/lib/useIdentityColors";
import { PopupShell } from "@/lib/ui/PopupShell";
import type { FirstBotDraft } from "./FirstBotPanel";

// The normal bot editor uses this same picker and lazy-loaded Twitter set.
const EmojiPicker = dynamic(() => import("@emoji-mart/react"), { ssr: false });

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

/** The bot editor's emoji picker in a popup; loads the icon set on open. */
export function EmojiPickerPopup({ title = "Choose a bot icon", onPick, onClose }: { title?: string; onPick: (emoji: string) => void; onClose: () => void }) {
  const [data, setData] = useState<unknown>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    import("@emoji-mart/data/sets/14/twitter.json").then(
      (module) => { if (active) { setData(module.default); setFailed(false); } },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
  }, []);
  return <PopupShell label={title} onClose={onClose} zClassName="z-[1200]">
    <div className="flex shrink-0 items-center justify-between gap-2 p-3">
      <h3 className="text-body font-semibold text-white">{title}</h3>
      <button type="button" onClick={onClose} className="min-h-11 rounded-lg px-3 text-body text-cyan-100">Done</button>
    </div>
    <div className="flex min-h-0 flex-1 justify-center overflow-y-auto p-3">
      {data ? <EmojiPicker data={data} theme="dark" set="twitter" previewPosition="none" skinTonePosition="none"
        perLine={5} emojiButtonSize={44} emojiSize={28}
        onEmojiSelect={(emoji: { native: string }) => { onPick(emoji.native); onClose(); }} /> :
        <p role={failed ? "alert" : "status"} className="text-body text-white/70">{failed ? "Could not load icons. Close and reopen to retry, or type an emoji instead." : "Loading icons…"}</p>}
    </div>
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
