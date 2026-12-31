import { type Dispatch, type SetStateAction, useState } from "react";
import { Select, Notice } from "@/lib/ui";
import { AddModelDialog } from "@/app/models/AddModelDialog";
import { ModelSelect } from "@/app/models/ModelSelect";
import { runtimeLabel } from "@/app/models/endpointOptions";
import { backendLabel } from "@/app/models/modelGrouping";
import type { ModelRecord } from "@/lib/useModels";
import { effortLevels, effortOptions, shownEffort } from "@/lib/reasoningEffort";
import { useRouter } from "@/lib/routing";
import type { ModelEndpoint } from "@/app/tools/api";
import type { RuntimeChoice } from "@/lib/api-types";
import { missingModel } from "../_lib/modelRule";
import type { BotEditorForm } from "../_lib/types";
import { useBotRuntime } from "../_lib/useBotRuntime";
import { useCompactSize } from "../_lib/compactSize";
import { JobModelField } from "./JobModelField";
import { useInheritedTimeout } from "../_lib/useInheritedTimeout";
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

export function ConfigurationSection({
  slug,
  form,
  setForm,
  onVisibleEndpointsChange,
  subagentModels,
  routeEndpoints,
  globalPromptCacheTtl,
  saved = null,
  lastUsed,
}: {
  slug: string;
  form: BotEditorForm;
  setForm: Dispatch<SetStateAction<BotEditorForm | null>>;
  /** Endpoints on the selected endpoint's route (subagent model choices). */
  onVisibleEndpointsChange: (endpoints: ModelEndpoint[]) => void;
  subagentModels: ModelRecord[];
  routeEndpoints: ModelEndpoint[];
  /** Global prompt_cache_ttl, shown as what Inherit resolves to. */
  globalPromptCacheTtl: StoredSettingRow;
  /** The form as last loaded or saved. */
  saved?: BotEditorForm | null;
  /** What the bot last ran with on each runtime, from the server. */
  lastUsed?: Record<string, RuntimeChoice> | null;
}) {
  const router = useRouter();
  const inheritedTimeout = useInheritedTimeout();
  const compact = useCompactSize(form);
  const [addOpen, setAddOpen] = useState(false);
  const {
    runtime, runtimeOptions, scope, endpoints, selected, refusal, notice, pickEndpoint, changeRuntime, onModelAdded,
    endpointsLoading, endpointsError, fallback,
  } = useBotRuntime({ form, setForm, onVisibleEndpointsChange, saved, lastUsed });
  const needsModel = missingModel(form) !== null;
  const efforts = effortLevels(selected, false);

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
            <span className="text-caption text-white/50">Model</span>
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
            loading={endpointsLoading}
            error={endpointsError}
            subtitle={backendLabel(form.agent_backend)}
            currentLabel={form.default_model || null}
            includeNone
            onAddModel={() => setAddOpen(true)}
            size="sm"
            className="mt-0.5"
          />
          <AddModelDialog
            open={addOpen}
            onClose={() => setAddOpen(false)}
            suggestedAgentBackend={scope.kind === "agent" ? scope.backend : undefined}
            suggestedHarness={scope.kind === "chat" ? "chat" : undefined}
            suggestedProvider={selected?.access_vendor}
            targetLabel="this bot"
            onAdded={onModelAdded}
          />
          {refusal || needsModel || notice ? (
            <Notice tone={refusal ? "error" : "warning"} size="sm" live className="mt-1">
              {refusal
                ? `This bot's route can't be used: ${refusal}`
                : notice?.text ?? `${runtimeLabel(runtime)} bots need a model.`}
            </Notice>
          ) : null}
        </div>
        {fallback.shown && (
          <div className="block">
            <span className="text-caption text-white/50">Fallback Model</span>
            <ModelSelect
              mode="endpoint"
              value={form.secondary_endpoint_id}
              onChange={(endpoint) => setForm((prev) => prev && { ...prev, secondary_endpoint_id: endpoint?.id ?? null })}
              endpoints={fallback.endpoints}
              loading={fallback.loading}
              error={fallback.error}
              subtitle={backendLabel("claude-code")}
              includeNone
              size="sm"
              className="mt-0.5"
            />
            {fallback.problem ? (
              <Notice tone="warning" size="sm" live className="mt-1">{fallback.problem}</Notice>
            ) : (
              <p className="mt-1 text-caption text-white/35">
                Claude Code model used for the rest of a turn when the main model hits a usage or quota limit. None = no fallback.
              </p>
            )}
          </div>
        )}
        <JobModelField
          slug={slug}
          value={form.job_model_source}
          onChange={(job_model_source) => setForm((prev) => prev && { ...prev, job_model_source })}
          model={endpointsLoading ? undefined : selected}
          savedEndpointId={saved?.endpoint_id}
        />
        {form.agent_backend !== "default" && (
          <>
            {form.agent_backend === "claude-code" && (
              <>
                <div className="grid grid-cols-2 gap-2">
                  {efforts.length > 0 && (
                    <label className="block">
                      <span className="text-caption text-white/50">Effort</span>
                      <Select
                        value={shownEffort(form.agent_effort, efforts)}
                        onChange={(v) => setForm({ ...form, agent_effort: v })}
                        options={effortOptions(efforts, "SDK default (high)")}
                        size="sm"
                        className="mt-0.5"
                      />
                      <p className="mt-1 text-caption text-white/35">
                        Caps thinking depth per turn.
                      </p>
                    </label>
                  )}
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
                  <span className="text-caption text-white/50">Subagent Model</span>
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
                    Claude Code&apos;s model for subagents and its own small tasks, on proxy-routed bots. None = the main model.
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
              <span className="text-caption text-white/50">Compact size</span>
              <input
                type="number"
                inputMode="numeric"
                value={form.agent_compact_size}
                onChange={(e) => setForm({ ...form, agent_compact_size: e.target.value })}
                placeholder={compact.placeholder}
                aria-invalid={compact.issue ? true : undefined}
                className="mt-0.5 w-full rounded-md border border-white/10 bg-white/[0.04] px-2 py-1 text-caption text-white/80 font-mono placeholder:text-white/20 focus:border-cyan-500/40 focus:outline-none"
              />
              <p className={`mt-1 text-caption ${compact.issue ? "text-amber-200" : "text-white/35"}`}>{compact.issue ?? compact.note}</p>
            </label>
            <label className="block">
              <span className="text-caption text-white/50">Timeout (seconds)</span>
              <input
                type="number"
                value={form.agent_timeout}
                onChange={(e) => setForm({ ...form, agent_timeout: e.target.value })}
                placeholder={inheritedTimeout}
                className="mt-0.5 w-full rounded-md border border-white/10 bg-white/[0.04] px-2 py-1 text-caption text-white/80 font-mono placeholder:text-white/20 focus:border-cyan-500/40 focus:outline-none"
              />
            </label>
          </>
        )}
      </div>
    </div>
  );
}
