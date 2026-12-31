import { parseNumberInput } from "../_lib/numberInput";
import { SaveState, SectionCard } from "./SectionCard";
import type { PocketSettings } from "./ttsSettingsApi";
import type { SettingsDraft } from "./useSettingsDraft";

const input = "min-h-11 w-full min-w-0 rounded-lg border border-white/20 bg-slate-950/70 px-3 text-reading text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300";

export default function PocketSection({ draft: s }: { draft: SettingsDraft<PocketSettings> }) {
  return <SectionCard title="Pocket · CPU voice cloning"
    description="Your approved reference voice, synthesized locally. Opt-in; does not replace Moshi. To copy a voice, use Clone voice on the Voices page."
    actions={<SaveState dirty={s.dirty} status={s.status} />}>
    <p className="text-body leading-relaxed text-white/70">Speech synthesis uses CPU only. Microphone conversations still require GPU speech recognition. First-utterance speed versus Moshi has not yet passed live acceptance.</p>
    <label className="flex min-h-11 items-center gap-3 text-reading text-white/90">
      <input type="checkbox" checked={s.draft.enabled} onChange={(e) => s.set("enabled", e.target.checked)} className="h-5 w-5 accent-cyan-400" />
      Enable Pocket as a selectable provider
    </label>
    <label className="block space-y-1 text-body text-white/80">CPU worker URL
      <input className={input} value={s.draft.service_url} onChange={(e) => s.set("service_url", e.target.value)} type="url" />
    </label>
    <label className="block space-y-1 text-body text-white/80">Local voice library folder
      <input className={input} value={s.draft.library_root ?? ""} onChange={(e) => s.set("library_root", e.target.value)} placeholder="/voice-library" />
      <span className="block text-caption text-white/55">Reference WAVs Add Voice can browse by folder, as a path inside the voice backend.</span>
    </label>
    <div className="@container"><div className="grid grid-cols-1 gap-3 @[34rem]:grid-cols-2">
      {([
        ["segment_chars", "Longest phrase (characters)", 40, 500],
        ["flush_after_ms", "Wait for a full sentence (ms)", 50, 2000],
      ] as const).map(([key, label, min, max]) => <label key={key} className="space-y-1 text-body text-white/80">{label}
        <input className={input} type="number" min={min} max={max} value={s.draft[key]} onChange={(e) => s.set(key, parseNumberInput(e.target.value) ?? s.baseline[key])} />
      </label>)}
    </div></div>
    <p className="text-body text-white/60">Pocket speaks a whole sentence at a time. If the bot is still writing one when the wait is up, it speaks up to the last comma. A shorter wait starts sooner but pauses more.</p>
  </SectionCard>;
}
