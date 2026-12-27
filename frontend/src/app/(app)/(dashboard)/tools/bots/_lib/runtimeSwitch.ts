import type { ModelEndpoint, RuntimeChoice } from "@/lib/api-types";
import { endpointForRuntime, endpointScopeFor, harnessForPick, isSelectable, visiblePickerEndpoints } from "@/app/models/endpointOptions";
import { agentConfigFields } from "./botForm";
import type { BotEditorForm } from "./types";

/** The form fields that belong to one runtime and change together when a bot switches (TASK-4152). */
const RUNTIME_FIELDS = [
  "agent_backend", "harness", "endpoint_id", "default_model", "secondary_endpoint_id", "uses_tools",
  "agent_session_key","agent_effort", "agent_max_turns", "agent_subagent_model",
] as const;

export type RuntimeFields = Pick<BotEditorForm, (typeof RUNTIME_FIELDS)[number]>;

export function runtimeFields(form: BotEditorForm): RuntimeFields {
  return Object.fromEntries(RUNTIME_FIELDS.map((key) => [key, form[key]])) as RuntimeFields;
}

/**
 * The form right after a switch to a runtime with no pick from this visit: no
 * model until the runtime's routes are known, so Save can't race the lookup.
 */
export function clearedForRuntime(
  form: BotEditorForm,
  agentBackend: string,
  last: RuntimeChoice | undefined,
): BotEditorForm {
  const toChat = endpointScopeFor(agentBackend).kind === "chat";
  const fromChat = endpointScopeFor(form.agent_backend).kind === "chat";
  return {
    ...form,
    ...agentConfigFields(null),
    // An agent brings its own tools, so its value says nothing about Chat: use
    // the bot's own Chat choice, or on for a former agent, which would
    // otherwise write tool calls as text (TASK-3471).
    uses_tools: toChat && !fromChat ? last?.uses_tools ?? true : form.uses_tools,
    agent_backend: agentBackend,
    ...modelFields(null, agentBackend),
    secondary_endpoint_id: null,
  };
}

/** The fields one model pick sets together; no model leaves the runtime idle on its own harness. */
export function modelFields(
  endpoint: ModelEndpoint | null,
  agentBackend: string,
): Pick<RuntimeFields, "endpoint_id" | "default_model" | "harness"> {
  const scope = endpointScopeFor(agentBackend);
  return {
    endpoint_id: endpoint?.id ?? null,
    default_model: endpoint?.model_key ?? "",
    harness: endpoint ? harnessForPick(endpoint, scope) : scope.kind === "chat" ? "chat" : scope.backend,
  };
}

/** The models someone can pick right now. */
export function usableModels(choices: ModelEndpoint[]): ModelEndpoint[] {
  return visiblePickerEndpoints(choices, null).filter(isSelectable);
}

/** The one usable model, when there is nothing to choose between. */
export function soleModel(choices: ModelEndpoint[]): ModelEndpoint | null {
  const usable = usableModels(choices);
  return usable.length === 1 ? usable[0] : null;
}

/**
 * What a bot starts with on a runtime: what it last ran there, else its
 * current model where that carries over. Null = the user has to pick.
 */
export function runtimePick(
  from: Pick<BotEditorForm, "endpoint_id" | "default_model">,
  fromAuth: string | null,
  last: RuntimeChoice | undefined,
  agentBackend: string,
  choices: ModelEndpoint[],
): Partial<RuntimeFields> | null {
  const previous = last && choices.find((endpoint) => endpoint.id === last.endpoint_id && isSelectable(endpoint));
  const endpoint = previous ?? endpointForRuntime(from, choices, fromAuth);
  if (!endpoint) return null;
  return {
    ...modelFields(endpoint, agentBackend),
    ...(previous ? {
      ...agentConfigFields(last.agent_backend_config),
      secondary_endpoint_id: last.secondary_endpoint_id,
    } : {}),
  };
}

/**
 * Another window or a chat menu changed how the bot runs: move the baseline to
 * it, and the form too unless the user is editing those same fields here.
 */
export function withRemoteRuntime(
  form: BotEditorForm,
  baseline: BotEditorForm,
  remote: RuntimeFields,
): { form: BotEditorForm; baseline: BotEditorForm } {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const nextBaseline = { ...baseline, ...remote };
  if (same(form, baseline)) return { form: nextBaseline, baseline: nextBaseline };
  const editing = !same(runtimeFields(form), runtimeFields(baseline));
  return { form: editing ? form : { ...form, ...remote }, baseline: nextBaseline };
}
