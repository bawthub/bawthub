import { type Dispatch, type SetStateAction, useEffect, useId, useState } from "react";
import dynamic from "@/lib/lazyImport";
import { BotAvatar } from "@/app/chat/BotAvatar";
import { getPalette } from "@/lib/botColorUtils";
import type { useBotColors } from "@/app/chat/useBotColors";
import { Select } from "@/lib/ui";
import type { SelectOption } from "@/lib/ui";
import type { BotEditorForm } from "../_lib/types";

// emoji-mart/data is ~27 MB of JSON. Loading it eagerly at module scope
// blew up the dev-server module graph by ~150 MB and slowed every
// /tools/bots compile cycle. Defer it until the user actually opens the
// emoji picker (see the lazy effect below).
const EmojiPicker = dynamic(() => import("@emoji-mart/react"), { ssr: false });

export function IdentitySection({
  form,
  setForm,
  colorMap,
  colorSelectOptions,
  nameIssue,
}: {
  form: BotEditorForm;
  setForm: Dispatch<SetStateAction<BotEditorForm | null>>;
  colorMap: ReturnType<typeof useBotColors>;
  colorSelectOptions: SelectOption[];
  nameIssue?: string;
}) {
  const nameId = useId();
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  // Lazy-load the Twitter emoji-mart data only when the picker first opens.
  // Eager static import inflated dev-mode memory by ~150 MB and slowed every
  // /tools/bots compile cycle.
  const [emojiData, setEmojiData] = useState<{ set: "twitter"; data: unknown } | null>(null);
  const [emojiFailed, setEmojiFailed] = useState(false);
  useEffect(() => {
    if (showEmojiPicker && emojiData?.set !== "twitter") {
      // Reopening the picker retries a failed chunk load.
      import("@emoji-mart/data/sets/14/twitter.json").then(
        (m) => { setEmojiFailed(false); setEmojiData({ set: "twitter", data: m.default }); },
        () => setEmojiFailed(true),
      );
    }
  }, [showEmojiPicker, emojiData]);

  return (
    <div className="rounded-lg border border-white/10 bg-black/20 p-2 space-y-1.5">
      <p className="text-caption uppercase tracking-[0.14em] text-white/35">Identity</p>
      {/* Avatar + Name + Color all in one row */}
      <label htmlFor={nameId} className="block text-caption text-white/70">
        Name <span aria-hidden="true">*</span>
      </label>
      <div className="flex items-center gap-1.5">
        <BotAvatar
          size="sm"
          avatar={form.avatar}
          palette={getPalette(colorMap, form.color || "magenta")}
        />
        <input
          value={form.avatar}
          onChange={(event) => setForm({ ...form, avatar: event.target.value })}
          placeholder="avatar"
          className="selection-focus-yellow w-14 shrink-0 px-1.5 py-1 rounded-md bg-white/5 border border-white/10 text-caption text-white placeholder:text-white/30 focus:outline-none"
        />
        <input
          id={nameId}
          autoFocus
          required
          aria-describedby={nameIssue ? `${nameId}-issue` : undefined}
          value={form.name}
          onChange={(event) => setForm({ ...form, name: event.target.value })}
          placeholder="Garden Helper"
          className="selection-focus-yellow flex-1 min-w-0 px-2 py-1 rounded-md bg-white/5 border border-white/10 text-caption text-white placeholder:text-white/35 focus:outline-none"
        />
        <Select
          value={form.color}
          onChange={(v) => setForm({ ...form, color: v })}
          options={colorSelectOptions}
          size="sm"
          className="w-24 shrink-0"
        />
        <button
          type="button"
          onClick={() => setShowEmojiPicker((p) => !p)}
          className={`shrink-0 px-1.5 py-1 rounded-md border text-caption transition-colors ${
            showEmojiPicker
              ? "bg-white/15 border-white/30 text-white"
              : "bg-white/5 border-white/10 text-white/70 hover:bg-white/10"
          }`}
        >
          🙂
        </button>
      </div>
      {nameIssue && <p id={`${nameId}-issue`} className="text-caption text-amber-200">{nameIssue}</p>}
      {showEmojiPicker && (
        <div>
          {emojiData?.set === "twitter" ? (
            <EmojiPicker
              data={emojiData.data}
              theme="dark"
              set="twitter"
              previewPosition="none"
              skinTonePosition="none"
              perLine={8}
              onEmojiSelect={(em: { native: string }) => {
                setForm({ ...form, avatar: em.native });
                setShowEmojiPicker(false);
              }}
            />
          ) : emojiFailed ? (
            <div role="alert" className="px-3 py-2 text-caption text-red-200">Couldn&apos;t load the emoji set. Close and reopen to retry.</div>
          ) : (
            <div className="px-3 py-2 text-caption text-white/45">Loading emoji set…</div>
          )}
        </div>
      )}
    </div>
  );
}
