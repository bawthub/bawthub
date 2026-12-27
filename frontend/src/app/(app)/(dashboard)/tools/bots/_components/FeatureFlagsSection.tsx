import { SettingSwitch } from "../../settings/context/_components/ContextSettingEditor";
import { ToggleButton } from "./ToggleButton";
import type { BotEditorForm } from "../_lib/types";

type BooleanFlag = { label: string; field: "voice_optimized" | "tts_mode" | "uses_tools" | "uses_search" | "uses_home_assistant" };

/** Voice output flags; apply to chat and agent backends. */
const VOICE_FLAGS: BooleanFlag[] = [{ label: "Voice Opt", field: "voice_optimized" }, { label: "TTS Mode", field: "tts_mode" }];
/** llm-bawt's native tool pipeline; agent harnesses bring their own tools. */
const CHAT_TOOL_FLAGS: BooleanFlag[] = [
  { label: "Tools", field: "uses_tools" },
  { label: "Search", field: "uses_search" },
  { label: "Home Assist", field: "uses_home_assistant" },
];

type FlagsProps = {
  form: BotEditorForm;
  onToggle: (field: keyof BotEditorForm) => void;
  /** Just the values, for someone who isn't an admin. */
  readOnly?: boolean;
};

const FlagValue = ({ on }: { on: boolean }) => <span className="font-medium text-white/85">{on ? "On" : "Off"}</span>;

export function VoiceOutputFlags({ form, onToggle, readOnly = false }: FlagsProps) {
  if (readOnly) return (
    <div className="flex flex-wrap gap-x-6 gap-y-1">
      {VOICE_FLAGS.map((flag) => (
        <span key={flag.field} className="text-body text-white/60">{flag.label} <FlagValue on={form[flag.field]} /></span>
      ))}
    </div>
  );
  return (
    <div className="flex flex-wrap gap-1">
      {VOICE_FLAGS.map((flag) => (
        <ToggleButton key={flag.field} label={flag.label} active={form[flag.field]} onClick={() => onToggle(flag.field)} />
      ))}
    </div>
  );
}

export const CHAT_TOOL_NAMES = CHAT_TOOL_FLAGS.map((flag) => flag.label).join(" · ");

export function ChatToolFlags({ form, onToggle, readOnly = false }: FlagsProps) {
  return (
    <div className="flex flex-col gap-x-6 px-[var(--pad)] py-1 @[526px]:flex-row @[526px]:flex-wrap">
      {CHAT_TOOL_FLAGS.map((flag) => readOnly ? (
        <span key={flag.field} className="flex min-h-11 items-center gap-2 text-body text-white/60">{flag.label} <FlagValue on={form[flag.field]} /></span>
      ) : (
        <label key={flag.field} className="flex cursor-pointer items-center gap-2 text-body text-white/90">
          {flag.label}
          <SettingSwitch label={flag.label} on={form[flag.field]} onChange={() => onToggle(flag.field)} />
        </label>
      ))}
    </div>
  );
}
