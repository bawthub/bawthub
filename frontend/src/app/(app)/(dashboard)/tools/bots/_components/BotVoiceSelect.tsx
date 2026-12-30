import { Select, type SelectOption } from "@/lib/ui";
import { useBackendServerUrl } from "@/app/useBackendServerUrl";
import { useVoiceCapability, VoiceOffNote } from "@/app/VoiceCapability";
import { useVoicePreview, VoicePreviewButton } from "@/app/voiceCatalog/VoicePreviewButton";

/** Picks one of a bot's voices, and plays one before it is picked (TASK-2616). */
export function BotVoiceSelect({
  value, onChange, options, kind = "listed", inherited, ariaLabel = "Voice", searchPlaceholder, size, className = "", triggerClassName,
}: {
  value: string;
  onChange: (voice: string) => void;
  options: SelectOption[];
  /** `call`: the voices OpenAI speaks calls with, instead of the app's own. */
  kind?: "listed" | "call";
  /** The voice the empty choice stands for, so it can be heard too. */
  inherited?: string | null;
  ariaLabel?: string;
  /** Adds a search box to the open menu. */
  searchPlaceholder?: string;
  size?: "sm" | "md";
  className?: string;
  triggerClassName?: string;
}) {
  const preview = useVoicePreview(useBackendServerUrl(), kind);
  // TASK-3770: without voice there is nothing to pick; a saved voice stays in the form.
  if (useVoiceCapability() === "off") return <VoiceOffNote className={className} />;
  const heard = (choice: string) => choice || inherited || "";
  const voice = heard(value);
  const error = voice && preview.errorOf(voice);
  return (
    <div className={`min-w-0 ${className}`}>
      <div className="flex items-center gap-1">
        <Select value={value} onChange={onChange} options={options} size={size} ariaLabel={ariaLabel} triggerClassName={triggerClassName}
          className="min-w-0 flex-1" searchPlaceholder={searchPlaceholder}
          optionAction={{
            label: "Preview this voice",
            render: (opt) => heard(opt.value)
              ? <VoicePreviewButton preview={preview} voiceId={heard(opt.value)} label={opt.label} tabIndex={-1} className="min-h-9 min-w-9" />
              : null,
            run: (opt) => { if (heard(opt.value)) preview.toggle(heard(opt.value)); },
          }} />
        {voice && (
          <VoicePreviewButton preview={preview} voiceId={voice} label={options.find((option) => option.value === value)?.label ?? value} />
        )}
      </div>
      {error && <p role="alert" className="mt-1 text-caption text-rose-200">{error}</p>}
    </div>
  );
}
