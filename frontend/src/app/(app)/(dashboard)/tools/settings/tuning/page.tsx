"use client";

import {
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  Check,
  Loader2,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge, Button, Input, Textarea } from "@/lib/ui";
import { formatRelativeTime } from "@/app/(app)/(dashboard)/tools/_lib/dates";
import { useBots, type BotRecord } from "@/lib/useBots";
import ConfirmDialog from "../_components/ConfirmDialog";
import ImpactNotice from "../_components/ImpactNotice";
import SectionHeader from "../_components/SectionHeader";
import StickyActionBar from "../_components/StickyActionBar";
import { CURATED_KEYS } from "../_lib/tuningCuratedKeys";
import { tryParseValue, valueToEditorText } from "./tuningValue";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type ScopeType = "global" | "bot";

interface RuntimeSettingRecord {
  scope_type: string;
  scope_id: string;
  key: string;
  value: unknown;
  updated_at?: string | null;
}

interface RuntimeSettingsListResponse {
  settings: RuntimeSettingRecord[];
  total_count: number;
  filters?: Record<string, unknown>;
}

type Notice = { tone: "success" | "error"; message: string };


// ---------------------------------------------------------------------------
// Value helpers
// ---------------------------------------------------------------------------

function detectValueType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function ValueDisplay({ value }: { value: unknown }) {
  if (value === null) return <span className="text-[var(--text-muted)]">null</span>;
  if (typeof value === "boolean") {
    return (
      <Badge tone={value ? "good" : "stale"} size="sm">
        {String(value)}
      </Badge>
    );
  }
  if (typeof value === "number") {
    return <span className="font-mono text-body text-cyan-200">{value}</span>;
  }
  if (typeof value === "string") {
    return <span className="text-body text-[var(--text-primary)]">{value}</span>;
  }
  return (
    <pre className="max-h-32 overflow-auto rounded-lg border border-[var(--border-default)] bg-[var(--surface-3)] px-2 py-1.5 font-mono text-caption text-white/80">
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

// ---------------------------------------------------------------------------
// Notice
// ---------------------------------------------------------------------------

function Notice({
  tone,
  message,
  onDismiss,
}: {
  tone: Notice["tone"];
  message: string;
  onDismiss?: () => void;
}) {
  const cls =
    tone === "success"
      ? "border-emerald-300/25 bg-emerald-400/10 text-emerald-100"
      : "border-red-300/25 bg-red-400/10 text-red-100";
  return (
    <div className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-caption ${cls}`}>
      {tone === "success" ? <Check className="h-3 w-3 shrink-0" /> : <X className="h-3 w-3 shrink-0" />}
      <span className="flex-1">{message}</span>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          className="shrink-0 opacity-60 hover:opacity-100"
          aria-label="Dismiss"
        >
          <X className="h-3 w-3" />
        </button>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function TuningSettingsPage() {
  const queryClient = useQueryClient();
  const { bots } = useBots();

  // Scope selection — stored as a single string: "global" or "bot:<slug>".
  const [scopeKey, setScopeKey] = useState<string>("global");
  const scope: { type: ScopeType; id: string } = useMemo(() => {
    if (scopeKey === "global") return { type: "global", id: "*" };
    const slug = scopeKey.startsWith("bot:") ? scopeKey.slice(4) : "";
    return { type: "bot", id: slug };
  }, [scopeKey]);

  const scopeBot: BotRecord | undefined = useMemo(
    () => (scope.type === "bot" ? bots.find((b) => b.slug === scope.id) : undefined),
    [scope, bots],
  );

  // Settings list query
  const settingsQuery = useQuery<RuntimeSettingsListResponse>({
    queryKey: ["llm-settings", scope.type, scope.id],
    queryFn: async () => {
      const params = new URLSearchParams();
      params.set("scope_type", scope.type);
      if (scope.type === "bot" && scope.id) params.set("scope_id", scope.id);
      const res = await fetch(`/api/llm/settings/all?${params.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`Failed to load settings (${res.status})`);
      return (await res.json()) as RuntimeSettingsListResponse;
    },
    enabled: scope.type === "global" || Boolean(scope.id),
    staleTime: 10_000,
  });

  const items = useMemo(() => settingsQuery.data?.settings ?? [], [settingsQuery.data?.settings]);

  // Search filter
  const [search, setSearch] = useState("");
  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter((it) => it.key.toLowerCase().includes(q));
  }, [items, search]);

  // Add / edit form state
  const [formOpen, setFormOpen] = useState(false);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [formKey, setFormKey] = useState("");
  const [formValue, setFormValue] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const formDirty = formOpen && (formKey.trim().length > 0 || formValue.trim().length > 0);

  // The key's current/default value decides whether a non-JSON entry may fall back to a string.
  const formOriginal = useMemo(() => {
    const key = formKey.trim();
    const existing = items.find((item) => item.key === key);
    return existing ? existing.value : CURATED_KEYS.find((c) => c.key === key)?.defaultValue;
  }, [formKey, items]);

  const formParsed = useMemo(() => {
    if (!formValue.trim()) return null;
    return tryParseValue(formValue, formOriginal);
  }, [formValue, formOriginal]);

  function openAddForm(prefillKey = "", prefillValue = "") {
    setFormOpen(true);
    setEditingKey(null);
    setFormKey(prefillKey);
    setFormValue(prefillValue);
    setFormError(null);
  }

  function openEditForm(item: RuntimeSettingRecord) {
    setFormOpen(true);
    setEditingKey(item.key);
    setFormKey(item.key);
    setFormValue(valueToEditorText(item.value));
    setFormError(null);
  }

  const closeForm = useCallback(() => {
    setFormOpen(false);
    setEditingKey(null);
    setFormKey("");
    setFormValue("");
    setFormError(null);
  }, []);

  // Notices
  const [notice, setNotice] = useState<Notice | null>(null);

  // Mutations
  const saveMutation = useMutation({
    mutationFn: async (input: { key: string; value: unknown }) => {
      const res = await fetch("/api/llm/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scope_type: scope.type,
          scope_id: scope.type === "bot" ? scope.id : null,
          key: input.key,
          value: input.value,
        }),
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Save failed (${res.status}): ${text}`);
      }
      return res.json();
    },
    onSuccess: (_data, input) => {
      void queryClient.invalidateQueries({ queryKey: ["llm-settings", scope.type, scope.id] });
      setNotice({ tone: "success", message: `Saved ${input.key}.` });
      closeForm();
    },
    onError: (err: unknown) => {
      setNotice({
        tone: "error",
        message: err instanceof Error ? err.message : "Failed to save setting.",
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (key: string) => {
      const params = new URLSearchParams();
      params.set("scope_type", scope.type);
      params.set("key", key);
      if (scope.type === "bot" && scope.id) params.set("scope_id", scope.id);
      const res = await fetch(`/api/llm/settings?${params.toString()}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Delete failed (${res.status}): ${text}`);
      }
      return res.json();
    },
    onSuccess: (_data, key) => {
      void queryClient.invalidateQueries({ queryKey: ["llm-settings", scope.type, scope.id] });
      setNotice({ tone: "success", message: `Deleted ${key}.` });
    },
    onError: (err: unknown) => {
      setNotice({
        tone: "error",
        message: err instanceof Error ? err.message : "Failed to delete setting.",
      });
    },
  });

  function submitForm() {
    setFormError(null);
    const key = formKey.trim();
    if (!key) {
      setFormError("Key is required.");
      return;
    }
    const parsed = tryParseValue(formValue, formOriginal);
    if (!parsed.ok) {
      setFormError(parsed.error);
      return;
    }
    saveMutation.mutate({ key, value: parsed.value });
  }

  // Confirm-delete dialog
  const [confirmDelete, setConfirmDelete] = useState<RuntimeSettingRecord | null>(null);

  // When scope changes, drop any open form that wasn't saved. queueMicrotask
  // defers the setState calls into a callback (react-hooks rule).
  useEffect(() => {
    queueMicrotask(() => {
      closeForm();
      setNotice(null);
      setSearch("");
    });
  }, [scopeKey, closeForm]);

  const globalOnlyKeys = new Set([
    "agent.dispatch_url_override",
    "claude_code_disallowed_tools",
  ]);
  const curatedToShow = CURATED_KEYS.filter(
    (c) =>
      !items.some((it) => it.key === c.key) &&
      (scope.type === "global" || !globalOnlyKeys.has(c.key)),
  );

  const pillEntries: { key: string; label: string }[] = useMemo(
    () => [
      { key: "global", label: "Global" },
      ...bots.map((b) => ({ key: `bot:${b.slug}`, label: b.name || b.slug })),
    ],
    [bots],
  );

  return (
    <>
      <SectionHeader
        title="Defaults & Tuning"
        description="Runtime settings — global defaults and per-bot overrides."
      />

      <div className="space-y-5">
        {/* Top-of-section impact notice (always visible). */}
        <ImpactNotice tone="info">
          Settings hot-read with 5-second cache. Changes are live almost immediately — no
          reload needed.
        </ImpactNotice>

        {notice ? (
          <Notice tone={notice.tone} message={notice.message} onDismiss={() => setNotice(null)} />
        ) : null}

        {/* Scope picker */}
        <div className="space-y-2">
          <div className="-mx-1 flex snap-x snap-mandatory gap-2 overflow-x-auto px-1 pb-1">
            {pillEntries.map((p) => {
              const active = p.key === scopeKey;
              return (
                <button
                  key={p.key}
                  type="button"
                  onClick={() => setScopeKey(p.key)}
                  className={`min-h-[var(--touch-min,44px)] shrink-0 snap-start rounded-full border px-4 text-body font-medium transition ${
                    active
                      ? "border-cyan-300/40 bg-cyan-400/15 text-cyan-100"
                      : "border-[var(--border-default)] bg-[var(--surface-2)] text-[var(--text-secondary)] hover:bg-[var(--surface-3)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
          <p className="text-caption text-[var(--text-secondary)]">
            {scope.type === "global"
              ? "Global settings apply to all bots unless overridden per-bot."
              : `Bot-scoped settings override global settings for ${
                  scopeBot?.name || scope.id || "this bot"
                }.`}
          </p>
        </div>

        {/* Settings panel */}
        <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-2)] p-3 sm:p-4">
          {/* Header row: search + add */}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative w-full sm:max-w-xs">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search keys…"
                className="!pl-8"
              />
            </div>
            <Button
              variant="accent"
              onClick={() => openAddForm()}
              disabled={formOpen && !editingKey}
            >
              <Plus className="h-3.5 w-3.5" /> Add setting
            </Button>
          </div>

          {/* Table / cards */}
          <div className="mt-4">
            {settingsQuery.isLoading ? (
              <div className="flex items-center gap-2 py-6 text-body text-[var(--text-secondary)]">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading settings…
              </div>
            ) : settingsQuery.isError ? (
              <Notice
                tone="error"
                message={
                  settingsQuery.error instanceof Error
                    ? settingsQuery.error.message
                    : "Failed to load settings."
                }
              />
            ) : filteredItems.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--surface-3)]/40 px-4 py-6 text-center text-body text-[var(--text-secondary)]">
                {items.length === 0
                  ? "No settings configured for this scope yet."
                  : "No keys match your search."}
              </div>
            ) : (
              <>
                {/* Desktop table */}
                <table className="hidden w-full table-fixed border-separate border-spacing-0 md:table">
                  <thead>
                    <tr className="text-caption uppercase tracking-wider text-[var(--text-muted)]">
                      <th className="w-[34%] border-b border-[var(--border-default)] px-2 py-2 text-left font-medium">
                        Key
                      </th>
                      <th className="border-b border-[var(--border-default)] px-2 py-2 text-left font-medium">
                        Value
                      </th>
                      <th className="w-[18%] border-b border-[var(--border-default)] px-2 py-2 text-left font-medium">
                        Updated
                      </th>
                      <th className="w-[10%] border-b border-[var(--border-default)] px-2 py-2 text-right font-medium">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredItems.map((it) => (
                      <tr key={it.key} className="align-top">
                        <td className="border-b border-[var(--border-default)]/40 px-2 py-3">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <code className="break-all font-mono text-caption text-[var(--text-primary)]">
                              {it.key}
                            </code>
                            <Badge tone="stale" size="sm">
                              {detectValueType(it.value)}
                            </Badge>
                          </div>
                        </td>
                        <td className="border-b border-[var(--border-default)]/40 px-2 py-3">
                          <ValueDisplay value={it.value} />
                        </td>
                        <td className="border-b border-[var(--border-default)]/40 px-2 py-3 text-caption text-[var(--text-secondary)]">
                          {formatRelativeTime(it.updated_at)}
                        </td>
                        <td className="border-b border-[var(--border-default)]/40 px-2 py-3 text-right">
                          <div className="inline-flex gap-1">
                            <Button
                              variant="icon"
                              size="sm"
                              onClick={() => openEditForm(it)}
                              aria-label={`Edit ${it.key}`}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              variant="icon"
                              size="sm"
                              onClick={() => setConfirmDelete(it)}
                              aria-label={`Delete ${it.key}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                {/* Mobile cards */}
                <ul className="space-y-2 md:hidden">
                  {filteredItems.map((it) => (
                    <li
                      key={it.key}
                      className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-3)]/60 p-3"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <code className="min-w-0 break-all font-mono text-caption text-[var(--text-primary)]">
                          {it.key}
                        </code>
                        <Badge tone="stale" size="sm">
                          {detectValueType(it.value)}
                        </Badge>
                      </div>
                      <div className="mt-2">
                        <ValueDisplay value={it.value} />
                      </div>
                      <div className="mt-2 flex items-center justify-between">
                        <span className="text-caption text-[var(--text-muted)]">
                          {formatRelativeTime(it.updated_at)}
                        </span>
                        <div className="flex gap-1">
                          <Button variant="icon" size="sm" onClick={() => openEditForm(it)}>
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            variant="icon"
                            size="sm"
                            onClick={() => setConfirmDelete(it)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </div>

        {/* Curated quick-add */}
        {curatedToShow.length > 0 ? (
          <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-2)] p-3 sm:p-4">
            <h2 className="text-body font-semibold text-[var(--text-primary)]">
              Recommended keys
            </h2>
            <p className="mt-1 text-caption text-[var(--text-secondary)]">
              Quick-add common runtime tunables for this scope.
            </p>
            <ul className="mt-3 space-y-2">
              {curatedToShow.map((c) => (
                <li
                  key={c.key}
                  className="flex flex-col gap-2 rounded-xl border border-[var(--border-default)]/70 bg-[var(--surface-3)]/40 p-3 sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="min-w-0">
                    <code className="break-all font-mono text-caption text-[var(--text-primary)]">
                      {c.key}
                    </code>
                    <p className="mt-1 text-caption text-[var(--text-secondary)]">
                      {c.description}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => openAddForm(c.key, valueToEditorText(c.defaultValue))}
                    className="inline-flex min-h-[var(--touch-min,44px)] shrink-0 items-center gap-1 self-start rounded-full border border-cyan-300/30 bg-cyan-400/10 px-3 py-1 text-caption font-medium text-cyan-100 transition hover:bg-cyan-400/15"
                  >
                    <Plus className="h-3 w-3" /> Configure
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {/* Inline add/edit form — rendered when opened */}
        {formOpen ? (
          <div className="rounded-2xl border border-cyan-300/30 bg-cyan-400/[0.06] p-3 sm:p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-body font-semibold text-[var(--text-primary)]">
                  {editingKey ? `Edit ${editingKey}` : "Add setting"}
                </h2>
                <p className="mt-0.5 text-caption text-[var(--text-secondary)]">
                  {scope.type === "global"
                    ? "Global scope"
                    : `Bot scope — ${scopeBot?.name || scope.id}`}
                </p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={closeForm}
                aria-label="Close form"
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>

            <div className="mt-3 grid gap-3">
              <label className="grid gap-1 text-caption">
                <span className="text-[var(--text-muted)]">Key</span>
                <Input
                  value={formKey}
                  onChange={(e) => setFormKey(e.target.value)}
                  placeholder="memory.importance_threshold"
                  disabled={Boolean(editingKey)}
                  autoFocus={!editingKey}
                />
              </label>

              <label className="grid gap-1 text-caption">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--text-muted)]">Value</span>
                  {formParsed && formParsed.ok ? (
                    <Badge tone="info" size="sm">
                      type: {detectValueType(formParsed.value)}
                    </Badge>
                  ) : formParsed ? (
                    <span className="text-caption text-red-300">{formParsed.error}</span>
                  ) : null}
                </div>
                <Textarea
                  autoGrow
                  minRows={3}
                  maxRows={10}
                  value={formValue}
                  onChange={(e) => setFormValue(e.target.value)}
                  placeholder={CURATED_KEYS.find((c) => c.key === formKey.trim())?.placeholder
                    ?? '"some string"  or  123  or  true  or  {"key": "value"}'}
                  className="font-mono"
                />
                <span className="text-caption text-[var(--text-muted)]">
                  Enter as JSON — quoted strings, numbers, booleans, arrays, or objects.
                  Plain text without quotes is also accepted as a string.
                </span>
              </label>

              {formError ? (
                <Notice tone="error" message={formError} onDismiss={() => setFormError(null)} />
              ) : null}
            </div>

            <StickyActionBar
              dirty={formDirty}
              saving={saveMutation.isPending}
              message={editingKey ? `Editing ${editingKey}` : "New setting"}
              primaryAction={
                <Button
                  variant="primary"
                  onClick={submitForm}
                  loading={saveMutation.isPending}
                >
                  Save
                </Button>
              }
              secondaryAction={
                <Button variant="secondary" onClick={closeForm}>
                  Cancel
                </Button>
              }
            />
          </div>
        ) : null}
      </div>

      <ConfirmDialog
        open={Boolean(confirmDelete)}
        title={`Delete ${confirmDelete?.key ?? ""}?`}
        description={
          <span>
            This will remove the runtime setting{" "}
            <code className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-caption text-white">
              {confirmDelete?.key}
            </code>{" "}
            from{" "}
            <strong>
              {scope.type === "global" ? "global" : `bot:${scope.id}`}
            </strong>{" "}
            scope. Bots will fall back to the next priority value.
          </span>
        }
        confirmPhrase={confirmDelete?.key ?? ""}
        confirmLabel="Delete setting"
        tone="danger"
        working={deleteMutation.isPending}
        onConfirm={() => {
          if (confirmDelete) {
            deleteMutation.mutate(confirmDelete.key, {
              onSuccess: () => setConfirmDelete(null),
            });
          }
        }}
        onCancel={() => setConfirmDelete(null)}
      />
    </>
  );
}
