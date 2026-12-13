"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, ChevronRight, Trash2, Wrench, X } from "lucide-react";
import clsx from "clsx";
import type { ReactNode } from "react";

import ImpactNotice from "../_components/ImpactNotice";
import ConfirmDialog from "../_components/ConfirmDialog";
import OrphanManifestSummary from "../../_components/OrphanManifestSummary";
import { parseOrphanPreview, parseOrphanExecution, formatOrphanExecutionNotice, type OrphanCleanupResult } from "@/app/tools/api";
import { Button } from "@/lib/ui";
import { BotSelect } from "@/app/chat/BotSelect";
import { useBots, type BotRecord } from "@/lib/useBots";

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

/* ── Maintenance (TASK-3140: one folded section at the bottom) ──── */

export default function MaintenanceSection() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<{ tone: NoticeTone; message: string } | null>(null);
  const { bots, invalidateBots } = useBots();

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

  return (
    <section aria-label="Maintenance" className="min-w-0 overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--surface-3)]">
      <button
        type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}
        className="flex min-h-11 w-full min-w-0 items-center gap-2.5 px-3 text-left text-white/75 hover:bg-white/[0.03] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan-300 @[28rem]:px-4"
      >
        <ChevronRight aria-hidden="true" className={clsx("h-4 w-4 shrink-0 text-white/40 transition-transform", open && "rotate-90")} />
        <Wrench aria-hidden="true" className="h-4 w-4 shrink-0 text-white/55" />
        <span className="text-body font-semibold">Maintenance</span>
        <span className="min-w-0 truncate text-caption text-white/45">reload bots · clean up old data · purge a bot</span>
      </button>
      {open ? (
        <div className="space-y-3 border-t border-white/[0.08] p-3 @[28rem]:p-4">
          {notice ? <Notice tone={notice.tone} message={notice.message} onDismiss={() => setNotice(null)} /> : null}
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
        </div>
      ) : null}
    </section>
  );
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
        "rounded-2xl border bg-[var(--surface-3)] p-4 @[28rem]:p-5",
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
        <div className="flex flex-col gap-2 @[28rem]:flex-row">
          <Button
            variant="secondary"
            size="lg"
            onClick={onPreview}
            disabled={previewing || cleaning}
            loading={previewing}
            className="w-full @[28rem]:w-auto"
          >
            Preview (dry run)
          </Button>
          <Button
            variant="danger"
            size="lg"
            onClick={() => setConfirmOpen(true)}
            disabled={previewing || cleaning || !preview || preview.manifest.counts.proposed === 0}
            loading={cleaning}
            className="w-full @[28rem]:w-auto"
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
        <div className="flex flex-col gap-3 @[28rem]:flex-row @[28rem]:items-end">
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
            className="@[28rem]:shrink-0"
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
