"use client";

import { useMemo, useState } from "react";
import { useIsFetching, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  Boxes,
  Check,
  Cpu,
  HardDrive,
  Loader2,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import clsx from "clsx";
import type { ReactNode } from "react";

import SectionHeader from "../_components/SectionHeader";
import ImpactNotice from "../_components/ImpactNotice";
import ConfirmDialog from "../_components/ConfirmDialog";
import OrphanManifestSummary from "../../_components/OrphanManifestSummary";
import { parseOrphanPreview, parseOrphanExecution, formatOrphanExecutionNotice, type OrphanCleanupResult } from "@/app/tools/api";
import { Button } from "@/lib/ui";
import { BotSelect } from "@/app/chat/BotSelect";
import { useBots, type BotRecord } from "@/lib/useBots";
import HealthSection from "./health/HealthSection";
import { GoogleSignInSettings } from "./GoogleSignInSettings";
import { HEALTH_QUERY_KEY } from "./health/api";
import { formatDuration } from "../../_lib/dates";
import { fetchJson } from "../../_lib/fetchJson";
import { useLiveRefresh } from "@/app/notifications/liveRefresh";
import { HEALTH_CHANGED_WINDOW_EVENT } from "@/lib/systemHealthApi";

/* ── Types (mirroring llm-bawt SystemStatus) ────────────────────── */

interface BotSummary {
  slug: string;
  name?: string;
  is_default?: boolean;
}

interface SystemStatus {
  config?: {
    version?: string;
    mode?: string;
    environment?: string;
    bot_name?: string;
    bot_slug?: string;
    model_alias?: string | null;
    model_source?: string | null;
    all_bots?: BotSummary[];
    models_defined?: number;
    models_service?: number | null;
    scheduler_enabled?: boolean;
    scheduler_interval?: number;
    ha_mcp_enabled?: boolean;
    [k: string]: unknown;
  };
  service?: {
    available?: boolean;
    healthy?: boolean;
    uptime_seconds?: number | null;
    current_model?: string | null;
    default_model?: string | null;
    default_bot?: string | null;
    tasks_processed?: number;
    tasks_pending?: number;
  };
  mcp?: {
    mode?: string;
    status?: string;
    url?: string | null;
    http_status?: number | null;
  };
  model?: {
    alias?: string;
    type?: string;
    max_tokens?: number;
    context_window?: number | null;
    gpu_name?: string | null;
    vram_total_gb?: number | null;
    vram_free_gb?: number | null;
  } | null;
  memory?: {
    postgres_connected?: boolean;
    postgres_host?: string | null;
    postgres_error?: string | null;
    messages_count?: number;
    memories_count?: number;
    pgvector_available?: boolean;
    embeddings_available?: boolean;
  };
  dependencies?: {
    cuda_version?: string | null;
    llama_cpp_available?: boolean;
    llama_cpp_gpu?: boolean | null;
    hf_hub_available?: boolean;
    torch_available?: boolean;
    openai_key_set?: boolean;
    embeddings_available?: boolean;
    search_provider?: string | null;
  };
  [k: string]: unknown;
}

/* ── Notice ─────────────────────────────────────────────────────── */

type NoticeTone = "success" | "error";

function Notice({
  tone,
  message,
  onDismiss,
}: {
  tone: NoticeTone;
  message: string;
  onDismiss?: () => void;
}) {
  const cls =
    tone === "success"
      ? "border-emerald-300/20 bg-emerald-400/10 text-emerald-200"
      : "border-red-300/20 bg-red-400/10 text-red-200";
  return (
    <div className={`flex items-center gap-2 rounded-xl border px-3 py-1.5 text-caption ${cls}`}>
      {tone === "success" ? (
        <Check className="h-3 w-3 shrink-0" />
      ) : (
        <X className="h-3 w-3 shrink-0" />
      )}
      <span className="flex-1">{message}</span>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          className="ml-auto shrink-0 opacity-60 hover:opacity-100"
          aria-label="Dismiss"
        >
          <X className="h-3 w-3" />
        </button>
      ) : null}
    </div>
  );
}

/* ── Status chip ────────────────────────────────────────────────── */

