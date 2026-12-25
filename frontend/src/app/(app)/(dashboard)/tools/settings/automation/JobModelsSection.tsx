"use client";

import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, X } from "lucide-react";

import { ModelSelect } from "@/lib/ui";
import type { ConfigSchemaEntry, ModelEndpoint } from "@/app/tools/api-types";
import { jobModelEndpoint, useJobEndpoints } from "@/app/tools/jobModel";
import { endpointRef } from "@/app/tools/routing/api";
import {
  GLOBAL_SETTINGS, clearRuntimeSetting, saveRuntimeSetting, useConfigSchema, useRuntimeSettings,
} from "@/app/tools/runtimeSettings";
import RetryButton from "../../../tasks/_components/RetryButton";
import ErrorState from "../../_components/ErrorState";

/* Global model selection for the background jobs that call an LLM (TASK-522).
 * Driven by the typed setting registry: every setting whose ui_widget ===
 * "model" gets a row, read from / written to the GLOBAL runtime-settings scope.
 * Picks are saved pinned to one connection (model@path), as on Settings › Models.
 *
 * Model: maintenance_model is the base "default job model" (always has a value);
 * summarization / extraction / profile-maintenance each override it per-job, and
 * inherit it when unset (cascade: <job>_model -> maintenance_model). So an unset
 * job picker shows it inherits the default rather than a phantom value.
 *
 * The backup model (TASK-1704) is a model setting that does NOT inherit: unset
 * means "no backup", so it shows None rather than "inherits default". */

const BASE_KEY = "maintenance_model";
const BACKUP_KEY = "maintenance_model_fallback";
// Model settings whose unset value means "use the default job model".
const INHERITS_BASE = new Set(["summarization_model", "extraction_model", "profile_maintenance_model"]);

// Display order: the base default first, then the per-job overrides.
const ORDER = [
  "maintenance_model",
  "summarization_model",
  "extraction_model",
  "profile_maintenance_model",
  BACKUP_KEY,
];

type NoticeTone = "success" | "error";

