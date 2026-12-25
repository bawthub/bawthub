"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Trash2, Wrench } from "lucide-react";
import clsx from "clsx";
import type { ReactNode } from "react";

import ImpactNotice from "../_components/ImpactNotice";
import ConfirmDialog from "../_components/ConfirmDialog";
import OrphanManifestSummary from "../../_components/OrphanManifestSummary";
import { BotPurgePreviewDialog } from "../../bots/_components/BotPurgePreviewDialog";
import type { PurgeReceipt } from "../../bots/_lib/purgePreview";
import { useOrphanCleanup, type OrphanCleanup } from "../../bots/_lib/useOrphanCleanup";
import { requestJson } from "@/app/tools/api";
import { notify } from "@/app/notifications";
import { notifyRequestFailure } from "@/app/notifications/notifyRequestFailure";
import { Button } from "@/lib/ui";
import { BotSelect } from "@/app/chat/BotSelect";
import { useBots, type BotRecord } from "@/lib/useBots";

/* ── Maintenance (TASK-3140: one folded section at the bottom) ──── */

export default function MaintenanceSection() {
  const [open, setOpen] = useState(false);
  const { bots, invalidateBots } = useBots();
  const queryClient = useQueryClient();
  const orphans = useOrphanCleanup();

  const reloadBotsMutation = useMutation({
    mutationFn: () => requestJson<{ ok?: boolean; reloaded?: number }>("/api/chat/proxy/v1/admin/reload-bots", { method: "POST" }),
    onSuccess: () => {
      notify.success("Bots reloaded.");
      void queryClient.invalidateQueries({ queryKey: ["settings-system"] });
      void invalidateBots();
    },
    onError: (err) => notifyRequestFailure(err, "Reload failed."),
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
          <ImpactNotice tone="warn">
            These actions are operational. Some are destructive — read carefully and use the
            confirmation prompt.
          </ImpactNotice>

          <ReloadBotsCard
            onReload={() => reloadBotsMutation.mutate()}
            working={reloadBotsMutation.isPending}
          />

          <CleanupOrphansCard cleanup={orphans} />

          <PurgeBotCard
            bots={bots}
            onPurged={(receipt) => {
              const rows = Object.values(receipt.deleted_rows).reduce((sum, n) => sum + n, 0);
              notify.success(`Purged ${rows.toLocaleString()} data rows for ${receipt.slug}. The bot was kept.`);
              void queryClient.invalidateQueries({ queryKey: ["settings-system"] });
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

function CleanupOrphansCard({ cleanup }: { cleanup: OrphanCleanup }) {
  const { preview, previewing, cleaning, scan, clean } = cleanup;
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
            onClick={() => void scan()}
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
          void clean();
        }}
        onCancel={() => setConfirmOpen(false)}
      />
    </>
  );
}

/* ── Purge bot data ─────────────────────────────────────────────── */

function PurgeBotCard({ bots, onPurged }: { bots: BotRecord[]; onPurged: (receipt: PurgeReceipt) => void }) {
  const [slug, setSlug] = useState<string>("");
  const [previewOpen, setPreviewOpen] = useState(false);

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
            disabled={!slug}
            onClick={() => setPreviewOpen(true)}
            className="@[28rem]:shrink-0"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Purge…
          </Button>
        </div>
      </AdminCard>

      {previewOpen ? (
        <BotPurgePreviewDialog slug={slug} scope="purge_data" onClose={() => setPreviewOpen(false)} onDone={onPurged} />
      ) : null}
    </>
  );
}