type ChipTone = "ok" | "warn" | "error" | "muted";

const CHIP_DOT_CLASSES: Record<ChipTone, string> = {
  ok: "bg-emerald-400",
  warn: "bg-amber-400",
  error: "bg-red-400",
  muted: "bg-white/30",
};

function StatusChip({
  icon,
  label,
  value,
  tone,
}: {
  icon: ReactNode;
  label: string;
  value: ReactNode;
  tone: ChipTone;
}) {
  return (
    <div className="flex items-start gap-3 rounded-2xl border border-[var(--border-default)] bg-[var(--surface-3)] p-3 sm:p-4">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-white/70">
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="text-caption uppercase tracking-wider text-[var(--text-muted)]">
            {label}
          </span>
          <span
            role="img"
            aria-label={`${label} status: ${tone}`}
            className={clsx("inline-block h-2 w-2 rounded-full", CHIP_DOT_CLASSES[tone])}
          />
        </div>
        <div className="mt-0.5 break-words text-body font-medium text-[var(--text-primary)]">
          {value}
        </div>
      </div>
    </div>
  );
}

/* ── Fetcher ────────────────────────────────────────────────────── */

async function postJson<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(text || `${url} failed (${res.status})`);
  }
  return (await res.json()) as T;
}

/* ── Page ───────────────────────────────────────────────────────── */

