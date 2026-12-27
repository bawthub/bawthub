import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

import { AdvancedFold, IdentityGroup } from "@/app/botForm/Advanced";
import { BotBasics, ModelField } from "@/app/botForm/BotBasics";
import { followedIdNote } from "@/app/botForm/followedId";
import { FORM_SIZES, LINK, PICKER } from "@/app/botForm/styles";
import { usePromptWriter } from "@/app/botForm/usePromptWriter";
import { Button, Notice } from "@/lib/ui";
import { useBots } from "@/lib/useBots";
import { AddModelDialog } from "@/app/models/AddModelDialog";
import { type EndpointScope, harnessForPick } from "@/app/models/endpointOptions";
import { ModelSelect } from "@/app/models/ModelSelect";
import { fetchModelEndpoints, useModelEndpoints } from "@/app/models/useModelEndpoints";
import type { ModelEndpointRow } from "@/lib/api-types";
import ProviderAccountsPanel from "@/app/providers/ProviderConnections";
import { isInferenceAccount } from "@/app/providers/useProviders";

import { TENANT_AGENT_BACKEND, selectAddedEndpoint } from "./api";
import { isNewBotSlug, NEW_BOT_SLUG_RULE } from "@/lib/botSlug";

export interface FirstBotDraft {
  harness: string;
  endpointId: number | null;
  modelKey: string;
  accessKey: string;
  avatar: string;
  color: string;
  /** While it follows the name, `useFirstBotDraft` works it out on every read. */
  slug: string;
  slugTouched: boolean;
  name: string;
  description: string;
  systemPrompt: string;
}

/** The tenant's single agent runtime; its endpoint list is the picker's list. */
const TENANT_SCOPE: EndpointScope = { kind: "agent", backend: TENANT_AGENT_BACKEND };

export const EMPTY_DRAFT: FirstBotDraft = {
  harness: TENANT_AGENT_BACKEND,
  endpointId: null,
  modelKey: "",
  accessKey: "",
  avatar: "🤖",
  color: "cyan",
  slug: "",
  slugTouched: false,
  name: "",
  description: "",
  systemPrompt: "",
};

interface FirstBotPanelProps {
  draft: FirstBotDraft;
  onChange: Dispatch<SetStateAction<FirstBotDraft>>;
  connectionIssue: string | null;
  onFixConnection: () => void;
  onRecheck: () => void;
  /** The server will make this bot the install's coordinator. */
  becomesCoordinator?: boolean;
}

/**
 * The first agent is made with the same form as Tools › Bots › New bot (name,
 * what it should do, model) and the shared model picker over the runtime's endpoints (grouped
 * by route, with the server's eligibility), and the Add model dialog when the
 * model you want isn't in the library yet.
 */
