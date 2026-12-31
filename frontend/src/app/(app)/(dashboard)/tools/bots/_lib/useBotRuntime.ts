import { useQueryClient } from "@tanstack/react-query";
import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from "react";
import type { SelectOption } from "@/lib/ui";
import { agentBackendForRuntime, endpointScopeFor, isSelectable, runtimeForAgentBackend, runtimeLabel } from "@/app/models/endpointOptions";
import { fetchModelEndpoints, useFallbackEndpoints, useModelEndpoints } from "@/app/models/useModelEndpoints";
import type { ModelEndpoint, RuntimeChoice } from "@/lib/api-types";
import { fallbackRow } from "./modelRule";
import { clearedForRuntime, modelFields, runtimeFields, runtimePick, soleModel, type RuntimeFields } from "./runtimeSwitch";
import type { BotEditorForm } from "./types";
import { useRuntimeKeys } from "./useRuntimeKeys";

/** What the model field has to say: a lookup under way, a pick the user still owes, or something that failed. */
export interface RuntimeNotice { kind: "finding" | "choose" | "problem"; text: string }

/**
 * What a bot runs on: its type, model and fallback, and moving between types
 * without losing the picks. Shared by the bot's page and the New Bot form.
 */
export function useBotRuntime({ form, setForm, onVisibleEndpointsChange, saved = null, lastUsed, pickSoleModel = false }: {
  form: BotEditorForm;
  setForm: Dispatch<SetStateAction<BotEditorForm | null>>;
  /** Endpoints on the selected endpoint's route (subagent model choices). */
  onVisibleEndpointsChange: (endpoints: ModelEndpoint[]) => void;
  /** The form as last loaded or saved; null for a new-bot draft. */
  saved?: BotEditorForm | null;
  /** What the bot last ran with on each runtime, from the server. */
  lastUsed?: Record<string, RuntimeChoice> | null;
  /** After a switch, take the only usable model rather than ask for it. */
  pickSoleModel?: boolean;
}) {
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState<RuntimeNotice | null>(null);
  const runtimeRequest = useRef(0);
  useEffect(() => () => { runtimeRequest.current += 1; }, []);
  const runtime = runtimeForAgentBackend(form.agent_backend);
  const scope = endpointScopeFor(form.agent_backend);
  const endpointQuery = useModelEndpoints(scope);
  const endpoints = endpointQuery.data;
  const keys = useRuntimeKeys().keys;
  const runtimeOptions: SelectOption[] = (keys.includes(runtime) ? keys : [...keys, runtime])
    .map((key) => ({ value: key, label: runtimeLabel(key) }));
  const selected = endpoints?.find((endpoint) => endpoint.id === form.endpoint_id) ?? null;
  const refusal = selected && !isSelectable(selected) ? selected.eligibility?.reason ?? null : null;

  // TASK-2836: quota fallback runs on a Claude Code endpoint other than the primary.
  const { shown: fallbackShown, problem: fallbackProblem } = fallbackRow(form);
  const secondaryQuery = useFallbackEndpoints(fallbackShown);
  // As the save requires, only an eligible credential, or the one already
  // picked; that one alone when none can take over.
  const secondaryEndpoints = secondaryQuery.data?.filter(
    (endpoint) => endpoint.id !== form.endpoint_id && ((!fallbackProblem && isSelectable(endpoint)) || endpoint.id === form.secondary_endpoint_id),
  );

  const selectedPath = selected?.access_path_key ?? null;
  useEffect(() => {
    if (!endpoints) return;
    onVisibleEndpointsChange(
      selectedPath ? endpoints.filter((endpoint) => endpoint.access_path_key === selectedPath) : [],
    );
  }, [endpoints, onVisibleEndpointsChange, selectedPath]);

  const pickEndpoint = (endpoint: ModelEndpoint | null) => {
    runtimeRequest.current += 1;
    setNotice(null);
    const routeChanged = (endpoint?.access_path_key ?? null) !== selectedPath;
    setForm((prev) => prev && {
      ...prev,
      ...modelFields(endpoint, form.agent_backend),
      ...(routeChanged ? { agent_subagent_model: "" } : {}),
    });
  };

  // Picks made on each runtime since the form last matched the saved bot, so
  // going back and forth returns to them. A save, discard or other bot starts over.
  const picks = useRef<Record<string, RuntimeFields>>({});
  // The last form that had a model, so passing through a runtime without one
  // still carries it over.
  const carried = useRef<{ from: BotEditorForm; auth: string | null } | null>(null);
  const cleanForm = form === saved ? saved : null;
  const [lastClean, setLastClean] = useState(cleanForm);
  if (cleanForm !== lastClean) {
    setLastClean(cleanForm);
    if (cleanForm) setNotice(null);
  }
  useEffect(() => {
    if (!cleanForm) return;
    picks.current = {};
    carried.current = null;
    runtimeRequest.current += 1;
  }, [cleanForm]);

  const changeRuntime = async (nextRuntime: string) => {
    if (nextRuntime === runtime) return;
    const request = ++runtimeRequest.current;
    if (form.endpoint_id !== null) {
      picks.current[runtime] = runtimeFields(form);
      carried.current = { from: form, auth: selected?.auth_mechanism ?? null };
    }
    const { from, auth } = carried.current ?? { from: form, auth: null };
    const pick = picks.current[nextRuntime];
    if (pick) {
      setNotice(null);
      setForm({ ...form, ...pick });
      return;
    }
    const agentBackend = agentBackendForRuntime(nextRuntime);
    const last = lastUsed?.[nextRuntime];
    setForm(clearedForRuntime(form, agentBackend, last));
    setNotice({ kind: "finding", text: "Finding a model…" });
    try {
      const choices = await fetchModelEndpoints(queryClient, endpointScopeFor(agentBackend));
      // Any newer model pick, switch, discard or bot owns the form now.
      if (request !== runtimeRequest.current) return;
      const sole = pickSoleModel ? soleModel(choices) : null;
      const found = runtimePick(from, auth, last, agentBackend, choices) ?? (sole && modelFields(sole, agentBackend));
      if (found) setForm((prev) => prev && { ...prev, ...found });
      setNotice(found ? null : { kind: "choose", text: `Choose a model for ${runtimeLabel(nextRuntime)} before saving.` });
    } catch {
      if (request === runtimeRequest.current) {
        setNotice({ kind: "problem", text: "Couldn't load the models. Choose one before saving." });
      }
    }
  };

  const onModelAdded = async (_alias: string, row: { id: number }) => {
    let added: ModelEndpoint | undefined;
    try {
      await queryClient.invalidateQueries({ queryKey: ["model-catalog", "endpoints"] });
      added = (await fetchModelEndpoints(queryClient, scope)).find((endpoint) => endpoint.id === row.id);
    } catch (err) {
      setNotice({ kind: "problem", text: `Model added, but the model list didn't reload: ${err instanceof Error ? err.message : "request failed"}. Pick it after a refresh.` });
      return;
    }
    if (!added) setNotice({ kind: "problem", text: `Model added, but the ${runtimeLabel(runtime)} runtime can't run it.` });
    else if (!isSelectable(added)) setNotice({ kind: "problem", text: `Model added. ${added.eligibility?.reason ?? "Its provider isn't usable yet."}` });
    else pickEndpoint(added);
  };

  return {
    runtime, runtimeOptions, scope, endpoints, selected, refusal, notice, pickEndpoint, changeRuntime, onModelAdded,
    endpointsLoading: endpointQuery.isLoading,
    endpointsError: endpointQuery.error?.message ?? null,
    fallback: {
      shown: fallbackShown, problem: fallbackProblem, endpoints: secondaryEndpoints,
      loading: secondaryQuery.isLoading, error: secondaryQuery.error?.message ?? null,
    },
  };
}