export default function SystemSettingsPage() {
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState<{ tone: NoticeTone; message: string } | null>(null);
  const { bots, invalidateBots } = useBots();

  const statusQuery = useQuery<SystemStatus>({
    queryKey: ["settings-system", "status"],
    queryFn: () => fetchJson<SystemStatus>("/api/llm/status"),
    staleTime: 15_000,
  });
  // No timer (TASK-1184): service status moves with a restart (app:resync)
  // or a health verdict change; the actions below invalidate it themselves.
  useLiveRefresh(() => { void queryClient.invalidateQueries({ queryKey: ["settings-system", "status"] }); }, {
    windowEvents: [HEALTH_CHANGED_WINDOW_EVENT],
  });

  /* Mutations */
  const reloadBotsMutation = useMutation({
    mutationFn: () => postJson<{ ok?: boolean; reloaded?: number }>("/api/llm/admin/reload-bots"),
    onSuccess: () => {
      setNotice({ tone: "success", message: "Bots reloaded." });
      void queryClient.invalidateQueries({ queryKey: ["settings-system"] });
      void invalidateBots();
    },
    onError: (err) =>
      setNotice({
        tone: "error",
        message: err instanceof Error ? err.message : "Reload failed.",
      }),
  });

  const [orphanPreview, setOrphanPreview] = useState<OrphanCleanupResult | null>(null);
  const cleanupMutation = useMutation({
    mutationFn: ({ dryRun, digest }: { dryRun: boolean; digest?: string }) =>
      postJson<unknown>(
        `/api/llm/bots/cleanup-orphans?dry_run=${dryRun}` +
          (digest ? `&manifest_digest=${encodeURIComponent(digest)}` : "")
      ),
  });

  const purgeMutation = useMutation({
    mutationFn: (slug: string) =>
      postJson<Record<string, unknown>>(`/api/llm/bots/${encodeURIComponent(slug)}/purge-data`),
  });

  const regenerateMutation = useMutation({
    mutationFn: (slug: string) =>
      postJson<Record<string, unknown>>(
        `/api/chat/memory/regenerate-embeddings?bot_id=${encodeURIComponent(slug)}`
      ),
  });

  const status = statusQuery.data;
  const healthFetching = useIsFetching({ queryKey: HEALTH_QUERY_KEY }) > 0;
  const refreshing = statusQuery.isFetching || healthFetching;

  /* Derive chips from status */
  const chips = useMemo(() => buildChips(status), [status]);

  return (
    <>
      <SectionHeader
        title="System"
        description="Monitors, llm-bawt details, and admin actions."
        rightSlot={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              void statusQuery.refetch();
              void queryClient.invalidateQueries({ queryKey: HEALTH_QUERY_KEY });
            }}
            disabled={refreshing}
            aria-label="Refresh status"
          >
            {refreshing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            <span>Refresh</span>
          </Button>
        }
      />

      <div className="space-y-6">
        {notice ? (
          <Notice
            tone={notice.tone}
            message={notice.message}
            onDismiss={() => setNotice(null)}
          />
        ) : null}

        <HealthSection />
        <GoogleSignInSettings />

        {/* llm-bawt details (liveness lives in HealthSection — no duplicate up/down chips here) */}
        <section aria-labelledby="details-heading" className="space-y-3">
          <h2 id="details-heading" className="text-body font-semibold text-[var(--text-primary)]">
            llm-bawt details
          </h2>

          {statusQuery.isLoading ? (
            <div className="flex items-center gap-2 rounded-2xl border border-[var(--border-default)] bg-[var(--surface-3)] p-4 text-caption text-[var(--text-secondary)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Loading status…
            </div>
          ) : statusQuery.isError ? (
            <div className="rounded-2xl border border-red-400/30 bg-red-500/10 p-4 text-caption text-red-200">
              Failed to load status:{" "}
              {statusQuery.error instanceof Error ? statusQuery.error.message : "Unknown"}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
              {chips.map((c) => (
                <StatusChip key={c.label} {...c} />
              ))}
            </div>
          )}

          {status ? (
            <details className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-3)]">
              <summary className="cursor-pointer list-none px-4 py-3 text-caption font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                Raw status JSON
              </summary>
              <pre className="max-h-[60vh] overflow-auto border-t border-[var(--border-default)]/60 px-4 py-3 text-caption leading-relaxed text-[var(--text-secondary)]">
{JSON.stringify(status, null, 2)}
              </pre>
            </details>
          ) : null}
        </section>

        {/* Admin actions */}
        <section aria-labelledby="admin-heading" className="space-y-3">
          <h2 id="admin-heading" className="text-body font-semibold text-[var(--text-primary)]">
            Admin actions
          </h2>

          <ImpactNotice tone="warn">
            These actions are operational. Some are destructive — read carefully and use the
            confirmation prompt.
          </ImpactNotice>

          <ReloadBotsCard
            onReload={() => reloadBotsMutation.mutate()}
            working={reloadBotsMutation.isPending}
          />

          <CleanupOrphansCard
            previewing={cleanupMutation.isPending && cleanupMutation.variables?.dryRun === true}
            cleaning={cleanupMutation.isPending && cleanupMutation.variables?.dryRun === false}
            preview={orphanPreview}
            error={cleanupMutation.isError ? cleanupMutation.error : null}
            onPreview={async () => {
              setOrphanPreview(null);
              try {
                const res = parseOrphanPreview(await cleanupMutation.mutateAsync({ dryRun: true }));
                setOrphanPreview(res);
                setNotice({ tone: "success", message: `Preview: ${res.manifest.counts.proposed} partitions proposed, ${res.manifest.counts.nonempty} nonempty.` });
              } catch (err) {
                setNotice({ tone: "error", message: err instanceof Error ? err.message : "Preview failed." });
              }
            }}
            onCleanup={async () => {
              if (!orphanPreview || orphanPreview.manifest.counts.proposed === 0) return;
              try {
                const current = parseOrphanPreview(await cleanupMutation.mutateAsync({ dryRun: true }));
                if (current.manifest.sha256 !== orphanPreview.manifest.sha256) {
                  throw new Error("Cleanup preview changed; inspect and confirm again.");
                }
                const res = parseOrphanExecution(await cleanupMutation.mutateAsync({
                  dryRun: false, digest: current.manifest.sha256,
                }));
                setOrphanPreview(null);
                setNotice(formatOrphanExecutionNotice(res));
              } catch (err) {
                setOrphanPreview(null);
                setNotice({ tone: "error", message: `${err instanceof Error ? err.message : "Cleanup failed."} If execution was sent, inspect the server journal before retrying.` });
              }
            }}
          />

          <PurgeBotCard
            bots={bots}
            working={purgeMutation.isPending}
            onPurge={async (slug) => {
              try {
                const res = await purgeMutation.mutateAsync(slug);
                const counts = Object.entries(res)
                  .filter(([, v]) => typeof v === "number")
                  .map(([k, v]) => `${k}: ${v as number}`)
                  .join(", ");
                setNotice({
                  tone: "success",
                  message: `Purged ${slug}.${counts ? ` ${counts}` : ""}`,
                });
                void queryClient.invalidateQueries({ queryKey: ["settings-system"] });
              } catch (err) {
                setNotice({
                  tone: "error",
                  message: err instanceof Error ? err.message : "Purge failed.",
                });
              }
            }}
          />

          <RegenerateEmbeddingsCard
            bots={bots}
            working={regenerateMutation.isPending}
            onRegenerate={async (slug) => {
              try {
                await regenerateMutation.mutateAsync(slug);
                setNotice({
                  tone: "success",
                  message: `Regenerated embeddings for ${slug}.`,
                });
              } catch (err) {
                setNotice({
                  tone: "error",
                  message:
                    err instanceof Error ? err.message : "Regenerate embeddings failed.",
                });
              }
            }}
          />
        </section>
      </div>
    </>
  );
}

