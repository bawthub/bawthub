import type { Dispatch, SetStateAction } from "react";
import { AdvancedFold, FormGroup, FormRow, IdentityGroup } from "@/app/botForm/Advanced";
import { FIELD, FIELD_PICKER, HINT, WARN_BORDER } from "@/app/botForm/styles";
import { runtimeLabel } from "@/app/models/endpointOptions";
import { backendLabel } from "@/app/models/modelGrouping";
import { ModelSelect } from "@/app/models/ModelSelect";
import { Select, type SelectOption } from "@/lib/ui";
import { effortLevels, effortOptions, shownEffort } from "@/lib/reasoningEffort";
import type { ModelRecord } from "@/lib/useModels";
import { SettingSwitch } from "../../settings/context/_components/ContextSettingEditor";
import type { DraftField } from "../_lib/createDraft";
import { PROMPT_CACHE_TTLS, resolvePromptCacheTtl, TTL_INHERIT, ttlFromSelect, ttlSelectValue, type StoredSettingRow } from "../_lib/promptCacheTtl";
import type { BotEditorForm } from "../_lib/types";
import type { useBotRuntime } from "../_lib/useBotRuntime";
import { useCompactSize } from "../_lib/compactSize";
import { useInheritedTimeout } from "../_lib/useInheritedTimeout";
import { BotEditorTags } from "./BotIdentityHeader";
import { BotVoiceSelect } from "./BotVoiceSelect";

/** Values are the server's history scopes; "" keeps following the server. */
const CARRIED: SelectOption[] = [
  { value: "", label: "Server default" }, { value: "inline+summaries", label: "Messages and summaries" },
  { value: "inline", label: "Recent messages" }, { value: "summaries", label: "Summaries" }, { value: "none", label: "Nothing" },
];
const TTL_LABEL = { "5m": "5 minutes", "1h": "1 hour" } as const;

type Switched = "requires_memory" | "uses_tools" | "uses_search" | "uses_home_assistant" | "voice_optimized" | "tts_mode";

export interface AdvancedIds { slug: string; compact: string; timeout: string; runtime: string }

function summaryOf(draft: BotEditorForm, runtime: string, voice: string | null): string[] {
  const agent = draft.agent_backend !== "default";
  const memory = !draft.requires_memory ? "memory off" : !agent && draft.uses_tools ? "memory and tools on" : "memory on";
  return [runtimeLabel(runtime), memory, voice ? `voice ${voice}` : "app default voice"];
}

