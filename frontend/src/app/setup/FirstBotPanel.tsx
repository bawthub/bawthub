import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

import { Notice } from "@/lib/ui";
import { AddModelDialog } from "@/app/models/AddModelDialog";
import { type EndpointScope, harnessForPick } from "@/app/models/endpointOptions";
import { ModelSelect } from "@/app/models/ModelSelect";
import { fetchModelEndpoints, useModelEndpoints } from "@/app/models/useModelEndpoints";
import type { ModelEndpointRow } from "@/lib/api-types";
import ProviderAccountsPanel from "@/app/providers/ProviderConnections";
import { isInferenceAccount } from "@/app/providers/useProviders";

import { TENANT_AGENT_BACKEND, selectAddedEndpoint } from "./api";
import { NEW_BOT_SLUG_MAX, botSlugFromName } from "@/lib/botSlug";
import { BotIdentityFields } from "./BotIdentityFields";

export interface FirstBotDraft {
  harness: string;
  endpointId: number | null;
  modelKey: string;
  accessKey: string;
  avatar: string;
  color: string;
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

const inputClass =
  "min-h-11 w-full rounded-xl border border-white/15 bg-slate-950/70 px-4 text-reading text-white/90 outline-none placeholder:text-white/30 focus-visible:ring-2 focus-visible:ring-cyan-300";

/**
 * The first agent is configured with the same components an admin uses on
 * Tools › Bots: the shared model picker over the runtime's endpoints (grouped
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
    <div className="space-y-6">
      {becomesCoordinator && (
        <p className="text-body leading-6 text-white/75">
          This bot will be your coordinator: the one you start with, which turns what you ask into tasks.
        </p>
      )}
      <section className="space-y-3">
        <h3 className="text-title font-semibold text-white/85">1. Model</h3>
        <p className="text-body leading-6 text-white/55">
          Choose your bot&apos;s model. If it isn&apos;t listed yet, add it using the connection you selected.
        </p>
        {libraryEmpty ? (
          <div className="space-y-3 rounded-xl border border-cyan-300/20 bg-cyan-400/[0.06] p-4">
            <p className="text-body leading-6 text-white/75">
              Your library has no models yet. Choose one from the provider you just connected.
            </p>
            <button
              type="button"
              onClick={openAddModel}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-cyan-400/90 px-4 text-body font-semibold text-slate-950 hover:bg-cyan-300 focus-visible:outline-2 focus-visible:outline-cyan-300"
            >
              <Plus className="h-4 w-4" /> Choose a model
            </button>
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
          triggerClassName="min-h-11 rounded-xl"
        />
        )}
        {!libraryEmpty && (
        <button
          type="button"
          onClick={openAddModel}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-white/15 px-4 text-body font-medium text-white/75 hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-cyan-300"
        >
          <Plus className="h-4 w-4" /> Add a model
        </button>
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
      </section>

      <section className="space-y-3">
        <h3 className="text-title font-semibold text-white/85">2. Your bot</h3>
        <BotIdentityFields draft={draft} onChange={onChange} />
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block space-y-2 text-body font-medium text-white/75">
            <span>Name</span>
            <input
              value={draft.name}
              onChange={(event) => {
                const name = event.target.value;
                onChange({ ...draft, name, slug: draft.slugTouched ? draft.slug : botSlugFromName(name) });
              }}
              placeholder="Assistant"
              className={inputClass}
              autoComplete="off"
            />
          </label>
          <label className="block space-y-2 text-body font-medium text-white/75">
            <span>
              Bot ID <span className="text-white/65">(used in links, up to {NEW_BOT_SLUG_MAX} characters)</span>
            </span>
            <input
              value={draft.slug}
              onChange={(event) => onChange({ ...draft, slug: event.target.value.toLowerCase().replace(/[^a-z0-9_-]+/g, "-"), slugTouched: true })}
              placeholder="assistant"
              className={inputClass}
              autoComplete="off"
            />
          </label>
        </div>
        <label className="block space-y-2 text-body font-medium text-white/75">
          <span>
            Description <span className="text-white/65">(optional)</span>
          </span>
          <input
            value={draft.description}
            onChange={(event) => onChange({ ...draft, description: event.target.value })}
            placeholder="General-purpose assistant with memory and web search"
            className={inputClass}
          />
        </label>
        <label className="block space-y-2 text-body font-medium text-white/75">
          <span>System prompt</span>
          <textarea
            value={draft.systemPrompt}
            onChange={(event) => onChange({ ...draft, systemPrompt: event.target.value })}
            rows={8}
            className="w-full rounded-xl border border-white/15 bg-slate-950/70 px-4 py-3 text-reading leading-7 text-white/90 outline-none placeholder:text-white/30 focus-visible:ring-2 focus-visible:ring-cyan-300"
          />
        </label>
      </section>
    </div>
  );
}
