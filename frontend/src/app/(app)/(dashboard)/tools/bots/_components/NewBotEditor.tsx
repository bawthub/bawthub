import { type Dispatch, type SetStateAction, useEffect, useId, useMemo, useState } from "react";
import type { BotCreateRequest, ModelEndpoint } from "@/app/tools/api";
import type { ModelRecord } from "@/lib/useModels";
import type { MultiProviderVoice } from "@/app/BawtHubConfigurator";
import { BotBasics, ModelField } from "@/app/botForm/BotBasics";
import { followedIdNote } from "@/app/botForm/followedId";
import { FORM_SIZES, HINT, LINK, PICKER, PICKER_WARN, WARN } from "@/app/botForm/styles";
import { usePromptWriter } from "@/app/botForm/usePromptWriter";
import { runtimeLabel } from "@/app/models/endpointOptions";
import { backendLabel } from "@/app/models/modelGrouping";
import { ModelSelect } from "@/app/models/ModelSelect";
import { useRouter } from "@/lib/routing";
import { Button, Notice } from "@/lib/ui";
import { useBots } from "@/lib/useBots";
import { blankBotDraft, createDraftPayload, draftIssues, draftSlug, type DraftField } from "../_lib/createDraft";
import { sameBotDraft } from "../_lib/draftStorage";
import type { StoredSettingRow } from "../_lib/promptCacheTtl";
import type { BotEditorForm } from "../_lib/types";
import { useBotRuntime } from "../_lib/useBotRuntime";
import { useNewBotStart } from "../_lib/useNewBotStart";
import { buildVoiceSelectOptions } from "../_lib/voiceOptions";
import { NewBotAdvanced } from "./NewBotAdvanced";
import { NewBotFooter } from "./NewBotFooter";

const NEEDS: Record<DraftField, string> = { name: "a name", model: "a model", slug: "a different ID", compact: "a different compact size", timeout: "a different timeout" };
const MODELS_PAGE = "/settings/models";

