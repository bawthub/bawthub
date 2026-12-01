import type { Dispatch, SetStateAction } from "react";
import Link from "@/lib/AppLink";
import { RadioGroup } from "@/lib/ui";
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

/** Agents only: inject the shared agent global prompt (inherit / force on / force off). */
export function GlobalPromptControl({
  form,
  setForm,
  globalAgentGlobalPromptEnabled,
}: {
  form: BotEditorForm;
  setForm: SetForm;
  globalAgentGlobalPromptEnabled: boolean;
}) {
  return (
    <label className="block">
      <span className="text-caption text-white/50">Global System Prompt</span>
      <RadioGroup
        label="Global System Prompt"
        orientation="horizontal"
        value={
          form.agent_global_prompt_enabled === null
            ? "inherit"
            : form.agent_global_prompt_enabled
              ? "on"
              : "off"
        }
        onChange={(v) =>
          setForm({
            ...form,
            agent_global_prompt_enabled: v === "inherit" ? null : v === "on",
          })
        }
        options={[
          {
            value: "inherit",
            label: `Inherit (global: ${globalAgentGlobalPromptEnabled ? "on" : "off"})`,
            description: "Follow the global default; tracks it if it changes.",
          },
          { value: "on", label: "On — force enabled", description: "Always inject, regardless of global." },
          { value: "off", label: "Off — force disabled", description: "Never inject, regardless of global." },
        ]}
        size="sm"
        className="mt-1"
      />
      <p className="mt-1 text-caption text-white/35">
        Injects the shared agent global prompt (steer planning to Tasks, not harness plan
        mode). Effective:{" "}
        {(form.agent_global_prompt_enabled ?? globalAgentGlobalPromptEnabled) ? "ON" : "OFF"}.
      </p>
    </label>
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

export function ChatToolFlags({ form, onToggle }: { form: BotEditorForm; onToggle: (field: keyof BotEditorForm) => void }) {
  return <FlagToggles form={form} onToggle={onToggle} flags={CHAT_TOOL_FLAGS} className="flex flex-wrap gap-1" />;
}

/** The combined flags block, used by the new-bot editor. */
export function FeatureFlagsSection({
  form,
  setForm,
  onToggle,
  settingApplies,
  botType,
  globalAgentGlobalPromptEnabled,
  draftMode = false,
}: {
  form: BotEditorForm;
  setForm: SetForm;
  onToggle: (field: keyof BotEditorForm) => void;
  settingApplies: (key: string) => boolean;
  botType: "chat" | "agent";
  globalAgentGlobalPromptEnabled: boolean;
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

      {form.agent_backend !== "default" && (
        <GlobalPromptControl form={form} setForm={setForm} globalAgentGlobalPromptEnabled={globalAgentGlobalPromptEnabled} />
      )}
    </div>
  );
}
