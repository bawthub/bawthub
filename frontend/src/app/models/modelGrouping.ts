// Filter + group the model catalog for the picker. SSOT for "which models can
// this backend run" (isModelCompatibleWithBackend) and "what provider bucket
// each falls in" (providerForModel) — both the trigger and the picker overlay
// consume this so they can never disagree.

import {
  type ModelProvider,
  backendGatesOnModelType,
  isModelCompatibleWithBackend,
  providerForModel,
} from "@/lib/agentHarness";
import type { ModelRecord } from "@/lib/useModels";

import { displayVendor, providerOrder } from "./modelProviders";

/** The provider bucket a catalog model is shown under. */
export function shownProvider(model: ModelRecord): ModelProvider {
  const provider = providerForModel(model);
  return displayVendor({ key: model.access_path, vendor: provider }, model.model_id || model.id) as ModelProvider;
}

export interface ModelGroup {
  provider: ModelProvider;
  /** In the claude-code backend every non-Anthropic bucket is proxied. */
  viaProxy: boolean;
  models: ModelRecord[];
}

/** Models an agent bot's backend can actually run (chat bots → any non-bridge). */
export function compatibleModels(
  models: ModelRecord[] | undefined,
  agentBackend: string | null | undefined,
  allBackends = false,
): ModelRecord[] {
  if (allBackends) return [...(models ?? [])];
  const gates = backendGatesOnModelType(agentBackend);
  return (models ?? []).filter(
    (m) =>
      isModelCompatibleWithBackend(m.type, agentBackend, m.harnesses) &&
      (!gates || !!m.model_id),
  );
}

/** Group compatible models by display provider, ordered, sorted within group. */
export function groupModels(
  models: ModelRecord[],
  agentBackend: string | null | undefined,
): ModelGroup[] {
  const isClaudeCode = (agentBackend ?? "").toLowerCase() === "claude-code";
  const byProvider = new Map<ModelProvider, ModelRecord[]>();
  for (const m of models) {
    const p = shownProvider(m);
    const bucket = byProvider.get(p);
    if (bucket) bucket.push(m);
    else byProvider.set(p, [m]);
  }
  return Array.from(byProvider.entries())
    .map(([provider, list]) => ({
      provider,
      viaProxy: isClaudeCode && provider !== "anthropic",
      models: list.sort((a, b) => a.id.localeCompare(b.id)),
    }))
    .sort((a, b) => providerOrder(a.provider) - providerOrder(b.provider));
}

/** Short label for the picker header describing the runtime the list is for. */
export function backendLabel(agentBackend: string | null | undefined): string {
  switch ((agentBackend ?? "").toLowerCase()) {
    case "claude-code":
      return "Claude Code bridge";
    case "codex":
      return "Codex bridge";
    default:
      return "Chat model";
  }
}
