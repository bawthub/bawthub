import { useQueries, useQueryClient } from "@tanstack/react-query";
import { type Dispatch, type SetStateAction, useEffect, useMemo, useRef, useState } from "react";
import { agentBackendForRuntime, endpointScopeFor } from "@/app/models/endpointOptions";
import { modelEndpointsQuery, useModelEndpoints } from "@/app/models/useModelEndpoints";
import { modelFields, soleModel, usableModels } from "./runtimeSwitch";
import type { BotEditorForm } from "./types";
import { useRuntimeKeys } from "./useRuntimeKeys";

type StartFields = Pick<BotEditorForm, "agent_backend" | "endpoint_id" | "default_model" | "harness">;

/**
 * What a new bot runs on before anyone chooses: a chat bot, or the first agent
 * type with a usable model when Chat has none, on the only model if there is
 * just one. Moves an untouched draft there once.
 */
export function useNewBotStart(form: BotEditorForm, setForm: Dispatch<SetStateAction<BotEditorForm | null>>) {
  const queryClient = useQueryClient();
  // The user may be back from connecting a model, so the lists are read again before they decide anything.
  const [refreshed, setRefreshed] = useState(false);
  useEffect(() => {
    let current = true;
    void queryClient.invalidateQueries({ queryKey: ["model-catalog", "endpoints"] }).then(() => { if (current) setRefreshed(true); });
    return () => { current = false; };
  }, [queryClient]);

  const chat = useModelEndpoints({ kind: "chat" }).data;
  const noChatModel = refreshed && chat !== undefined && usableModels(chat).length === 0;
  const { keys, loaded } = useRuntimeKeys();
  const agentKeys = noChatModel ? keys.filter((key) => key !== "chat") : [];
  const agents = useQueries({
    queries: agentKeys.map((key) => modelEndpointsQuery(endpointScopeFor(agentBackendForRuntime(key)))),
  });
  const agentAt = agents.findIndex((query) => query.data && usableModels(query.data).length > 0);
  // An earlier type still loading may yet be the first with a model.
  const agentSettled = agentAt >= 0 && agents.slice(0, agentAt).every((query) => !query.isPending);
  const backend = !noChatModel ? "default" : agentSettled ? agentBackendForRuntime(agentKeys[agentAt]) : null;
  const choices = !noChatModel ? chat : agentSettled ? agents[agentAt].data : undefined;

  const start = useMemo<StartFields | null>(
    () => refreshed && backend && choices ? { agent_backend: backend, ...modelFields(soleModel(choices), backend) } : null,
    [refreshed, backend, choices],
  );
  const applied = useRef(false);
  const untouched = form.agent_backend === "default" && form.endpoint_id === null;
  useEffect(() => {
    if (!start || applied.current) return;
    applied.current = true;
    if (untouched) setForm((prev) => prev && { ...prev, ...start });
  }, [start, untouched, setForm]);

  return {
    start,
    /** Nothing this server can reach has a usable model. */
    noModels: noChatModel && loaded && agents.every((query) => query.isSuccess) && agentAt < 0,
  };
}