/** New Bot asks for a name, what the bot should do and a model. The rest waits under Advanced, already set to work. */
export function NewBotEditor({
  typedSlug, setTypedSlug, draft, setDraft, onClose, onStartOver,
  voices, routeEndpoints, onVisibleEndpointsChange, subagentModels, globalPromptCacheTtl,
  onCreate, creating, createError,
}: {
  /** The ID the user typed; null while it follows the name. */
  typedSlug: string | null;
  setTypedSlug: (value: string | null) => void;
  draft: BotEditorForm;
  setDraft: Dispatch<SetStateAction<BotEditorForm | null>>;
  onClose: () => void;
  onStartOver: () => void;
  voices: MultiProviderVoice[];
  routeEndpoints: ModelEndpoint[];
  onVisibleEndpointsChange: (endpoints: ModelEndpoint[]) => void;
  subagentModels: ModelRecord[];
  globalPromptCacheTtl: StoredSettingRow;
  onCreate: (payload: BotCreateRequest) => void;
  creating: boolean;
  createError: string | null;
}) {
  const router = useRouter();
  const id = useId();
  const ids = { name: `${id}-name`, model: `${id}-model`, slug: `${id}-slug`, compact: `${id}-compact`, timeout: `${id}-timeout`, runtime: `${id}-runtime` };
  const { bots } = useBots({ includeInactive: true });
  const used = useMemo(() => new Set(bots.map((bot) => bot.slug)), [bots]);
  const slug = draftSlug(typedSlug, draft.name, used);
  const { start, noModels } = useNewBotStart(draft, setDraft);
  const runtime = useBotRuntime({ form: draft, setForm: setDraft, onVisibleEndpointsChange, pickSoleModel: true });
  const setPrompt = (system_prompt: string) => setDraft((prev) => prev && { ...prev, system_prompt });
  const writer = usePromptWriter({ text: draft.system_prompt, name: draft.name, onText: setPrompt });
  const voiceOptions = useMemo(() => buildVoiceSelectOptions(voices, draft.default_voice), [voices, draft.default_voice]);

  const [advancedOpen, setAdvancedOpen] = useState(false);
  // Nothing is called missing until the user presses Create.
  const [attempted, setAttempted] = useState(false);
  const [slugLeft, setSlugLeft] = useState(false);
  const [payloadError, setPayloadError] = useState<string | null>(null);
  // A field to go to once it is on screen; a new object each time, so asking twice works.
  const [goTo, setGoTo] = useState<{ id: string } | null>(null);
  useEffect(() => {
    if (!goTo) return;
    const target = document.getElementById(goTo.id);
    const control = target?.matches("input") ? target : target?.querySelector<HTMLElement>("button");
    control?.focus({ preventScroll: true });
    control?.scrollIntoView({ block: "center" });
  }, [goTo]);

  const found = draftIssues(typedSlug, draft, runtime.endpoints, used);
  const issues: typeof found = attempted ? found
    // An ID someone else has is worth saying at once; a half-typed one is not.
    : { slug: slugLeft || used.has(slug) ? found.slug : undefined };
  const blank = blankBotDraft();
  const dirty = !sameBotDraft({ slug: typedSlug, form: draft }, { slug: null, form: blank })
    && !(start && sameBotDraft({ slug: typedSlug, form: draft }, { slug: null, form: { ...blank, ...start } }));

  const openAdvancedAt = (target: string) => {
    setAdvancedOpen(true);
    setGoTo({ id: target });
  };
  const create = () => {
    if (creating) return;
    setAttempted(true);
    const [first] = Object.keys(found) as DraftField[];
    if (first === "slug" || first === "compact" || first === "timeout") openAdvancedAt(ids[first]);
    else if (first) setGoTo({ id: ids[first] });
    if (first) return;
    writer.cancel();
    try {
      const payload = createDraftPayload(typedSlug, draft, runtime.endpoints, used);
      setPayloadError(null);
      onCreate(payload);
    } catch (error) {
      setPayloadError(error instanceof Error ? error.message : "This draft can't be created yet.");
    }
  };

  const agent = draft.agent_backend !== "default";
  const modelProblem = runtime.refusal ? `This model can't be used: ${runtime.refusal}`
    : issues.model ?? (runtime.notice?.kind === "problem" ? runtime.notice.text : null);
  const problem = createError ?? payloadError;

  return (
    <section aria-label="New bot" aria-busy={creating} className="@container mx-auto w-full max-w-[52rem]">
      <fieldset disabled={creating} className={`min-w-0 space-y-3 disabled:opacity-70 ${FORM_SIZES}`}>
        <h2 className="px-1 pt-1 text-title font-semibold text-white">New bot</h2>
        <BotBasics
          fields={{ name: draft.name, avatar: draft.avatar, color: draft.color, prompt: draft.system_prompt }}
          onChange={({ prompt, ...changes }) => {
            setDraft((prev) => prev && { ...prev, ...changes });
            if (prompt !== undefined) setPrompt(prompt);
          }}
          writer={writer} canWrite={!noModels} nameId={ids.name} nameMissing={!!issues.name}
          nameNote={typedSlug === null ? followedIdNote(draft.name, slug, bots) : null}
          model={noModels ? (
            <ModelField>
              <div id={ids.model} className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2.5">
                <p className="min-w-0 flex-1 basis-56 text-body text-amber-100">No models are connected yet. Connect one and come back; this draft will still be here.</p>
                <Button variant="warning" size="lg" className="min-h-11 @max-[36rem]:w-full" onClick={() => router.push(MODELS_PAGE)}>Connect a model</Button>
              </div>
            </ModelField>
          ) : (
            <ModelField action={<button type="button" onClick={() => router.push(MODELS_PAGE)} className={LINK}>Manage models</button>}>
              <div id={ids.model}>
                <ModelSelect mode="endpoint" value={draft.endpoint_id} onChange={runtime.pickEndpoint} endpoints={runtime.endpoints}
                  loading={runtime.endpointsLoading} error={runtime.endpointsError}
                  subtitle={backendLabel(draft.agent_backend)} currentLabel={draft.default_model || null}
                  placeholder={runtime.notice?.kind === "finding" ? runtime.notice.text : "Choose a model"}
                  triggerClassName={modelProblem ? PICKER_WARN : PICKER} />
              </div>
              <p role="status" className={`${WARN} empty:hidden`}>{modelProblem}</p>
              <p className={HINT}>
                {agent ? `Runs on ${runtimeLabel(runtime.runtime)}, so it can work with files and run commands.` : "Runs as a chat bot."}{" "}
                <button type="button" onClick={() => openAdvancedAt(ids.runtime)} className={LINK}>Change</button>
              </p>
            </ModelField>
          )}
        />
        <NewBotAdvanced open={advancedOpen} onToggle={() => setAdvancedOpen((open) => !open)} ids={ids} draft={draft} setDraft={setDraft}
          slug={slug} slugFollows={typedSlug === null}
          onSlug={(value) => { setSlugLeft(false); setTypedSlug(value || null); }} onSlugBlur={() => setSlugLeft(true)}
          issues={issues} runtime={runtime} voiceOptions={voiceOptions} subagentModels={subagentModels}
          hasRoute={routeEndpoints.length > 0} globalPromptCacheTtl={globalPromptCacheTtl} />
        {problem && <Notice tone="error">{problem}</Notice>}
        <NewBotFooter needs={attempted ? (Object.keys(found) as DraftField[]).map((field) => NEEDS[field]) : []} dirty={dirty} creating={creating}
          onStartOver={onStartOver} onClose={onClose} onCreate={create} />
      </fieldset>
    </section>
  );
}
