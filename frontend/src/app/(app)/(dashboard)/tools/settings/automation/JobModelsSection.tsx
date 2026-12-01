"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, X } from "lucide-react";

import { ModelSelect } from "@/lib/ui";
import { useModels } from "@/lib/useModels";
import { fetchJson } from "../../_lib/fetchJson";
import type {
  ConfigSchemaEntry,
  ConfigSchemaResponse,
  RuntimeSettingsResponse,
} from "@/app/tools/api";

/* Global model selection for the background jobs that call an LLM (TASK-522).
 * Driven by the typed setting registry: every setting whose ui_widget ===
 * "model" gets a row, read from / written to the GLOBAL runtime-settings scope.
 *
 * Model: maintenance_model is the base "default job model" (always has a value);
 * summarization / extraction / profile-maintenance each override it per-job, and
 * inherit it when unset (cascade: <job>_model -> maintenance_model). So an unset
 * job picker shows it inherits the default rather than a phantom value.
 * Consolidation, meaning-update, and decay run WITHOUT an LLM — no model.
 *
 * The backup model (TASK-1704) is a model setting that does NOT inherit: unset
 * means "no backup", so it shows None rather than "inherits default". */

const PROXY = "/api/chat/proxy/v1";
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
  const { models, isLoading: modelsLoading } = useModels();
  const [notice, setNotice] = useState<{ tone: NoticeTone; message: string } | null>(null);

  const schemaQuery = useQuery<ConfigSchemaResponse>({
    queryKey: ["config-schema"],
    queryFn: () => fetchJson<ConfigSchemaResponse>(`${PROXY}/config/schema`),
    staleTime: 5 * 60_000,
  });

  const settingsQuery = useQuery<RuntimeSettingsResponse>({
    queryKey: ["runtime-settings", "global"],
    queryFn: () =>
      fetchJson<RuntimeSettingsResponse>(`${PROXY}/settings?scope_type=global`),
    staleTime: 10_000,
  });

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
    mutationFn: async ({ key, value }: { key: string; value: string }) => {
      const res = value
        ? await fetch(`${PROXY}/settings`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ scope_type: "global", key, value }),
          })
        : await fetch(
            `${PROXY}/settings?scope_type=global&key=${encodeURIComponent(key)}`,
            { method: "DELETE" }
          );
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(text || `Save failed (${res.status})`);
      }
      return { key, cleared: !value };
    },
    onSuccess: ({ key, cleared }) => {
      setNotice({
        tone: "success",
        message: !cleared
          ? `Saved ${key}.`
          : INHERITS_BASE.has(key) ? `${key} now inherits the default.` : `${key} cleared.`,
      });
      void queryClient.invalidateQueries({ queryKey: ["runtime-settings", "global"] });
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
        Consolidation, meaning-update, and decay run without an LLM — no model.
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
        <div className="mt-3 rounded-lg border border-red-400/20 bg-red-500/5 px-3 py-2 text-caption text-red-200">
          Failed to load model settings.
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
            const providerOf = (id: string) => models.find((m) => m.id === id)?.provider_hint || null;
            const sameProvider = key === BACKUP_KEY && !!value && !!providerOf(value)
              && providerOf(value) === providerOf(maintValue);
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
                  value={value}
                  onChange={(id) => saveMutation.mutate({ key, value: id })}
                  models={models}
                  includeNone={!isBase}
                  size="sm"
                  disabled={modelsLoading || isSaving}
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
