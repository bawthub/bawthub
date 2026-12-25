import type { Dispatch, SetStateAction } from "react";
import Link from "@/lib/AppLink";
import { SettingSwitch } from "../../settings/context/_components/ContextSettingEditor";
import { ToggleButton } from "./ToggleButton";
import type { BotEditorForm } from "../_lib/types";

type SetForm = Dispatch<SetStateAction<BotEditorForm | null>>;

/**
 * Session continuity (TASK-492/493/507/518): the History and Summaries carry-bits
 * for new sessions. history_scope is the source of truth; session_memory_continuity
 * mirrors it (true iff scope carries anything) and is derived again on save.
 */
export function SessionContinuityControls({
  form,
  setForm,
  botType,
  inheritable = false,
}: {
  form: BotEditorForm;
  setForm: SetForm;
  botType: "chat" | "agent";
  /** Offer inherit-vs-override; unchecked means no bot rows are saved (or existing ones are removed). */
  inheritable?: boolean;
}) {
  const draftMode = inheritable;
  const historyOn = form.history_scope.includes("inline");
  const summariesOn = form.history_scope.includes("summaries");
  const compose = (h: boolean, s: boolean) =>
    h && s ? "inline+summaries" : h ? "inline" : s ? "summaries" : "none";
  const setScope = (h: boolean, s: boolean) => {
    const scope = compose(h, s);
    setForm({ ...form, history_scope: scope, session_memory_continuity: scope !== "none" });
  };
  const verb = botType === "agent" ? "New sessions seed with" : "Context carried:";
  const blurb =
    !historyOn && !summariesOn
      ? "Nothing carried into new sessions — system prompt only."
      : `${verb} ${[historyOn && "recent messages", summariesOn && "rolling summaries"].filter(Boolean).join(" + ")}.`;
  return (
    <div className="space-y-1.5">
      <p className="text-caption uppercase tracking-[0.12em] text-white/25">Session continuity</p>
      {draftMode && <label className="flex min-h-11 items-center gap-2 text-caption text-white/70">
        <input type="checkbox" checked={Boolean(form.history_scope_override)}
          onChange={(event) => setForm({ ...form, history_scope_override: event.target.checked })} />
        Override inherited session continuity
      </label>}
      {(!draftMode || form.history_scope_override) && <div className="flex flex-wrap items-center gap-1">
        <ToggleButton
          label={historyOn ? "History on" : "History off"}
          active={historyOn}
          onClick={() => setScope(!historyOn, summariesOn)}
          title="Carry raw recent messages into new sessions"
        />
        <ToggleButton
          label={summariesOn ? "Summaries on" : "Summaries off"}
          active={summariesOn}
          onClick={() => setScope(historyOn, !summariesOn)}
          title="Carry rolling summaries into new sessions"
        />
      </div>}
      <p className="text-caption leading-snug text-white/30">{draftMode && !form.history_scope_override
        ? "Inherits the server's session continuity settings; no bot override will be saved."
        : blurb}{draftMode && !form.history_scope_override && (
          <> Global defaults are on <Link href="/settings/context" className="underline underline-offset-2 hover:text-white/70">Settings → Context</Link>.</>
        )}</p>
    </div>
  );
}

type BooleanFlag = { label: string; field: "requires_memory" | "voice_optimized" | "tts_mode" | "uses_tools" | "uses_search" | "uses_home_assistant" };

// One list per group so the edit page and the new-bot editor can't drift (TASK-2228).
const MEMORY_FLAG: BooleanFlag = { label: "Memory", field: "requires_memory" };
/** Voice output flags; apply to chat and agent backends. */
const VOICE_FLAGS: BooleanFlag[] = [{ label: "Voice Opt", field: "voice_optimized" }, { label: "TTS Mode", field: "tts_mode" }];
/** llm-bawt's native tool pipeline; agent harnesses bring their own tools. */
const CHAT_TOOL_FLAGS: BooleanFlag[] = [
  { label: "Tools", field: "uses_tools" },
  { label: "Search", field: "uses_search" },
  { label: "Home Assist", field: "uses_home_assistant" },
];

function FlagToggles({ form, onToggle, flags, className }: {
  form: BotEditorForm; onToggle: (field: keyof BotEditorForm) => void; flags: BooleanFlag[]; className: string;
}) {
  return (
    <div className={className}>
      {flags.map((flag) => (
        <ToggleButton key={flag.field} label={flag.label} active={form[flag.field]} onClick={() => onToggle(flag.field)} />
      ))}
    </div>
  );
}

export function VoiceOutputFlags({ form, onToggle }: { form: BotEditorForm; onToggle: (field: keyof BotEditorForm) => void }) {
  return <FlagToggles form={form} onToggle={onToggle} flags={VOICE_FLAGS} className="flex flex-wrap gap-1" />;
}

export const CHAT_TOOL_NAMES = CHAT_TOOL_FLAGS.map((flag) => flag.label).join(" · ");

export function ChatToolFlags({ form, onToggle }: { form: BotEditorForm; onToggle: (field: keyof BotEditorForm) => void }) {
  return (
    <div className="flex flex-col gap-x-6 px-[var(--pad)] py-1 @[526px]:flex-row @[526px]:flex-wrap">
      {CHAT_TOOL_FLAGS.map((flag) => (
        <label key={flag.field} className="flex cursor-pointer items-center gap-2 text-body text-white/90">
          {flag.label}
          <SettingSwitch label={flag.label} on={form[flag.field]} onChange={() => onToggle(flag.field)} />
        </label>
      ))}
    </div>
  );
}

/** The combined flags block, used by the new-bot editor. */
export function FeatureFlagsSection({
  form,
  setForm,
  onToggle,
  settingApplies,
  botType,
  draftMode = false,
}: {
  form: BotEditorForm;
  setForm: SetForm;
  onToggle: (field: keyof BotEditorForm) => void;
  settingApplies: (key: string) => boolean;
  botType: "chat" | "agent";
  draftMode?: boolean;
}) {
  return (
    <div className="rounded-lg border border-white/10 bg-black/20 p-2 space-y-2.5">
      <p className="text-caption uppercase tracking-[0.14em] text-white/35">Feature Flags</p>

      {settingApplies("session_memory_continuity") && (
        <SessionContinuityControls form={form} setForm={setForm} botType={botType} inheritable={draftMode} />
      )}

      {/* All bots — memory/context & voice output apply to chat AND agent backends */}
      <div className="space-y-1">
        <p className="text-caption uppercase tracking-[0.12em] text-white/25">All bots</p>
        <FlagToggles form={form} onToggle={onToggle} flags={[MEMORY_FLAG, ...VOICE_FLAGS]} className="grid grid-cols-3 sm:grid-cols-4 gap-1" />
      </div>

      <div className="space-y-1">
        <p className="text-caption uppercase tracking-[0.12em] text-white/25">Chat bots only</p>
        <FlagToggles form={form} onToggle={onToggle} flags={CHAT_TOOL_FLAGS} className="grid grid-cols-3 sm:grid-cols-4 gap-1" />
      </div>
    </div>
  );
}
