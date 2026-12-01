import { type Dispatch, type SetStateAction, useId, useMemo, useRef, useState } from "react";
import type { BotColorRecord } from "@/lib/botColorUtils";
import type { useBotColors } from "@/app/chat/useBotColors";
import type { BotCreateRequest, ModelEndpoint } from "@/app/tools/api";
import type { ModelRecord } from "@/lib/useModels";
import type { MultiProviderVoice } from "@/app/BawtHubConfigurator";
import { endpointScopeFor, useModelEndpoints, type SelectOption } from "@/lib/ui";
import type { StoredSettingRow } from "../_lib/promptCacheTtl";
import type { BotEditorForm, PromptRevision, PromptSnippet } from "../_lib/types";
import { buildVoiceSelectOptions } from "../_lib/voiceOptions";
import { createDraftPayload } from "../_lib/createDraft";
import { IdentitySection } from "./IdentitySection";
import { ConfigurationSection } from "./ConfigurationSection";
import { FeatureFlagsSection } from "./FeatureFlagsSection";
import { BotTagsSection } from "./BotTagsSection";
import { SystemPromptSection } from "./SystemPromptSection";
import { PromptFullscreenModal } from "./PromptFullscreenModal";

export function NewBotEditor({
  slug, setSlug, draft, setDraft, onClose, onDiscard, colorMap, botColorOptions,
  voices, routeEndpoints, onVisibleEndpointsChange, subagentModels,
  globalPromptCacheTtl, globalAgentGlobalPromptEnabled, settingApplies,
  onCreate, creating, createError,
}: {
  slug: string;
  setSlug: (value: string) => void;
  draft: BotEditorForm;
  setDraft: Dispatch<SetStateAction<BotEditorForm | null>>;
  onClose: () => void;
  onDiscard: () => void;
  colorMap: ReturnType<typeof useBotColors>;
  botColorOptions: BotColorRecord[];
  voices: MultiProviderVoice[];
  routeEndpoints: ModelEndpoint[];
  onVisibleEndpointsChange: (endpoints: ModelEndpoint[]) => void;
  subagentModels: ModelRecord[];
  globalPromptCacheTtl: StoredSettingRow;
  globalAgentGlobalPromptEnabled: boolean;
  settingApplies: (key: string) => boolean;
  onCreate: (payload: BotCreateRequest) => void;
  creating: boolean;
  createError: string | null;
}) {
  const availableEndpoints = useModelEndpoints(endpointScopeFor(draft.agent_backend)).data;
  const [promptPreview, setPromptPreview] = useState(false);
  const [promptFullscreen, setPromptFullscreen] = useState(false);
  const [discardConfirm, setDiscardConfirm] = useState(false);
  const createReasonId = useId();
  const promptRef = useRef<HTMLTextAreaElement | null>(null);
  const [revisions, setRevisions] = useState<PromptRevision[]>([]);
  const [revisionsOpen, setRevisionsOpen] = useState(false);
  const colorSelectOptions = useMemo<SelectOption[]>(() => {
    const choices = botColorOptions.map((color) => ({ value: color.richName, label: color.label }));
    if (draft.color && !choices.some((choice) => choice.value === draft.color)) {
      choices.push({ value: draft.color, label: draft.color });
    }
    return choices;
  }, [botColorOptions, draft.color]);
  const voiceSelectOptions = useMemo(() => buildVoiceSelectOptions(voices, draft.default_voice), [voices, draft.default_voice]);
  let draftIssue: string | null = null;
  let payload: BotCreateRequest | undefined;
  try { payload = createDraftPayload(slug, draft, availableEndpoints); } catch (error) { draftIssue = error instanceof Error ? error.message : "Incomplete draft"; }
  const insertSnippet = (snippet: PromptSnippet) => {
    const text = draft.system_prompt;
    const start = promptRef.current?.selectionStart ?? text.length;
    const end = promptRef.current?.selectionEnd ?? text.length;
    setDraft({ ...draft, system_prompt: `${text.slice(0, start)}${snippet.body}${text.slice(end)}` });
  };
  const onToggle = (field: keyof BotEditorForm) => {
    if (typeof draft[field] === "boolean") setDraft({ ...draft, [field]: !draft[field] });
  };

  return (
    <section aria-label="New bot draft" aria-busy={creating}>
      <fieldset disabled={creating} className="min-w-0 space-y-3 disabled:opacity-70">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-cyan-300/25 bg-cyan-400/[0.06] p-3">
        <div className="min-w-[min(100%,16rem)] flex-1 space-y-2">
          <h2 className="text-body font-semibold text-cyan-100">New bot · unsaved draft</h2>
          <label className="block max-w-sm text-caption text-white/70">
            Bot slug <span aria-hidden="true">*</span>
            <input autoFocus value={slug} onChange={(event) => setSlug(event.target.value)}
              placeholder="my-bot" autoComplete="off"
              className="selection-focus-yellow mt-1 block min-h-11 w-full rounded-lg border border-white/20 bg-black/30 px-3 py-2 font-mono text-reading text-white focus:outline-none" />
          </label>
          {draftIssue && <p role="status" className="text-caption text-amber-200">{draftIssue}</p>}
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-2">
          <button type="button" disabled={!payload || creating} aria-describedby={createReasonId}
            onClick={() => { if (payload && !creating) onCreate(payload); }}
            className="min-h-11 rounded-lg border border-cyan-400/25 bg-cyan-400/10 px-3 text-body text-cyan-100 hover:bg-cyan-400/20 disabled:cursor-not-allowed disabled:opacity-50">{creating ? "Creating…" : "Create bot"}</button>
          <button type="button" onClick={onClose} className="min-h-11 rounded-lg border border-white/20 px-3 text-body text-white/80 hover:bg-white/10">Close draft</button>
          {discardConfirm ? (
            <>
              <span className="text-caption text-amber-200">Discard your unsaved draft?</span>
              <button type="button" onClick={() => { onDiscard(); setDiscardConfirm(false); }} className="min-h-11 rounded-lg border border-red-400/30 px-3 text-body text-red-200 hover:bg-red-500/10">Discard</button>
              <button type="button" onClick={() => setDiscardConfirm(false)} className="min-h-11 rounded-lg border border-white/20 px-3 text-body text-white/80">Keep draft</button>
            </>
          ) : <button type="button" onClick={() => setDiscardConfirm(true)} className="min-h-11 rounded-lg border border-white/20 px-3 text-body text-white/70 hover:bg-white/10">Discard draft</button>}
          <p id={createReasonId} className="w-full max-w-xs text-caption leading-4 text-white/65">{creating ? "Saving the complete bot in one transaction. Keep this page open." : "Create saves this profile, tags and explicit settings together. Inherited settings stay inherited."}</p>
        </div>
        <p className="w-full text-caption text-amber-100/80">Nothing is saved before Create. If no eligible model appears, use Manage beside Model to add one first; this draft will still be here when you return.</p>
      </div>
      {createError && <p role="alert" className="rounded-lg border border-red-400/30 bg-red-500/10 p-3 text-body text-red-200">{createError}</p>}
      <div className="grid min-w-0 grid-cols-1 gap-3 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="min-w-0 space-y-2">
          <IdentitySection form={draft} setForm={setDraft} colorMap={colorMap} colorSelectOptions={colorSelectOptions} />
          <ConfigurationSection form={draft} setForm={setDraft} onVisibleEndpointsChange={onVisibleEndpointsChange}
            subagentModels={subagentModels} routeEndpoints={routeEndpoints} voiceSelectOptions={voiceSelectOptions}
            globalPromptCacheTtl={globalPromptCacheTtl} allowCatalogMutation={false} />
          <FeatureFlagsSection form={draft} setForm={setDraft} onToggle={onToggle} settingApplies={settingApplies}
            botType={draft.agent_backend !== "default" ? "agent" : "chat"}
            globalAgentGlobalPromptEnabled={globalAgentGlobalPromptEnabled} draftMode />
          <BotTagsSection form={draft} setForm={setDraft} />
          <p className="rounded-lg border border-white/10 p-3 text-caption text-white/65">Skills, working memory, context inspection and other live bot actions become available after creation. They are not part of this draft.</p>
        </div>
        <SystemPromptSection form={draft} setForm={setDraft} promptPreview={promptPreview}
          setPromptPreview={setPromptPreview} setPromptFullscreen={setPromptFullscreen} promptRef={promptRef}
          onInsertSnippet={insertSnippet} onSaveRevision={() => {}} revisions={revisions}
          setRevisions={setRevisions} revisionsOpen={revisionsOpen} setRevisionsOpen={setRevisionsOpen} draftMode />
      </div>
      </fieldset>
      {promptFullscreen && !creating && (
        <PromptFullscreenModal form={draft} setForm={setDraft} promptPreview={promptPreview} setPromptPreview={setPromptPreview}
          setPromptFullscreen={setPromptFullscreen} onInsertSnippet={insertSnippet} onSave={() => {}}
          hasChanges={false} saving={false} promptRef={promptRef} />
      )}
    </section>
  );
}
