import { useModelEndpoints } from "@/app/models/useModelEndpoints";
import { endpointScopeFor } from "@/app/models/endpointOptions";
import { COMPACT_THRESHOLD_MIN } from "@/app/tools/modelCatalogValidation";
import { GLOBAL_SETTINGS, runtimeSetting, useConfigSchema, useRuntimeSettings } from "@/app/tools/runtimeSettings";
import type { ModelEndpoint } from "@/lib/api-types";
import type { BotEditorForm } from "./types";

/** An agent bot's own compact size. A bot setting like the timeout, so it survives a runtime switch. */
export const COMPACT_SIZE_KEY = "agent_compact_size";
const GLOBAL_KEY = "agent_compact_threshold";

const tokens = (count: number) => count.toLocaleString("en-US");
const windowOf = (endpoint: ModelEndpoint | undefined) => endpoint?.context_window_override ?? endpoint?.default_context_window ?? null;

/** The bot's stored size as the field shows it; empty = no row, so it follows its model. */
export function compactSizeField(settings: Array<{ key: string; value: unknown }> | undefined): string {
  const value = settings?.find((row) => row.key === COMPACT_SIZE_KEY)?.value;
  return typeof value === "number" || typeof value === "string" ? String(value) : "";
}

/** The size was saved elsewhere (the chat menu): an open editor follows, but keeps a size being typed in it. */
export function withSavedCompactSize(form: BotEditorForm, baseline: BotEditorForm, saved: string) {
  const editing = form.agent_compact_size !== baseline.agent_compact_size;
  return {
    form: editing ? form : { ...form, agent_compact_size: saved },
    baseline: { ...baseline, agent_compact_size: saved },
  };
}

/** The Compact size field as the setting to store; null = no row, so the bot follows its model. Throws on a size that can't work. */
export function compactSizeSetting(field: string, endpoint: ModelEndpoint | undefined): number | null {
  const typed = field.trim();
  if (!typed) return null;
  // Never guess: dropping the odd characters from "25,000.0" would store 250000.
  if (!/^(\d+|\d{1,3}(,\d{3})+)$/.test(typed)) throw new Error("Enter a whole number of tokens, such as 250,000.");
  const size = Number(typed.replaceAll(",", ""));
  if (size === 0) return 0; // As in the shared setting. The model's own window still applies.
  if (!Number.isSafeInteger(size) || size < COMPACT_THRESHOLD_MIN) {
    throw new Error(`Enter at least ${tokens(COMPACT_THRESHOLD_MIN)} tokens, or 0 for no BawtHub limit.`);
  }
  const most = windowOf(endpoint);
  if (most !== null && size > most) throw new Error(`This model holds up to ${tokens(most)} tokens.`);
  return size;
}

/** What the form's Compact size means on its model: the size an empty field follows, and what's wrong with a typed one. */
export function useCompactSize(form: Pick<BotEditorForm, "agent_backend" | "endpoint_id" | "agent_compact_size">) {
  const agent = form.agent_backend !== "default";
  const endpoint = useModelEndpoints(agent ? endpointScopeFor(form.agent_backend) : null).data
    ?.find((item) => item.id === form.endpoint_id);
  const globals = useRuntimeSettings(GLOBAL_SETTINGS).data;
  const defaults = useConfigSchema().data?.settings;
  const shared = Number(runtimeSetting(globals, GLOBAL_KEY) ?? defaults?.[GLOBAL_KEY]?.default ?? NaN);
  const size = endpoint ? endpoint.compact_threshold ?? shared : NaN;
  const say = (count: number) => count > 0 ? `${tokens(count)} tokens` : "No BawtHub limit";
  const followed = Number.isNaN(size) ? null : say(size);
  let issue: string | null = null;
  try { compactSizeSetting(form.agent_compact_size, endpoint); } catch (error) { issue = (error as Error).message; }
  return {
    endpoint, issue,
    placeholder: size > 0 ? tokens(size) : followed ?? "",
    note: `Leave blank to use the model’s setting${followed === null ? "" : ` (${followed})`}.`,
    /** The size in use, for someone who can't edit it. */
    shown: form.agent_compact_size ? say(Number(form.agent_compact_size)) : followed ?? "Same as its model",
  };
}
