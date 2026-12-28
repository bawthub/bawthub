import { endpointName, endpointScopeFor, isSelectable, routeDescriptor, runtimeForAgentBackend, runtimeLabel } from "@/app/models/endpointOptions";
import { useFallbackEndpoints, useModelEndpoints } from "@/app/models/useModelEndpoints";
import { Notice, type SelectOption } from "@/lib/ui";
import { supportsQuotaFallback } from "../_lib/modelRule";
import { describeEffectivePromptCacheTtl, resolvePromptCacheTtl, type StoredSettingRow } from "../_lib/promptCacheTtl";
import type { BotEditorForm } from "../_lib/types";
import { useCompactSize } from "../_lib/compactSize";
import { useInheritedTimeout } from "../_lib/useInheritedTimeout";

/** What ConfigurationSection edits, as plain values for someone who isn't an admin. */
export function ConfigurationValues({ form, voiceSelectOptions, globalPromptCacheTtl }: {
  form: BotEditorForm;
  voiceSelectOptions: SelectOption[];
  globalPromptCacheTtl: StoredSettingRow;
}) {
  const inheritedTimeout = useInheritedTimeout();
  const compactSize = useCompactSize(form).shown;
  const withFallback = supportsQuotaFallback(form.harness);
  const endpoints = useModelEndpoints(endpointScopeFor(form.agent_backend)).data;
  const fallbacks = useFallbackEndpoints(withFallback);
  const selected = endpoints?.find((endpoint) => endpoint.id === form.endpoint_id);
  const fallback = fallbacks.data?.find((endpoint) => endpoint.id === form.secondary_endpoint_id);
  const fallbackName = form.secondary_endpoint_id === null ? "None"
    : fallback ? endpointName(fallback)
      : fallbacks.data ? "No longer listed"
        : fallbacks.isError ? "Couldn't be loaded" : "Loading…";
  const refusal = selected && !isSelectable(selected) ? selected.eligibility?.reason : null;
  const claudeCode = form.agent_backend === "claude-code";
  const agent = form.agent_backend !== "default";
  const timeout = form.agent_timeout || inheritedTimeout;

  const rows: Array<[label: string, value: string, note?: string]> = [
    ["Runtime", runtimeLabel(runtimeForAgentBackend(form.agent_backend))],
    ["Model", selected ? endpointName(selected) : form.default_model || "None", selected && routeDescriptor(selected).label],
    ...(withFallback ? [[
      "Fallback model",
      fallbackName,
      "Used for the rest of a turn when the main model hits a limit",
    ] as [string, string, string]] : []),
    ["Default voice", voiceSelectOptions.find((option) => option.value === form.default_voice)?.label || form.default_voice || "None"],
    ...(claudeCode ? [
      ["Effort", form.agent_effort || "SDK default (high)"],
      ["Max turns", form.agent_max_turns || "SDK default"],
      ["Prompt cache", describeEffectivePromptCacheTtl(resolvePromptCacheTtl(form.agent_prompt_cache_ttl, globalPromptCacheTtl))],
      ["Subagent and background model", form.agent_subagent_model || "Same as the main model"],
    ] as Array<[string, string]> : []),
    ...(agent && !claudeCode ? [["Session key", form.agent_session_key || "main"] as [string, string]] : []),
    ...(agent ? [["Compact size", compactSize] as [string, string]] : []),
    ...(agent ? [["Timeout", timeout ? `${timeout} seconds` : "Default"] as [string, string]] : []),
  ];

  return (
    <div className="space-y-2 rounded-lg border border-white/10 bg-black/20 p-2">
      <p className="text-caption uppercase tracking-[0.14em] text-white/35">Configuration</p>
      {refusal && <Notice tone="error" size="sm">This bot&apos;s route can&apos;t be used: {refusal}</Notice>}
      <dl className="grid grid-cols-1 gap-x-6 gap-y-3 @[28rem]:grid-cols-2">
        {rows.map(([label, value, note]) => (
          <div key={label} className="min-w-0">
            <dt className="text-caption text-white/60">{label}</dt>
            <dd className="text-body text-white/85 [overflow-wrap:anywhere]">
              {value}
              {note && <span className="block text-caption text-white/60">{note}</span>}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
