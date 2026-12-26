import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from "react";
import { Select, Notice } from "@/lib/ui";
import type { SelectOption } from "@/lib/ui";
import { AddModelDialog } from "@/app/models/AddModelDialog";
import { ModelSelect } from "@/app/models/ModelSelect";
import { agentBackendForRuntime, endpointScopeFor, harnessForPick, isSelectable, runtimeForAgentBackend, runtimeHarnesses, runtimeLabel, type EndpointScope } from "@/app/models/endpointOptions";
import { fetchModelEndpoints, useModelEndpoints } from "@/app/models/useModelEndpoints";
import { backendLabel } from "@/app/models/modelGrouping";
import type { ModelRecord } from "@/lib/useModels";
import { useRouter } from "@/lib/routing";
import { toolsApi, type ModelEndpoint } from "@/app/tools/api";
import type { RuntimeChoice } from "@/lib/api-types";
import { missingModel, supportsQuotaFallback } from "../_lib/modelRule";
import { useBackendServerUrl } from "@/app/useBackendServerUrl";
import { useVoiceCapability, VoiceOffNote } from "@/app/VoiceCapability";
import { useVoicePreview, VoicePreviewButton } from "@/app/voiceCatalog/VoicePreviewButton";
import { clearedForRuntime, runtimeFields, runtimePick, type RuntimeFields } from "../_lib/runtimeSwitch";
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
  saved = null,
  lastUsed,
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
  /** The form as last loaded or saved; null for a new-bot draft. */
  saved?: BotEditorForm | null;
  /** What the bot last ran with on each runtime, from the server. */
  lastUsed?: Record<string, RuntimeChoice> | null;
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
    setNotice("Finding a model…");
    try {
      const choices = await fetchModelEndpoints(queryClient, endpointScopeFor(agentBackend));
      // Any newer model pick, switch, discard or bot owns the form now.
      if (request !== runtimeRequest.current) return;
      const found = runtimePick(from, auth, last, agentBackend, choices);
      if (found) setForm((prev) => prev && { ...prev, ...found });
      setNotice(found ? null : `Choose a model for ${runtimeLabel(nextRuntime)} before saving.`);
    } catch {
      if (request === runtimeRequest.current) {
        setNotice("Couldn't load the models. Choose one before saving.");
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
            <Notice tone={refusal ? "error" : "warning"} size="sm" live className="mt-1">
              {refusal
                ? `This bot's route can't be used: ${refusal}`
                : notice ?? (needsModel ? `${runtimeLabel(runtime)} bots need a model.` : modelIssue)}
            </Notice>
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
