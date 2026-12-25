import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from "react";
import {
  AddModelDialog,
  ModelSelect,
  Select,
  agentBackendForRuntime,
  endpointScopeFor,
  fetchModelEndpoints,
  harnessForPick,
  runtimeForAgentBackend,
  runtimeHarnesses,
  runtimeLabel,
  useModelEndpoints,
} from "@/lib/ui";
import type { EndpointScope, SelectOption } from "@/lib/ui";
import { endpointForRuntime, isSelectable } from "@/lib/ui/endpointOptions";
import { backendLabel } from "@/lib/ui/modelGrouping";
import type { ModelRecord } from "@/lib/useModels";
import { useRouter } from "@/lib/routing";
import { toolsApi, type ModelEndpoint } from "@/app/tools/api";
import { missingModel, supportsQuotaFallback } from "../_lib/modelRule";
import { useBackendServerUrl } from "@/app/useBackendServerUrl";
import { useVoiceCapability, VoiceOffNote } from "@/app/VoiceCapability";
import { useVoicePreview, VoicePreviewButton } from "@/lib/voiceCatalog/VoicePreviewButton";
import type { BotEditorForm } from "../_lib/types";
import {
  PROMPT_CACHE_TTLS,
  TTL_INHERIT,
  TTL_STORED,
  describeEffectivePromptCacheTtl,
  resolvePromptCacheTtl,
  ttlFromSelect,
  ttlSelectValue,
  type StoredSettingRow,
} from "../_lib/promptCacheTtl";

/** Fields that only mean something to one agent backend. */
const AGENT_CONFIG_RESET = {
  agent_session_key: "",
  agent_timeout: "",
  agent_effort: "",
  agent_max_turns: "",
  agent_subagent_model: "",
} as const;

function idleHarness(scope: EndpointScope): string {
  return scope.kind === "chat" ? "chat" : scope.backend;
}

