import { Maximize2, Pencil } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import { avatarStyle, getPalette, UNSET_BOT_COLOR } from "@/lib/botColorUtils";
import { useIdentityColorMap, useIdentityColorOptions } from "@/lib/useIdentityColors";
import { EmojiPickerPopup } from "./EmojiPickerPopup";
import { PromptFullscreenModal } from "./PromptFullscreenModal";
import { PromptWriterRow } from "./PromptWriterRow";
import { CARD, INPUT, LABEL, LINK, WARN, WARN_BORDER } from "./styles";
import { useGrowingTextarea } from "./useGrowingTextarea";
import type { PromptWriter } from "./usePromptWriter";

const ASK_MIN_PX = 144;
const ASK_MAX_PX = 400;

export interface BotBasicsFields { name: string; avatar: string; color: string; prompt: string }

/**
 * What every new bot needs: its name and face, what it should do, and a model.
 * Shared by New Bot and Setup's custom bot, so the two stay one form.
 */
export function BotBasics({ fields, onChange, writer, canWrite, nameId, nameMissing = false, nameNote, model }: {
  fields: BotBasicsFields;
  onChange: (changes: Partial<BotBasicsFields>) => void;
  writer: PromptWriter;
  /** False while there is no model to write with. */
  canWrite: boolean;
  nameId: string;
  /** Say the name is missing, once the user has tried to go on without it. */
  nameMissing?: boolean;
  /** What to know about the name, e.g. that another bot has it. */
  nameNote?: string | null;
  /** The model field, which each host fills from its own list. */
  model: ReactNode;
}) {
  const noteId = useId();
  const askId = useId();
  const colors = useIdentityColorMap();
  const [pickingFace, setPickingFace] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [preview, setPreview] = useState(false);
  const askRef = useRef<HTMLTextAreaElement | null>(null);
  useGrowingTextarea(askRef, fields.prompt, { min: ASK_MIN_PX, max: ASK_MAX_PX });
  const note = nameMissing ? "Give it a name." : nameNote;
  const busy = !!writer.busy;
  const onPrompt = (prompt: string) => onChange({ prompt });

  return (
    <div className={`space-y-6 p-4 @[36rem]:p-6 ${CARD}`}>
      <div className="space-y-1.5">
        <label htmlFor={nameId} className={`block ${LABEL}`}>Name</label>
        <div className="flex items-center gap-3">
          <button type="button" onClick={() => setPickingFace(true)} aria-haspopup="dialog"
            aria-label="Change icon and color" title="Change icon and color"
            className="relative shrink-0 rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300">
            <BotAvatar size="card" avatar={fields.avatar} palette={getPalette(colors, fields.color)} />
            <span className="absolute -bottom-0.5 -right-0.5 grid h-6 w-6 place-items-center rounded-full border border-white/20 bg-slate-900 text-white/85">
              <Pencil className="h-3 w-3" aria-hidden />
            </span>
          </button>
          <input id={nameId} value={fields.name} onChange={(event) => onChange({ name: event.target.value })}
            placeholder="Garden Helper" autoComplete="off" maxLength={80}
            aria-invalid={nameMissing || undefined} aria-describedby={note ? noteId : undefined}
            className={`min-h-11 ${INPUT} ${nameMissing ? WARN_BORDER : ""}`} />
        </div>
        <p id={noteId} role="status" className={`${WARN} empty:hidden`}>{note}</p>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor={askId} className={LABEL}>What should it do?</label>
          <button type="button" disabled={busy} onClick={() => setEditorOpen(true)} className={`inline-flex items-center gap-1.5 disabled:opacity-50 ${LINK}`}>
            <Maximize2 className="h-3.5 w-3.5" aria-hidden />Bigger editor
          </button>
        </div>
        <textarea ref={askRef} id={askId} value={fields.prompt} readOnly={busy} aria-busy={busy || undefined}
          onChange={(event) => onPrompt(event.target.value)}
          placeholder="Help me look after my garden: what to plant, what needs watering, and what's eating the tomatoes."
          className={`min-h-36 !resize-none leading-relaxed read-only:opacity-60 ${INPUT}`} />
        <PromptWriterRow writer={writer} blank={!fields.prompt.trim()} canWrite={canWrite} />
      </div>

      {model}

      {pickingFace && (
        <EmojiPickerPopup title="Icon and color" onPick={(avatar) => onChange({ avatar })} onClose={() => setPickingFace(false)}
          above={<ColorSwatches value={fields.color} onPick={(color) => onChange({ color })} />} />
      )}
      {editorOpen && (
        <PromptFullscreenModal name={fields.name} text={fields.prompt} onText={onPrompt}
          preview={preview} onPreview={setPreview} onClose={() => setEditorOpen(false)} />
      )}
    </div>
  );
}

function ColorSwatches({ value, onPick }: { value: string; onPick: (color: string) => void }) {
  const colors = useIdentityColorOptions();
  const map = useIdentityColorMap();
  return (
    <div role="group" aria-label="Color" className="flex max-h-36 max-w-[36rem] shrink-0 flex-wrap gap-1 overflow-y-auto px-3 pb-3">
      {colors.map((color) => (
        <button key={color.richName} type="button" aria-label={color.label} title={color.label} aria-pressed={(value || UNSET_BOT_COLOR) === color.richName}
          onClick={() => onPick(color.richName)}
          className="group/colour grid h-11 w-11 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-cyan-300">
          <span style={avatarStyle(getPalette(map, color.richName))}
            className="h-6.5 w-6.5 rounded-full border border-white/25 outline-offset-[3px] outline-cyan-300 group-aria-pressed/colour:outline-2" />
        </button>
      ))}
    </div>
  );
}

/** The Model field's frame: its name, a way to the model list, and whatever picks the model. */
export function ModelField({ action, children }: { action?: ReactNode; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-3"><span className={LABEL}>Model</span>{action}</div>
      {children}
    </div>
  );
}