/** The settings a new bot can start without touching. */
export function NewBotAdvanced({ open, onToggle, ids, draft, setDraft, slug, slugFollows, onSlug, onSlugBlur, issues, runtime, voiceOptions, subagentModels, hasRoute, globalPromptCacheTtl }: {
  open: boolean;
  onToggle: () => void;
  ids: AdvancedIds;
  draft: BotEditorForm;
  setDraft: Dispatch<SetStateAction<BotEditorForm | null>>;
  slug: string;
  slugFollows: boolean;
  onSlug: (slug: string) => void;
  onSlugBlur: () => void;
  issues: Partial<Record<DraftField, string>>;
  runtime: ReturnType<typeof useBotRuntime>;
  voiceOptions: SelectOption[];
  subagentModels: ModelRecord[];
  /** The chosen model's route is known, so helper models can be offered. */
  hasRoute: boolean;
  globalPromptCacheTtl: StoredSettingRow;
}) {
  const inheritedTimeout = useInheritedTimeout();
  const compact = useCompactSize(draft);
  const agent = draft.agent_backend !== "default";
  const claude = draft.agent_backend === "claude-code";
  const set = (changes: Partial<BotEditorForm>) => setDraft((prev) => prev && { ...prev, ...changes });
  const toggle = (label: string, field: Switched) => <SettingSwitch label={label} on={draft[field]} onChange={(on) => set({ [field]: on })} />;
  const pick = (label: string, value: string, options: SelectOption[], onChange: (value: string) => void) => (
    <Select value={value} options={options} onChange={onChange} ariaLabel={label} align="end" menuMinWidth={200}
      className="w-full min-w-0" triggerClassName={FIELD_PICKER} />
  );
  const voiceName = voiceOptions.find((option) => option.value === draft.default_voice)?.label ?? draft.default_voice;
  const { fallback } = runtime;
  const efforts = effortLevels(runtime.selected, false);

  return (
    <AdvancedFold open={open} onToggle={onToggle} summary={summaryOf(draft, runtime.runtime, draft.default_voice ? voiceName : null)}>
      {/* Two columns that grow on their own, so a long box never leaves a hole beside a short one. */}
      <div className="grid items-start gap-3 @[48rem]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-3">
          <FormGroup title="How it runs">
            <FormRow label="Runs as" note={agent ? "Works with files and runs commands." : "Talks, and uses BawtHub's own tools."}>
              <div id={ids.runtime} className="w-full min-w-0">
                {pick("Runs as", runtime.runtime, runtime.runtimeOptions, (value) => void runtime.changeRuntime(value))}
              </div>
            </FormRow>
            {fallback.shown && (
              <FormRow label="Fallback model" note={fallback.problem ?? "Takes over when the main model hits its limit."} warn={!!fallback.problem}>
                <ModelSelect mode="endpoint" value={draft.secondary_endpoint_id} endpoints={fallback.endpoints}
                  loading={fallback.loading} error={fallback.error} subtitle={backendLabel("claude-code")}
                  onChange={(endpoint) => set({ secondary_endpoint_id: endpoint?.id ?? null })}
                  includeNone placeholder="None" className="w-full min-w-0" triggerClassName={FIELD_PICKER} />
              </FormRow>
            )}
            {claude && (
              <>
                {efforts.length > 0 && (
                  <FormRow label="Effort" note="How deeply it thinks each turn.">
                    {pick("Effort", shownEffort(draft.agent_effort, efforts), effortOptions(efforts, "Default (high)"), (value) => set({ agent_effort: value }))}
                  </FormRow>
                )}
                <FormRow label="Max turns" note="How long it can keep working alone.">
                  <input type="number" min={1} inputMode="numeric" aria-label="Max turns" placeholder="Default" className={FIELD}
                    value={draft.agent_max_turns} onChange={(event) => set({ agent_max_turns: event.target.value })} />
                </FormRow>
                <FormRow label="Helper model" note="For subagents and background jobs.">
                  <ModelSelect value={draft.agent_subagent_model} models={subagentModels} agentBackend={draft.agent_backend}
                    onChange={(value) => set({ agent_subagent_model: value })} disabled={!hasRoute}
                    includeNone placeholder="Same as main" className="w-full min-w-0" triggerClassName={FIELD_PICKER} />
                </FormRow>
                <FormRow label="Prompt cache">
                  {pick("Prompt cache", ttlSelectValue(draft.agent_prompt_cache_ttl), [
                    { value: TTL_INHERIT, label: `Inherit (${resolvePromptCacheTtl(null, globalPromptCacheTtl).value ?? "Claude Code default"})` },
                    ...PROMPT_CACHE_TTLS.map((ttl) => ({ value: ttl, label: TTL_LABEL[ttl] })),
                  ], (value) => set({ agent_prompt_cache_ttl: ttlFromSelect(value, draft.agent_prompt_cache_ttl) }))}
                </FormRow>
              </>
            )}
            {agent && !claude && (
              <FormRow label="Session key">
                <input aria-label="Session key" placeholder="main" autoComplete="off" className={`font-mono ${FIELD}`}
                  value={draft.agent_session_key} onChange={(event) => set({ agent_session_key: event.target.value })} />
              </FormRow>
            )}
            {agent && (
              <FormRow label="Compact size" note={issues.compact ?? compact.note} warn={!!issues.compact}>
                <input id={ids.compact} type="number" inputMode="numeric" aria-label="Compact size in tokens" placeholder={compact.placeholder}
                  aria-invalid={issues.compact ? true : undefined} className={`${FIELD} ${issues.compact ? WARN_BORDER : ""}`}
                  value={draft.agent_compact_size} onChange={(event) => set({ agent_compact_size: event.target.value })} />
              </FormRow>
            )}
            {agent && (
              <FormRow label="Timeout" note={issues.timeout ?? "In seconds."} warn={!!issues.timeout}>
                <input id={ids.timeout} type="number" inputMode="numeric" aria-label="Timeout in seconds" placeholder={inheritedTimeout}
                  aria-invalid={issues.timeout ? true : undefined} className={`${FIELD} ${issues.timeout ? WARN_BORDER : ""}`}
                  value={draft.agent_timeout} onChange={(event) => set({ agent_timeout: event.target.value })} />
              </FormRow>
            )}
          </FormGroup>
          <FormGroup title="Memory and tools">
            <FormRow label="Long-term memory" note="Remembers you between chats.">{toggle("Long-term memory", "requires_memory")}</FormRow>
            <FormRow label="New chats start with">
              {pick("New chats start with", draft.history_scope_override ? draft.history_scope : "", CARRIED, (scope) => set(scope
                ? { history_scope: scope, session_memory_continuity: scope !== "none", history_scope_override: true }
                : { history_scope_override: false }))}
            </FormRow>
            {agent ? (
              <p className={`border-t border-white/[0.07] py-2.5 ${HINT}`}>{runtimeLabel(runtime.runtime)} brings its own tools and web search.</p>
            ) : (
              <>
                <FormRow label="Tools" note="Tasks, memory, pictures and more.">{toggle("Tools", "uses_tools")}</FormRow>
                <FormRow label="Web search">{toggle("Web search", "uses_search")}</FormRow>
                <FormRow label="Home Assistant">{toggle("Home Assistant", "uses_home_assistant")}</FormRow>
              </>
            )}
          </FormGroup>
        </div>
        <div className="min-w-0 space-y-3">
          <IdentityGroup slug={slug} slugId={ids.slug} follows={slugFollows} issue={issues.slug} onSlug={onSlug} onSlugBlur={onSlugBlur}
            description={draft.description} onDescription={(description) => set({ description })} />
          <FormGroup title="Voice">
            <FormRow label="Voice">
              <BotVoiceSelect value={draft.default_voice} onChange={(default_voice) => set({ default_voice })} options={voiceOptions}
                className="w-full" triggerClassName={FIELD_PICKER} />
            </FormRow>
            <FormRow label="Voice Opt" note="Writes replies for listening.">{toggle("Voice Opt", "voice_optimized")}</FormRow>
            <FormRow label="TTS Mode" note="Adds speaking instructions.">{toggle("TTS Mode", "tts_mode")}</FormRow>
          </FormGroup>
          <FormGroup title="Tags">
            <div className="flex flex-wrap items-center gap-2 py-2.5"><BotEditorTags form={draft} setForm={setDraft} draft /></div>
          </FormGroup>
        </div>
      </div>
      <p className={`px-1 pt-3 ${HINT}`}>Skills, always-ready tools and working memory are on the bot&apos;s page once it exists.</p>
    </AdvancedFold>
  );
}