export function ConfigurationSection({
  form,
  setForm,
  onVisibleEndpointsChange,
  subagentModels,
  routeEndpoints,
  voiceSelectOptions,
  globalPromptCacheTtl,
  allowCatalogMutation = true,
  modelRequired = false,
  modelIssue,
}: {
  form: BotEditorForm;
  setForm: Dispatch<SetStateAction<BotEditorForm | null>>;
  /** Endpoints on the selected endpoint's route (subagent model choices). */
  onVisibleEndpointsChange: (endpoints: ModelEndpoint[]) => void;
  subagentModels: ModelRecord[];
  routeEndpoints: ModelEndpoint[];
  voiceSelectOptions: SelectOption[];
  /** Global prompt_cache_ttl, shown as what Inherit resolves to. */
  globalPromptCacheTtl: StoredSettingRow;
  /** A new-bot draft must not mutate the model catalog outside its eventual create. */
  allowCatalogMutation?: boolean;
  /** Mark Model as required, for a new-bot draft. */
  modelRequired?: boolean;
  /** Why the draft's model can't be used, when nothing more specific is shown. */
  modelIssue?: string;
}) {
  const queryClient = useQueryClient();
  const router = useRouter();
  // TASK-2616: hear a voice before picking it, in the list and for the pick.
  const voicePreview = useVoicePreview(useBackendServerUrl());
  const voiceOff = useVoiceCapability() === "off";
  const voiceName = (value: string) => voiceSelectOptions.find((o) => o.value === value)?.label ?? value;
  const [addOpen, setAddOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const runtimeRequest = useRef(0);
  useEffect(() => () => { runtimeRequest.current += 1; }, []);
  const runtime = runtimeForAgentBackend(form.agent_backend);
  const scope = endpointScopeFor(form.agent_backend);
  const endpointQuery = useModelEndpoints(scope);
  const endpoints = endpointQuery.data;
  const harnesses = useQuery({
    queryKey: ["model-catalog", "harnesses"],
    queryFn: () => toolsApi.getModelHarnesses(),
  });
  const runtimeOptions: SelectOption[] = (() => {
    const keys = runtimeHarnesses(harnesses.data?.harnesses ?? []).map((harness) => harness.key as string);
    if (!keys.includes(runtime)) keys.push(runtime);
    return keys.map((key) => ({ value: key, label: runtimeLabel(key) }));
  })();
  const selected = endpoints?.find((endpoint) => endpoint.id === form.endpoint_id) ?? null;
  const refusal = selected && !isSelectable(selected) ? selected.eligibility?.reason ?? null : null;
  const needsModel = missingModel(form) !== null;

  // TASK-2836: quota fallback runs on a Claude Code endpoint other than the primary.
  const fallbackCapable = supportsQuotaFallback(form.harness);
  // Same contract as the save: native Claude Code harness compatibility (not the
  // wider claude-code backend scope, which includes proxy routes) and an
  // eligible credential.
  const secondaryQuery = useQuery({
    queryKey: ["model-catalog", "endpoints", "harness", "claude-code"],
    queryFn: () => toolsApi.getModelEndpoints({ harness: "claude-code" }).then((data) => data.endpoints ?? []),
    enabled: fallbackCapable,
    staleTime: 30_000,
  });
  const secondaryEndpoints = secondaryQuery.data?.filter(
    (endpoint) => endpoint.id !== form.endpoint_id && (isSelectable(endpoint) || endpoint.id === form.secondary_endpoint_id),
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
    setForm((prev) => {
      if (!prev) return prev;
      const routeChanged = (endpoint?.access_path_key ?? null) !== selectedPath;
      return {
        ...prev,
        endpoint_id: endpoint?.id ?? null,
        default_model: endpoint?.model_key ?? "",
        harness: endpoint ? harnessForPick(endpoint, scope) : idleHarness(scope),
        ...(routeChanged ? { agent_subagent_model: "" } : {}),
      };
    });
  };

  // Clear the old route immediately so Save cannot race a compatibility lookup.
  // Keep the exact usable endpoint, otherwise remap only a unique same-model route.
  const changeRuntime = async (nextRuntime: string) => {
    if (nextRuntime === runtime) return;
    const request = ++runtimeRequest.current;
    const agentBackend = agentBackendForRuntime(nextRuntime);
    const nextScope = endpointScopeFor(agentBackend);
    const pendingForm = {
      ...form,
      ...AGENT_CONFIG_RESET,
      // An agent brings its own tools; the same bot on Chat needs llm-bawt's,
      // or it writes tool calls as text (TASK-3471).
      ...(nextScope.kind === "chat" && scope.kind === "agent" ? { uses_tools: true } : {}),
      agent_backend: agentBackend,
      harness: idleHarness(nextScope),
      endpoint_id: null,
      default_model: "",
    };
    setForm(pendingForm);
    setNotice("Checking compatible model routes…");
    try {
      const choices = await fetchModelEndpoints(queryClient, nextScope);
      if (request !== runtimeRequest.current) return;
      const kept = endpointForRuntime(form, choices);
      // Any newer edit (or a different bot) owns the form now: never overwrite it.
      setForm((prev) => prev !== pendingForm ? prev : {
        ...prev,
        harness: kept ? harnessForPick(kept, nextScope) : idleHarness(nextScope),
        endpoint_id: kept?.id ?? null,
        default_model: kept?.model_key ?? "",
      });
      setNotice(kept
        ? "Choose a compatible model route before saving."
        : `Choose a compatible model for ${runtimeLabel(nextRuntime)} before saving.`);
    } catch {
      if (request === runtimeRequest.current) {
        setNotice("Couldn't check compatible routes. Choose a model before saving.");
      }
    }
  };

  const onModelAdded = async (_alias: string, row: { id: number }) => {
    let added: ModelEndpoint | undefined;
    try {
      await queryClient.invalidateQueries({ queryKey: ["model-catalog", "endpoints"] });
      added = (await fetchModelEndpoints(queryClient, scope)).find((endpoint) => endpoint.id === row.id);
    } catch (err) {
      setNotice(`Model added, but the model list didn't reload: ${err instanceof Error ? err.message : "request failed"}. Pick it after a refresh.`);
      return;
    }
    if (!added) setNotice(`Model added, but the ${runtimeLabel(runtime)} runtime can't run it.`);
    else if (!isSelectable(added)) setNotice(`Model added. ${added.eligibility?.reason ?? "Its provider isn't usable yet."}`);
    else pickEndpoint(added);
  };

  return (
    <div className="rounded-lg border border-white/10 bg-black/20 p-2 space-y-1.5">
      <p className="text-caption uppercase tracking-[0.14em] text-white/35">Configuration</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <label className="block">
          <span className="text-caption text-white/50">Runtime</span>
          <Select
            value={runtime}
            onChange={(value) => void changeRuntime(value)}
            options={runtimeOptions}
            size="sm"
            className="mt-0.5"
          />
        </label>
        <div className="block">
          <div className="flex items-center justify-between gap-2">
            <span className="text-caption text-white/50">Model{modelRequired && <span aria-hidden="true"> *</span>}</span>
            <button
              type="button"
              onClick={() => router.push("/settings/models")}
              className="text-caption uppercase tracking-[0.12em] text-white/35 hover:text-white/60"
            >
              Manage
            </button>
          </div>
          <ModelSelect
            mode="endpoint"
            value={form.endpoint_id}
            onChange={pickEndpoint}
            endpoints={endpoints}
            loading={endpointQuery.isLoading}
            error={endpointQuery.error ? endpointQuery.error.message : null}
            subtitle={backendLabel(form.agent_backend)}
            currentLabel={form.default_model || null}
            includeNone
            onAddModel={allowCatalogMutation ? () => setAddOpen(true) : undefined}
            size="sm"
            className="mt-0.5"
          />
          {allowCatalogMutation && <AddModelDialog
            open={addOpen}
            onClose={() => setAddOpen(false)}
            suggestedAgentBackend={scope.kind === "agent" ? scope.backend : undefined}
            suggestedHarness={scope.kind === "chat" ? "chat" : undefined}
            suggestedProvider={selected?.access_vendor}
            targetLabel="this bot"
            onAdded={onModelAdded}
          />}
          {refusal || needsModel || notice || modelIssue ? (
            <p
              role={refusal ? "alert" : "status"}
              className={clsx(
                "mt-1 rounded-md border px-2 py-1 text-caption",
                refusal
                  ? "border-red-500/30 bg-red-500/10 text-red-200"
                  : "border-amber-400/30 bg-amber-400/10 text-amber-100",
              )}
            >
              {refusal
                ? `This bot's route can't be used: ${refusal}`
                : notice ?? (needsModel ? `${runtimeLabel(runtime)} bots need a model.` : modelIssue)}
            </p>
          ) : null}
        </div>
        {fallbackCapable && (
          <div className="block">
            <span className="text-caption text-white/50">Fallback Model</span>
            <ModelSelect
              mode="endpoint"
              value={form.secondary_endpoint_id}
              onChange={(endpoint) => setForm((prev) => prev && { ...prev, secondary_endpoint_id: endpoint?.id ?? null })}
              endpoints={secondaryEndpoints}
              loading={secondaryQuery.isLoading}
              error={secondaryQuery.error ? secondaryQuery.error.message : null}
              subtitle={backendLabel("claude-code")}
              includeNone
              size="sm"
              className="mt-0.5"
            />
            <p className="mt-1 text-caption text-white/35">
              Claude Code model used for the rest of a turn when the main model hits a usage or quota limit. None = no fallback.
            </p>
          </div>
        )}
        {/* TASK-3770: without voice there is nothing to pick; a saved voice stays in the form. */}
        {voiceOff ? <div>
          <span className="text-caption text-white/50">Default Voice</span>
          <VoiceOffNote className="mt-0.5" />
        </div> : <div>
          <label className="block">
            <span className="text-caption text-white/50">Default Voice</span>
            <div className="mt-0.5 flex items-center gap-1">
              <Select
                value={form.default_voice}
                onChange={(v) => setForm({ ...form, default_voice: v })}
                options={voiceSelectOptions}
                size="sm"
                className="min-w-0 flex-1"
                optionAction={{
                  label: "Preview this voice",
                  render: (opt) => opt.value
                    ? <VoicePreviewButton preview={voicePreview} voiceId={opt.value} label={opt.label} tabIndex={-1} className="min-h-9 min-w-9" />
                    : null,
                  run: (opt) => { if (opt.value) voicePreview.toggle(opt.value); },
                }}
              />
              {form.default_voice && (
                <VoicePreviewButton preview={voicePreview} voiceId={form.default_voice} label={voiceName(form.default_voice)} />
              )}
            </div>
          </label>
          {form.default_voice && voicePreview.errorOf(form.default_voice) && (
            <p role="alert" className="mt-1 text-caption text-rose-200">{voicePreview.errorOf(form.default_voice)}</p>
          )}
        </div>}
        {form.agent_backend !== "default" && (
          <>
            {form.agent_backend === "claude-code" && (
              <>
                <div className="grid grid-cols-2 gap-2">
                  <label className="block">
                    <span className="text-caption text-white/50">Effort</span>
                    <Select
                      value={form.agent_effort || ""}
                      onChange={(v) => setForm({ ...form, agent_effort: v })}
                      options={[
                        { value: "", label: "SDK default (high)" },
                        { value: "low", label: "low" },
                        { value: "medium", label: "medium" },
                        { value: "high", label: "high" },
                        { value: "xhigh", label: "xhigh (Opus 4.7)" },
                        { value: "max", label: "max" },
                      ]}
                      size="sm"
                      className="mt-0.5"
                    />
                    <p className="mt-1 text-caption text-white/35">
                      Caps thinking depth per turn.
                    </p>
                  </label>
                  <label className="block">
                    <span className="text-caption text-white/50">Max Turns</span>
                    <input
                      type="number"
                      min={1}
                      value={form.agent_max_turns}
                      onChange={(e) => setForm({ ...form, agent_max_turns: e.target.value })}
                      placeholder="SDK default"
                      className="mt-0.5 w-full rounded-md border border-white/10 bg-white/[0.04] px-2 py-1 text-caption text-white/80 font-mono placeholder:text-white/20 focus:border-cyan-500/40 focus:outline-none"
                    />
                    <p className="mt-1 text-caption text-white/35">
                      Caps autonomous tool-loop length.
                    </p>
                  </label>
                </div>
                <label className="block">
                  <span className="text-caption text-white/50">Prompt Cache TTL</span>
                  <Select
                    value={ttlSelectValue(form.agent_prompt_cache_ttl)}
                    onChange={(v) =>
                      setForm({ ...form, agent_prompt_cache_ttl: ttlFromSelect(v, form.agent_prompt_cache_ttl) })
                    }
                    options={[
                      {
                        value: TTL_INHERIT,
                        label: `Inherit (global: ${resolvePromptCacheTtl(null, globalPromptCacheTtl).value ?? "Claude Code default"})`,
                      },
                      ...PROMPT_CACHE_TTLS.map((t) => ({ value: t, label: t })),
                      // A stored value outside 5m|1h (even null or "") stays selectable so Save keeps it.
                      ...(ttlSelectValue(form.agent_prompt_cache_ttl) === TTL_STORED
                        ? [{ value: TTL_STORED, label: `${JSON.stringify(form.agent_prompt_cache_ttl?.value)} (invalid: CLI default)` }]
                        : []),
                    ]}
                    size="sm"
                    className="mt-0.5"
                  />
                  <p className="mt-1 text-caption text-white/35">
                    Effective:{" "}
                    {describeEffectivePromptCacheTtl(
                      resolvePromptCacheTtl(form.agent_prompt_cache_ttl, globalPromptCacheTtl),
                    )}
                    . Applies on the next turn, on the native Anthropic path only.
                  </p>
                </label>
                <label className="block">
                  <span className="text-caption text-white/50">Subagent / Background Model</span>
                  <ModelSelect
                    value={form.agent_subagent_model}
                    onChange={(v) => setForm({ ...form, agent_subagent_model: v })}
                    models={subagentModels}
                    agentBackend={form.agent_backend}
                    includeNone
                    disabled={routeEndpoints.length === 0}
                    placeholder={routeEndpoints.length > 0 ? "Select model…" : "Choose provider route first"}
                    size="sm"
                    className="mt-0.5"
                  />
                  <p className="mt-1 text-caption text-white/35">
                    Model for subagents &amp; background tasks (title gen, summaries) on proxy-routed bots. None = inherit main model.
                  </p>
                </label>
              </>
            )}
            {form.agent_backend !== "claude-code" && (
              <label className="block">
                <span className="text-caption text-white/50">Session Key</span>
                <input
                  type="text"
                  value={form.agent_session_key}
                  onChange={(e) => setForm({ ...form, agent_session_key: e.target.value })}
                  placeholder="main"
                  className="mt-0.5 w-full rounded-md border border-white/10 bg-white/[0.04] px-2 py-1 text-caption text-white/80 font-mono placeholder:text-white/20 focus:border-cyan-500/40 focus:outline-none"
                />
              </label>
            )}
            <label className="block">
              <span className="text-caption text-white/50">Timeout (seconds)</span>
              <input
                type="number"
                value={form.agent_timeout}
                onChange={(e) => setForm({ ...form, agent_timeout: e.target.value })}
                placeholder={form.agent_backend === "claude-code" ? "120" : "600"}
                className="mt-0.5 w-full rounded-md border border-white/10 bg-white/[0.04] px-2 py-1 text-caption text-white/80 font-mono placeholder:text-white/20 focus:border-cyan-500/40 focus:outline-none"
              />
            </label>
          </>
        )}
      </div>
    </div>
  );
}