/* ── Chip builder ───────────────────────────────────────────────── */

function buildChips(status: SystemStatus | undefined): Array<{
  icon: ReactNode;
  label: string;
  value: ReactNode;
  tone: ChipTone;
}> {
  if (!status) return [];

  const svc = status.service;
  const mem = status.memory;
  const cfg = status.config;
  const model = status.model;
  const mcp = status.mcp;
  const deps = status.dependencies;

  const chips: Array<{
    icon: ReactNode;
    label: string;
    value: ReactNode;
    tone: ChipTone;
  }> = [];

  // Uptime
  if (svc?.uptime_seconds != null) {
    chips.push({
      icon: <Activity className="h-4 w-4" />,
      label: "Uptime",
      value: formatDuration(svc.uptime_seconds),
      tone: "ok",
    });
  }

  // Active model
  chips.push({
    icon: <Cpu className="h-4 w-4" />,
    label: "Active model",
    value: (
      <span className="block">
        <span className="block">{model?.alias ?? svc?.current_model ?? cfg?.model_alias ?? "—"}</span>
        {model?.type ? (
          <span className="block text-caption uppercase tracking-wider text-[var(--text-muted)]">
            {model.type}
            {model.context_window ? ` • ${model.context_window.toLocaleString()} ctx` : ""}
          </span>
        ) : null}
      </span>
    ),
    tone: model?.alias ? "ok" : "muted",
  });

  // Memory store
  chips.push({
    icon: <HardDrive className="h-4 w-4" />,
    label: "Memory store",
    value: (
      <span className="block">
        <span className="block">
          {mem?.memories_count?.toLocaleString() ?? 0} memories,{" "}
          {mem?.messages_count?.toLocaleString() ?? 0} msgs
        </span>
        <span className="block text-caption uppercase tracking-wider text-[var(--text-muted)]">
          pgvector {mem?.pgvector_available ? "ok" : "off"} · embeddings{" "}
          {mem?.embeddings_available ? "ok" : "off"}
        </span>
      </span>
    ),
    tone:
      mem?.pgvector_available && mem.embeddings_available
        ? "ok"
        : mem?.postgres_connected
        ? "warn"
        : "error",
  });

  // Bots
  chips.push({
    icon: <Boxes className="h-4 w-4" />,
    label: "Bots",
    value: `${cfg?.all_bots?.length ?? 0} configured`,
    tone: (cfg?.all_bots?.length ?? 0) > 0 ? "ok" : "muted",
  });

  // MCP
  chips.push({
    icon: <Zap className="h-4 w-4" />,
    label: "MCP",
    value: `${mcp?.mode ?? "—"} · ${mcp?.status ?? "?"}`,
    tone: mcp?.status === "up" ? "ok" : mcp?.status === "down" ? "warn" : "muted",
  });

  // Scheduler
  chips.push({
    icon: <Sparkles className="h-4 w-4" />,
    label: "Scheduler",
    value: cfg?.scheduler_enabled
      ? `Every ${cfg.scheduler_interval ?? "?"}s`
      : "Disabled",
    tone: cfg?.scheduler_enabled ? "ok" : "muted",
  });

  // Dependencies
  if (deps) {
    const depBits: string[] = [];
    if (deps.cuda_version) depBits.push(`CUDA ${deps.cuda_version}`);
    if (deps.llama_cpp_available)
      depBits.push(`llama.cpp${deps.llama_cpp_gpu ? " (gpu)" : ""}`);
    if (deps.openai_key_set) depBits.push("OpenAI");
    if (deps.search_provider) depBits.push(deps.search_provider);
    if (depBits.length) {
      chips.push({
        icon: <Sparkles className="h-4 w-4" />,
        label: "Dependencies",
        value: depBits.join(" · "),
        tone: "ok",
      });
    }
  }

  return chips;
}

