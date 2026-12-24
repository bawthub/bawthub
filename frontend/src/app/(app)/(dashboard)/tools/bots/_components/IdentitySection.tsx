import { type Dispatch, type SetStateAction, useId, useState } from "react";
import { BotAvatar } from "@/app/chat/BotAvatar";
import { getPalette } from "@/lib/botColorUtils";
import type { useBotColors } from "@/app/chat/useBotColors";
import { Select } from "@/lib/ui";
import { EmojiPicker } from "@/lib/ui/EmojiPicker";
import type { SelectOption } from "@/lib/ui";
import type { BotEditorForm } from "../_lib/types";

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
        <EmojiPicker
          className="h-[min(28rem,60dvh)]"
          onPick={(avatar) => {
            setForm({ ...form, avatar });
            setShowEmojiPicker(false);
          }}
        />
      )}
    </div>
  );
}
