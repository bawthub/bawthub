"use client";

import { ChevronRight, Cpu, Loader2 } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { AddModelDialog } from "@/app/models/AddModelDialog";
import { ModelSelect } from "@/app/models/ModelSelect";
import { ProviderIcon } from "@/app/models/modelProviders";
import { endpointAssignment, endpointScopeFor } from "@/app/models/endpointOptions";
import { fetchModelEndpoints, useModelEndpoints } from "@/app/models/useModelEndpoints";
import { isSelectable } from "@/app/models/endpointOptions";
import { backendLabel } from "@/app/models/modelGrouping";
import { toolsApi } from "@/app/tools/api";
import type { ModelEndpoint } from "@/lib/api-types";
import { useBotBySlug } from "@/lib/useBots";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { useModels } from "@/lib/useModels";
import { useHoldMenuLayout } from "./AnchoredChatActionsPanel";

/**
 * The chat bot's model choice: its runtime's endpoints, grouped by route with
 * the server's eligibility, so a pick names one model on one route and saves
 * exactly that endpoint plus the harness the server stamped on the row. The
 * save's own refusal (e.g. an unconnected provider) is returned as `error`.
 */
function useChatModelChoice(botSlug: string) {
  const { bot, invalidateBots } = useBotBySlug(botSlug);
  const { invalidateModels } = useModels();
  const queryClient = useQueryClient();
  const isAdmin = useIsAdmin();
  const scope = endpointScopeFor(bot?.agent_backend);
  const endpointQuery = useModelEndpoints(scope);
  const [optimistic, setOptimistic] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  // A resize must not swap the menu layout out from under the open editor.
  useHoldMenuLayout(addOpen);

  const save = async (endpoint: ModelEndpoint | null) => {
    if (!bot || (endpoint?.id ?? null) === (bot.endpoint_id ?? null)) return;
    setOptimistic(endpoint?.id ?? null);
    setSaving(true);
    setError(null);
    try {
      await toolsApi.patchBotProfile(botSlug, endpoint
        ? endpointAssignment(endpoint, scope)
        : { default_model: null, endpoint_id: null });
      await invalidateBots();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Couldn't save the model change.");
    } finally {
      // Optimism is only for this write; bot-profile events own the value.
      setOptimistic(null);
      setSaving(false);
    }
  };

  const onAdded = async (_alias: string, row: { id: number }) => {
    await invalidateModels();
    await queryClient.invalidateQueries({ queryKey: ["model-catalog", "endpoints"] });
    const added = (await fetchModelEndpoints(queryClient, scope)).find((endpoint) => endpoint.id === row.id);
    if (!added) {
      setError(`Model added, but ${backendLabel(bot?.agent_backend)} can't run it.`);
    } else if (!isSelectable(added)) {
      setError(`Model added. ${added.eligibility?.reason ?? "Its provider isn't usable yet."}`);
    } else {
      await save(added);
    }
  };

  const endpoints = endpointQuery.data;
  // Claude SDK transcripts are model-agnostic, so a Claude-harness bot RESUMES
  // its thread on the new model (resolve_agent_session_key skips its model
  // guard for claude_code). Codex keeps the guard: its session is model-bound,
  // so switching there starts a fresh provider session.
  const isCodex = (bot?.agent_backend ?? "").toLowerCase() === "codex";
  const addDialog = bot ? (
    <AddModelDialog
      open={addOpen}
      onClose={() => setAddOpen(false)}
      suggestedAgentBackend={scope.kind === "agent" ? scope.backend : undefined}
      suggestedHarness={scope.kind === "chat" ? "chat" : undefined}
      suggestedProvider={endpoints?.find((endpoint) => endpoint.id === bot.endpoint_id)?.access_vendor}
      targetLabel="this chat"
      onAdded={onAdded}
    />
  ) : null;
  return {
    bot,
    endpoints,
    endpointQuery,
    value: optimistic ?? bot?.endpoint_id ?? null,
    saving,
    error,
    save,
    // The server lets only an admin add a model or connect a provider.
    openAdd: isAdmin ? () => setAddOpen(true) : undefined,
    addDialog,
    footerNote: isCodex
      ? "Applies from your next message — changing the model starts a fresh session."
      : "Applies from your next message.",
  };
}

function ModelError({ error }: { error: string | null }) {
  return error ? (
    <p role="alert" className="pb-1.5 text-caption leading-snug whitespace-normal text-red-300/85">
      {error}
    </p>
  ) : null;
}

/**
 * The chat-menu model control — a compact settings row (matching Tool cards /
 * Bubbles) whose value chip opens the shared glass picker in endpoint mode.
 */
export function ChatModelSelect({ botSlug, label = "Model", className = "border-t border-white/5", rowClassName = "min-h-9" }: {
  botSlug: string;
  label?: string;
  className?: string;
  /** Sizes the clickable row. Its padding is part of the click target. */
  rowClassName?: string;
}) {
  const choice = useChatModelChoice(botSlug);
  const { bot, saving, error } = choice;
  if (!bot) return null;

  return (
    <div className={className}>
      {choice.addDialog}
      {/* A label with the padding inside, so clicking anywhere in the row opens the picker. */}
      <label className={`flex cursor-pointer items-center gap-2 px-3 py-1 whitespace-nowrap ${rowClassName}`}>
        <Cpu className="h-3.5 w-3.5 flex-shrink-0 text-white/75" />
        <span className="text-caption text-white/80">{label}</span>
        <ModelSelect
          mode="endpoint"
          className="ml-auto min-w-0"
          value={choice.value}
          onChange={(endpoint) => void choice.save(endpoint)}
          endpoints={choice.endpoints}
          loading={choice.endpointQuery.isLoading}
          error={choice.endpointQuery.error ? choice.endpointQuery.error.message : null}
          subtitle={backendLabel(bot.agent_backend)}
          currentLabel={bot.default_model}
          disabled={saving}
          onAddModel={choice.openAdd}
          triggerClassName="min-h-7 max-w-full rounded-md px-2 py-0.5 text-caption hover:bg-white/[0.06]"
          footerNote={choice.footerNote}
          renderTrigger={({ value: name, provider, route }) => (
            <span
              className={`inline-flex max-w-full items-center gap-1.5 text-body ${error ? "text-red-300/80" : "text-white/75"}`}
              title={route ?? undefined}
            >
              {provider && <ProviderIcon provider={provider} size={14} />}
              <span className="min-w-0 max-w-[16rem] truncate">{name || "Select"}</span>
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-white/40" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-white/40" />
              )}
            </span>
          )}
        />
      </label>
      {error && <div className="px-3"><ModelError error={error} /></div>}
    </div>
  );
}

