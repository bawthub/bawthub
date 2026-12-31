"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { serverErrorAlreadyShown } from "@/lib/requestError";

import { toolsApi } from "@/app/tools/api";
import type { BotProfileResponse, ModelEndpoint } from "@/lib/api-types";
import { planBotDrop, planRouteDrop } from "@/app/tools/botModelMove";
import {
  type EndpointScope,
  endpointAssignment,
  endpointName,
  endpointScopeFor,
  routeDescriptor,
  runtimeForAgentBackend,
  runtimeLabel,
} from "@/app/models/endpointOptions";
import { ModelPickerModal } from "@/app/models/ModelPickerModal";
import { fetchModelEndpoints, useModelEndpoints } from "@/app/models/useModelEndpoints";

export type MovableBot = BotProfileResponse["profiles"][number];
type MoveNotice = { tone: "success" | "error"; text: string };

interface PickerState {
  bot: MovableBot;
  scope: EndpointScope;
  /** A drop's usable routes for one model; undefined = the runtime's whole list ("Move to…"). */
  endpoints?: ModelEndpoint[];
}

/**
 * Moves a bot to another endpoint from the model library, by drop or by the
 * chip's "Move to…" picker. Both save through the same bot-profile write as
 * the chat and bot-editor pickers; a refused save leaves the bot where it was
 * and reports the server's reason.
 */
export function useBotModelMove(
  onNotice: (notice: MoveNotice) => void,
  /** Something the move leaves behind, added to its success notice. */
  leftBehind?: (bot: MovableBot, to: ModelEndpoint) => string | undefined,
) {
  const qc = useQueryClient();
  const [picker, setPicker] = useState<PickerState | null>(null);
  const [movingSlug, setMovingSlug] = useState<string | null>(null);
  const runtimeList = useModelEndpoints(picker && !picker.endpoints ? picker.scope : null);

  const runtimeName = (bot: MovableBot) => runtimeLabel(runtimeForAgentBackend(bot.agent_backend));

  /** `label` names the destination as the page shows it; defaults to the route's own name. */
  const save = async (bot: MovableBot, scope: EndpointScope, endpoint: ModelEndpoint, label?: string, note?: string) => {
    setMovingSlug(bot.slug);
    const left = leftBehind?.(bot, endpoint);
    try {
      await toolsApi.patchBotProfile(bot.slug, endpointAssignment(endpoint, scope));
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["bot-profiles"] }),
        qc.invalidateQueries({ queryKey: ["bots"] }),
      ]);
      onNotice({ tone: "success", text: `${bot.name} now runs ${label ?? `${endpointName(endpoint)} · ${routeDescriptor(endpoint).label}`}.${note ? ` ${note}` : ""}${left ? ` ${left}` : ""}` });
    } catch (reason) {
      if (!serverErrorAlreadyShown(reason)) onNotice({ tone: "error", text: `${bot.name} wasn't moved. ${reason instanceof Error ? reason.message : "The save was refused."}` });
    } finally {
      setMovingSlug(null);
    }
  };

  /** `endpointIds` are the routes of the row dropped on, none for a bare model. `targetLabel` names it: "Opus", or "Opus · API key" for a route. */
  const dropOnModel = async (bot: MovableBot, modelKey: string, endpointIds: readonly number[], targetLabel: string, note?: string) => {
    const scope = endpointScopeFor(bot.agent_backend);
    let endpoints: ModelEndpoint[];
    try {
      endpoints = await fetchModelEndpoints(qc, scope);
    } catch (reason) {
      if (!serverErrorAlreadyShown(reason)) onNotice({ tone: "error", text: `Couldn't load ${runtimeName(bot)} models. ${reason instanceof Error ? reason.message : ""}`.trim() });
      return;
    }
    const plan = endpointIds.length ? planRouteDrop(bot.endpoint_id, endpointIds, endpoints) : planBotDrop(bot.endpoint_id, modelKey, endpoints);
    if (plan.kind === "save") await save(bot, scope, plan.endpoint, endpointIds.length ? targetLabel : undefined, note);
    else if (plan.kind === "choose") setPicker({ bot, scope, endpoints: plan.endpoints });
    else if (plan.kind === "refused") onNotice({ tone: "error", text: `${bot.name} can't move to ${targetLabel}. ${plan.reason ?? "Its provider isn't usable yet."}` });
    else if (plan.kind === "unavailable") onNotice({ tone: "error", text: `${runtimeName(bot)} can't run ${targetLabel}, so ${bot.name} stays put.` });
  };

  const openMoveMenu = (bot: MovableBot) => {
    setPicker({ bot, scope: endpointScopeFor(bot.agent_backend) });
  };

  const pickerElement = picker ? (
    <ModelPickerModal
      open
      mode="endpoint"
      onClose={() => setPicker(null)}
      value={picker.bot.endpoint_id ?? null}
      onChange={(endpoint) => {
        const { bot, scope } = picker;
        setPicker(null);
        if (endpoint && endpoint.id !== bot.endpoint_id) void save(bot, scope, endpoint);
      }}
      endpoints={picker.endpoints ?? runtimeList.data}
      loading={!picker.endpoints && runtimeList.isLoading}
      error={!picker.endpoints && runtimeList.error ? runtimeList.error.message : null}
      subtitle={`Move ${picker.bot.name} · ${runtimeName(picker.bot)}`}
      currentLabel={picker.bot.default_model}
    />
  ) : null;

  return { dropOnModel, openMoveMenu, movingSlug, pickerElement };
}