/* ── Card primitive ─────────────────────────────────────────────── */

function AdminCard({
  title,
  description,
  children,
  tone = "default",
}: {
  title: string;
  description: ReactNode;
  children: ReactNode;
  tone?: "default" | "danger";
}) {
  return (
    <div
      className={clsx(
        "rounded-2xl border bg-[var(--surface-3)] p-4 sm:p-5",
        tone === "danger" ? "border-red-400/20" : "border-[var(--border-default)]"
      )}
    >
      <div className="mb-3">
        <h3
          className={clsx(
            "text-body font-semibold",
            tone === "danger" ? "text-red-200" : "text-[var(--text-primary)]"
          )}
        >
          {title}
        </h3>
        <p className="mt-0.5 text-caption text-[var(--text-secondary)]">{description}</p>
      </div>
      {children}
    </div>
  );
}

/* ── Reload bots ────────────────────────────────────────────────── */

function ReloadBotsCard({
  onReload,
  working,
}: {
  onReload: () => void;
  working: boolean;
}) {
  return (
    <AdminCard
      title="Reload bot registry"
      description="Re-read bot definitions from YAML + DB. Invalidates cached service instances. Safe to run anytime."
    >
      <Button variant="primary" size="lg" onClick={onReload} disabled={working} loading={working}>
        Reload now
      </Button>
    </AdminCard>
  );
}

/* ── Cleanup orphans ────────────────────────────────────────────── */

function CleanupOrphansCard({
  previewing,
  cleaning,
  preview,
  error,
  onPreview,
  onCleanup,
}: {
  previewing: boolean;
  cleaning: boolean;
  preview: OrphanCleanupResult | null;
  error: unknown;
  onPreview: () => void;
  onCleanup: () => void;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);

  return (
    <>
      <AdminCard
        title="Clean up orphan partitions"
        description="Preview partition bounds and exact row counts before dropping unregistered children."
      >
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button
            variant="secondary"
            size="lg"
            onClick={onPreview}
            disabled={previewing || cleaning}
            loading={previewing}
            className="w-full sm:w-auto"
          >
            Preview (dry run)
          </Button>
          <Button
            variant="danger"
            size="lg"
            onClick={() => setConfirmOpen(true)}
            disabled={previewing || cleaning || !preview || preview.manifest.counts.proposed === 0}
            loading={cleaning}
            className="w-full sm:w-auto"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Drop {preview?.manifest.counts.proposed ?? 0} partitions
          </Button>
        </div>

        {preview && <OrphanManifestSummary preview={preview} />}

        {error ? (
          <div className="mt-3 rounded-lg border border-red-400/30 bg-red-500/10 px-2.5 py-1.5 text-caption text-red-200">
            <AlertTriangle className="mr-1 inline h-3 w-3" />
            {error instanceof Error ? error.message : String(error)}
          </div>
        ) : null}
      </AdminCard>

      <ConfirmDialog
        open={confirmOpen}
        title="Drop orphan partitions"
        description={
          <div className="space-y-2">
            <p>Drop {preview?.manifest.counts.proposed ?? 0} partitions; {preview?.manifest.counts.nonempty ?? 0} nonempty children will be truncated first. Verify a full backup before the operational run.</p>
            <p className="break-all font-mono text-caption">Digest: {preview?.manifest.sha256}</p>
          </div>
        }
        confirmPhrase="cleanup"
        confirmLabel="Drop partitions"
        tone="danger"
        working={cleaning}
        onConfirm={() => {
          setConfirmOpen(false);
          onCleanup();
        }}
        onCancel={() => setConfirmOpen(false)}
      />
    </>
  );
}