export default function JobModelsSection() {
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState<{ tone: NoticeTone; message: string } | null>(null);

  const schemaQuery = useConfigSchema();
  const settingsQuery = useRuntimeSettings(GLOBAL_SETTINGS);
  const endpointsQuery = useJobEndpoints();
  const endpoints = endpointsQuery.data;

  // Overrides stored at global scope, keyed by setting key (string values only).
  const overrides = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of settingsQuery.data?.settings ?? []) {
      if (typeof s.value === "string" && s.value) m.set(s.key, s.value);
    }
    return m;
  }, [settingsQuery.data]);

  // The model-widget settings, in preferred order.
  const modelSettings = useMemo(() => {
    const entries = Object.entries(schemaQuery.data?.settings ?? {}).filter(
      ([, d]) => d.ui_widget === "model"
    ) as Array<[string, ConfigSchemaEntry]>;
    entries.sort((a, b) => {
      const ia = ORDER.indexOf(a[0]);
      const ib = ORDER.indexOf(b[0]);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    return entries;
  }, [schemaQuery.data]);

  // The effective "default job model" that unset jobs inherit.
  const maintDefault =
    typeof schemaQuery.data?.settings?.[BASE_KEY]?.default === "string"
      ? (schemaQuery.data.settings[BASE_KEY].default as string)
      : "";
  const maintValue = overrides.get(BASE_KEY) ?? maintDefault;

  // Upsert (value) or clear (empty -> inherit) a global setting.
  const saveMutation = useMutation({
    mutationFn: async ({ key, endpoint }: { key: string; endpoint: ModelEndpoint | null }) => {
      if (endpoint) await saveRuntimeSetting(queryClient, GLOBAL_SETTINGS, key, endpointRef(endpoint));
      else await clearRuntimeSetting(queryClient, GLOBAL_SETTINGS, key);
      return { key, cleared: !endpoint };
    },
    onSuccess: ({ key, cleared }) => {
      setNotice({
        tone: "success",
        message: !cleared
          ? `Saved ${key}.`
          : INHERITS_BASE.has(key) ? `${key} now inherits the default.` : `${key} cleared.`,
      });
    },
    onError: (err) => {
      setNotice({
        tone: "error",
        message: err instanceof Error ? err.message : "Save failed.",
      });
    },
  });

  const loading = schemaQuery.isLoading || settingsQuery.isLoading;

  return (
    <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-3)] p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h3 className="text-body font-semibold text-[var(--text-primary)]">Job Models</h3>
        <span className="text-caption text-[var(--text-muted)]">global · applies system-wide</span>
      </div>
      <p className="mt-1 text-caption text-[var(--text-secondary)]">
        The default job model applies to every LLM-using background job; each job
        can override it below, and inherits the default when left unset.
      </p>

      {notice ? (
        <div
          className={`mt-3 flex items-center gap-2 rounded-xl border px-3 py-1.5 text-caption ${
            notice.tone === "success"
              ? "border-emerald-300/20 bg-emerald-400/10 text-emerald-200"
              : "border-red-300/20 bg-red-400/10 text-red-200"
          }`}
        >
          {notice.tone === "success" ? (
            <Check className="h-3 w-3 shrink-0" />
          ) : (
            <X className="h-3 w-3 shrink-0" />
          )}
          <span className="flex-1">{notice.message}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="ml-auto shrink-0 opacity-60 hover:opacity-100"
            aria-label="Dismiss"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      ) : null}

      {loading ? (
        <div className="mt-3 flex items-center gap-2 text-caption text-[var(--text-muted)]">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Loading model settings…
        </div>
      ) : schemaQuery.isError || settingsQuery.isError ? (
        <div className="mt-3">
          <ErrorState title="Job models couldn't be loaded." action={<RetryButton label="Retry loading job models"
            retrying={schemaQuery.isFetching || settingsQuery.isFetching}
            onRetry={() => { for (const query of [schemaQuery, settingsQuery]) if (query.isError) void query.refetch(); }} />} />
        </div>
      ) : modelSettings.length === 0 ? (
        <div className="mt-3 text-caption text-[var(--text-muted)]">
          No model-typed settings found.
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          {modelSettings.map(([key, def]) => {
            const isBase = key === BASE_KEY;
            const stored = overrides.get(key);
            const hasOverride = stored !== undefined;
            // Base always shows an effective value; jobs show "" (inherit) when unset.
            const value = isBase ? maintValue : stored ?? "";
            const inheriting = !hasOverride && INHERITS_BASE.has(key);
            const endpoint = value ? jobModelEndpoint(value, endpoints ?? []) : undefined;
            const base = maintValue ? jobModelEndpoint(maintValue, endpoints ?? []) : undefined;
            const sameProvider = key === BACKUP_KEY && !!endpoint && endpoint.access_vendor === base?.access_vendor;
            const isSaving =
              saveMutation.isPending && saveMutation.variables?.key === key;
            return (
              <div
                key={key}
                className="grid grid-cols-1 gap-1.5 sm:grid-cols-[minmax(0,1fr)_260px] sm:items-start sm:gap-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-caption font-medium text-[var(--text-primary)]">
                    {def.label || key}
                    {isSaving ? <Loader2 className="h-3 w-3 animate-spin text-cyan-300" /> : null}
                    {inheriting ? (
                      <span className="rounded border border-white/10 px-1 py-0.5 text-caption text-[var(--text-muted)]">
                        inherits default
                      </span>
                    ) : null}
                    {sameProvider ? (
                      <span className="rounded border border-amber-300/30 bg-amber-400/10 px-1 py-0.5 text-caption text-amber-200">
                        same provider as default: will not be used
                      </span>
                    ) : null}
                  </div>
                  {def.help ? (
                    <p className="mt-0.5 text-caption leading-snug text-[var(--text-muted)]">
                      {def.help}
                    </p>
                  ) : null}
                </div>
                <ModelSelect
                  mode="endpoint"
                  // -1: a saved model this list can't match still shows by name.
                  value={endpoint?.id ?? (value ? -1 : null)}
                  currentLabel={value || null}
                  onChange={(picked) => saveMutation.mutate({ key, endpoint: picked })}
                  endpoints={endpoints}
                  loading={endpointsQuery.isLoading}
                  error={endpointsQuery.error?.message ?? null}
                  includeNone={!isBase}
                  size="sm"
                  disabled={isSaving}
                  placeholder={
                    isBase
                      ? "Select model…"
                      : INHERITS_BASE.has(key)
                        ? `Inherits default (${maintValue || "unset"})`
                        : "None"
                  }
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
