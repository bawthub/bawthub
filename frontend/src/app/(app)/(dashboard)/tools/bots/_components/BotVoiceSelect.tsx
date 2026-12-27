import { Select, type SelectOption } from "@/lib/ui";
import { useBackendServerUrl } from "@/app/useBackendServerUrl";
import { useVoiceCapability, VoiceOffNote } from "@/app/VoiceCapability";
import { useVoicePreview, VoicePreviewButton } from "@/app/voiceCatalog/VoicePreviewButton";

/** Picks a bot's voice, and plays one before it is picked (TASK-2616). */
export function BotVoiceSelect({ value, onChange, options, size, className = "", triggerClassName }: {
  value: string;
  onChange: (voice: string) => void;
  options: SelectOption[];
  size?: "sm" | "md";
  className?: string;
  triggerClassName?: string;
}) {
  const preview = useVoicePreview(useBackendServerUrl());
  // TASK-3770: without voice there is nothing to pick; a saved voice stays in the form.
  if (useVoiceCapability() === "off") return <VoiceOffNote className={className} />;
  const error = value && preview.errorOf(value);
  return (
    <div className={`min-w-0 ${className}`}>
      <div className="flex items-center gap-1">
        <Select value={value} onChange={onChange} options={options} size={size} ariaLabel="Voice" triggerClassName={triggerClassName}
          className="min-w-0 flex-1"
          optionAction={{
            label: "Preview this voice",
            render: (opt) => opt.value
              ? <VoicePreviewButton preview={preview} voiceId={opt.value} label={opt.label} tabIndex={-1} className="min-h-9 min-w-9" />
              : null,
            run: (opt) => { if (opt.value) preview.toggle(opt.value); },
          }} />
        {value && (
          <VoicePreviewButton preview={preview} voiceId={value} label={options.find((option) => option.value === value)?.label ?? value} />
        )}
      </div>
      {error && <p role="alert" className="mt-1 text-caption text-rose-200">{error}</p>}
    </div>
  );
}