/* ── Purge bot data ─────────────────────────────────────────────── */

function PurgeBotCard({
  bots,
  working,
  onPurge,
}: {
  bots: BotRecord[];
  working: boolean;
  onPurge: (slug: string) => Promise<void> | void;
}) {
  const [slug, setSlug] = useState<string>("");
  const [confirmOpen, setConfirmOpen] = useState(false);

  return (
    <>
      <AdminCard
        tone="danger"
        title="Purge bot data"
        description="Delete all messages, memories, settings, jobs, and profile attributes for a specific bot. The bot definition is preserved."
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1">
            <label className="mb-1.5 block text-caption uppercase tracking-wider text-[var(--text-muted)]">
              Bot
            </label>
            <BotSelect
              bots={bots}
              value={slug}
              onChange={setSlug}
              placeholder="Select a bot…"
              ariaLabel="Bot"
              groupByKind
              size="md"
              className="min-h-10 w-full justify-between"
            />
          </div>
          <Button
            variant="danger"
            size="lg"
            disabled={!slug || working}
            loading={working}
            onClick={() => setConfirmOpen(true)}
            className="sm:shrink-0"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Purge…
          </Button>
        </div>
      </AdminCard>

      <ConfirmDialog
        open={confirmOpen}
        title={`Purge data for "${slug}"`}
        description={
          <p>
            This deletes all messages, memories, settings, jobs, and profile attributes for{" "}
            <code className="rounded bg-white/10 px-1 py-0.5 font-mono text-caption text-white">
              {slug}
            </code>
            . The bot definition itself is preserved. This cannot be undone.
          </p>
        }
        confirmPhrase={slug}
        confirmLabel="Purge data"
        tone="danger"
        working={working}
        onConfirm={async () => {
          setConfirmOpen(false);
          await onPurge(slug);
        }}
        onCancel={() => setConfirmOpen(false)}
      />
    </>
  );
}

/* ── Regenerate embeddings ──────────────────────────────────────── */

function RegenerateEmbeddingsCard({
  bots,
  working,
  onRegenerate,
}: {
  bots: BotRecord[];
  working: boolean;
  onRegenerate: (slug: string) => Promise<void> | void;
}) {
  const [slug, setSlug] = useState<string>("");
  const [confirmOpen, setConfirmOpen] = useState(false);

  return (
    <>
      <AdminCard
        title="Regenerate embeddings"
        description="Recompute vector embeddings for a bot's memories. Useful after switching embedding models. Long-running."
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1">
            <label className="mb-1.5 block text-caption uppercase tracking-wider text-[var(--text-muted)]">
              Bot
            </label>
            <BotSelect
              bots={bots}
              value={slug}
              onChange={setSlug}
              placeholder="Select a bot…"
              ariaLabel="Bot"
              groupByKind
              size="md"
              className="min-h-10 w-full justify-between"
            />
          </div>
          <Button
            variant="primary"
            size="lg"
            disabled={!slug || working}
            loading={working}
            onClick={() => setConfirmOpen(true)}
            className="sm:shrink-0"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Regenerate
          </Button>
        </div>
      </AdminCard>

      <ConfirmDialog
        open={confirmOpen}
        title={`Regenerate embeddings for "${slug}"`}
        description={
          <p>
            This recomputes embeddings for every memory belonging to{" "}
            <code className="rounded bg-white/10 px-1 py-0.5 font-mono text-caption text-white">
              {slug}
            </code>
            . It may take a while depending on memory volume.
          </p>
        }
        confirmPhrase={slug}
        confirmLabel="Regenerate"
        tone="warn"
        working={working}
        onConfirm={async () => {
          setConfirmOpen(false);
          await onRegenerate(slug);
        }}
        onCancel={() => setConfirmOpen(false)}
      />
    </>
  );
}