export function FirstBotPanel({ draft, onChange, connectionIssue, onFixConnection, onRecheck, becomesCoordinator = false }: FirstBotPanelProps) {
  const queryClient = useQueryClient();
  const endpointQuery = useModelEndpoints(TENANT_SCOPE);
  const [addAttempt, setAddAttempt] = useState({ id: 0, open: false });
  const activeAddAttempt = useRef<number | null>(null);
  const openAddModel = () => setAddAttempt((attempt) => ({ id: attempt.id + 1, open: true }));
  const closeAddModel = () => {
    if (activeAddAttempt.current === addAttempt.id) activeAddAttempt.current = null;
    setAddAttempt((current) => current.id === addAttempt.id ? { ...current, open: false } : current);
  };
  useLayoutEffect(() => {
    activeAddAttempt.current = addAttempt.open ? addAttempt.id : null;
    return () => { activeAddAttempt.current = null; };
  }, [addAttempt]);
  const [addNotice, setAddNotice] = useState<string | null>(null);
  const current = endpointQuery.data?.find((endpoint) => endpoint.id === draft.endpointId);
  // A fresh tenant has no catalog rows by design: the first model is picked
  // from the connected provider's live catalog. With an empty library, open
  // that discovery once instead of showing an empty picker.
  const libraryEmpty = endpointQuery.isSuccess && endpointQuery.data.length === 0;
  const [autoOpened, setAutoOpened] = useState(false);
  if (libraryEmpty && !autoOpened) {
    setAutoOpened(true);
    setAddAttempt((attempt) => ({ id: attempt.id + 1, open: true }));
  }

  const id = useId();
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const { bots } = useBots({ includeInactive: true });
  const writer = usePromptWriter({
    text: draft.systemPrompt, name: draft.name,
    onText: (systemPrompt) => onChange((latest) => ({ ...latest, systemPrompt })),
  });
  // An ID left empty goes back to following the name.
  const setSlug = (typed: string) => onChange((latest) => typed
    ? { ...latest, slug: typed.toLowerCase().replace(/[^a-z0-9_-]+/g, "-"), slugTouched: true }
    : { ...latest, slug: "", slugTouched: false });

  async function onModelAdded(_alias: string, created: ModelEndpointRow) {
    await queryClient.invalidateQueries({ queryKey: ["model-catalog"] });
    // Saving can outlive dismissal or leaving this step. Refresh the library,
    // but only the same still-open dialog can select a model in the draft.
    if (activeAddAttempt.current !== addAttempt.id) return;
    const endpoints = await fetchModelEndpoints(queryClient, TENANT_SCOPE);
    if (activeAddAttempt.current !== addAttempt.id) return;
    const result = selectAddedEndpoint(created.id, endpoints, TENANT_AGENT_BACKEND);
    if (result.kind === "selected") {
      setAddNotice(null);
      const selected = endpoints.find((endpoint) => endpoint.id === created.id);
      onChange((latest) => ({ ...latest, ...result.selection, accessKey: selected?.access_path_key ?? latest.accessKey }));
    } else if (result.kind === "refused") {
      setAddNotice(`Model added. ${result.reason ?? "Its provider isn't usable yet."}`);
    } else {
      setAddNotice("Model added, but this connection can't run your bot. Choose another model or fix its connection.");
    }
  }

  return (
    <div className={`@container space-y-3 ${FORM_SIZES}`}>
      {becomesCoordinator && (
        <p className="text-body leading-6 text-white/75">
          This bot will be your coordinator: the one you start with, which turns what you ask into tasks.
        </p>
      )}
      <BotBasics
        fields={{ name: draft.name, avatar: draft.avatar, color: draft.color, prompt: draft.systemPrompt }}
        onChange={(changes) => onChange((latest) => ({ ...latest, ...changes }))}
        writer={writer} canWrite={endpointQuery.isSuccess && !libraryEmpty} nameId={`${id}-name`}
        nameNote={draft.slugTouched ? null : followedIdNote(draft.name, draft.slug, bots)}
        model={(
      <ModelField action={!libraryEmpty && <button type="button" onClick={openAddModel} className={LINK}>Add a model</button>}>
        {libraryEmpty ? (
          <div className="space-y-3 rounded-xl border border-cyan-300/20 bg-cyan-400/[0.06] p-4">
            <p className="text-body leading-6 text-white/75">
              Your bot needs a model to think with. If you haven’t connected an AI service yet, you can do that here too.
            </p>
            <Button variant="primary" size="lg" className="min-h-11" onClick={openAddModel}><Plus className="h-4 w-4" aria-hidden /> Choose a model</Button>
          </div>
        ) : (
        <ModelSelect
          mode="endpoint"
          value={draft.endpointId}
          onChange={(endpoint) => {
            setAddNotice(null);
            onChange(
              endpoint
                ? { ...draft, harness: harnessForPick(endpoint, TENANT_SCOPE), endpointId: endpoint.id, modelKey: endpoint.model_key, accessKey: endpoint.access_path_key }
                : { ...draft, harness: TENANT_AGENT_BACKEND, endpointId: null, modelKey: "" },
            );
          }}
          endpoints={endpointQuery.data}
          loading={endpointQuery.isLoading}
          error={endpointQuery.error ? endpointQuery.error.message : null}
          subtitle="Your bot's model"
          currentLabel={draft.modelKey || null}
          onAddModel={openAddModel}
          placeholder="Choose a model"
          triggerClassName={PICKER}
        />
        )}
        {addNotice && (
          <p role="status" className="text-body leading-6 text-amber-200/90">
            {addNotice}
          </p>
        )}
        {draft.endpointId !== null && connectionIssue && <Notice tone="warning" live action={<>
            <button type="button" onClick={onFixConnection} className="min-h-11 rounded-lg border border-white/20 px-3">Fix connection</button>
            <button type="button" onClick={onRecheck} className="min-h-11 rounded-lg border border-white/20 px-3">Check again</button>
          </>}>
          <p>{connectionIssue}</p>
          <p>Your bot details are kept. Reconnect the provider or choose another model.</p>
        </Notice>}
        <AddModelDialog
          key={addAttempt.id}
          open={addAttempt.open}
          onClose={closeAddModel}
          suggestedAgentBackend={TENANT_AGENT_BACKEND}
          suggestedProvider={current?.access_vendor}
          suggestedAccessKey={current?.access_path_key ?? draft.accessKey}
          requireUsableRoute
          connectionSetup={<ProviderAccountsPanel include={isInferenceAccount} />}
          targetLabel="your first bot"
          onAdded={onModelAdded}
        />
      </ModelField>
        )}
      />
      <AdvancedFold open={advancedOpen} onToggle={() => setAdvancedOpen((open) => !open)}
        summary={[draft.slug ? `ID ${draft.slug}` : "ID follows the name", draft.description.trim() ? "introduction written" : "no introduction"]}>
        <IdentityGroup slug={draft.slug} slugId={`${id}-slug`} follows={!draft.slugTouched}
          issue={draft.slugTouched && !isNewBotSlug(draft.slug) ? NEW_BOT_SLUG_RULE : undefined}
          onSlug={setSlug} description={draft.description} onDescription={(description) => onChange((latest) => ({ ...latest, description }))} />
      </AdvancedFold>
    </div>
  );
}
