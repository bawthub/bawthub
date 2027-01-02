import { Check } from "lucide-react";
import { useId } from "react";
import { AvatarThumb } from "@/app/avatar/AvatarThumb";
import { Input, Textarea } from "@/lib/ui/Input";
import { Notice } from "@/lib/ui/Notice";
import { COMPANION_ABOUT_MAX, COMPANION_LOOKS, COMPANION_NAME_MAX, type CompanionDraft } from "./companion";

const LABEL = "mb-1.5 block text-body font-medium text-white/80";

/** Setup's last step for someone to talk to: a name, a look and a personality. */
export function CompanionStep({ draft, onChange, disabled, error }: {
  draft: CompanionDraft;
  onChange: (next: CompanionDraft) => void;
  disabled: boolean;
  error: string | null;
}) {
  const id = useId();
  const name = draft.name.trim();
  return (
    <div className="@container space-y-5">
      <div className="grid items-center gap-6 @[36rem]:grid-cols-[1.4fr_1fr]">
        <div className="min-w-0 space-y-5">
          <div>
            <label htmlFor={`${id}-name`} className={LABEL}>Name</label>
            <Input id={`${id}-name`} value={draft.name} maxLength={COMPANION_NAME_MAX} autoComplete="off" disabled={disabled}
              onChange={(event) => onChange({ ...draft, name: event.target.value })} />
          </div>
          <div>
            <span id={`${id}-look`} className={LABEL}>Look</span>
            <div role="group" aria-labelledby={`${id}-look`} className="grid grid-cols-4 gap-2">
              {COMPANION_LOOKS.map(({ path, label }) => {
                const on = path === draft.look;
                return (
                  <button key={path} type="button" aria-label={label} title={label} aria-pressed={on} disabled={disabled}
                    onClick={() => onChange({ ...draft, look: path })}
                    className={`relative overflow-hidden rounded-lg border-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300 disabled:opacity-50 ${on ? "border-cyan-300" : "border-white/15 hover:border-white/35"}`}>
                    <AvatarThumb path={path} className="block aspect-square w-full" />
                    {on && <Check aria-hidden="true" className="absolute bottom-1 right-1 h-5 w-5 rounded-full bg-cyan-300 p-0.5 text-slate-950" strokeWidth={3} />}
                  </button>
                );
              })}
            </div>
          </div>
          <div>
            <label htmlFor={`${id}-about`} className={LABEL}>What are they like?</label>
            <Textarea id={`${id}-about`} value={draft.about} maxLength={COMPANION_ABOUT_MAX} autoGrow disabled={disabled}
              onChange={(event) => onChange({ ...draft, about: event.target.value })} />
          </div>
        </div>
        <AvatarThumb path={draft.look} className="hidden aspect-[4/5] w-full rounded-xl @[36rem]:block" />
      </div>
      {name && <p className="break-words text-body leading-6 text-white/65">{name} has memory on and can remember what you share. You can edit or delete memories later.</p>}
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}
