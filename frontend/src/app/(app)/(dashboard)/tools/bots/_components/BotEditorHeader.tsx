import { Layers, RefreshCw, Save, Trash2 } from "lucide-react";
import { OpsApproverBadge, useOpsApproverGrant } from "@/app/chat/OpsApproverBadge";
import type { BotProfileDetail } from "@/app/tools/api";
import type { PurgeReceipt } from "../_lib/purgePreview";
import { BotPurgePreviewControl } from "./BotPurgePreviewDialog";

/**
 * Inline action card above the bot editor. It scrolls with the page (the
 * original layout); pinning it covered the form on phones. Destructive
 * actions sit in their own group after a divider.
 */
export function BotEditorHeader({
  activeProfile,
  selectedSlug,
  hasChanges,
  onReload,
  confirmDelete,
  onRequestDelete,
  onCancelDelete,
  onDelete,
  deleting,
  onPurged,
  onInspect,
  onSave,
  saving,
}: {
  activeProfile: Pick<BotProfileDetail, "slug" | "name" | "default_model"> | null;
  selectedSlug: string;
  hasChanges: boolean;
  onReload: () => void;
  confirmDelete: boolean;
  onRequestDelete: () => void;
  onCancelDelete: () => void;
  onDelete: () => void;
  deleting: boolean;
  onPurged: (receipt: PurgeReceipt) => void;
  onInspect: () => void;
  onSave: () => void;
  saving: boolean;
}) {
  const opsApprover = useOpsApproverGrant(selectedSlug);
  // Keep the saved configuration distinct from unsaved form edits. While the
  // next profile loads, never attribute the previous bot's model to this bot.
  const selectedProfile = activeProfile?.slug === selectedSlug ? activeProfile : null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/[0.08] bg-white/[0.03] px-3 py-2.5">
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-2.5">
          <h2 className="truncate text-body font-semibold text-white">{selectedProfile?.name || selectedSlug}</h2>
          {hasChanges && <span className="shrink-0 rounded border border-amber-400/30 bg-amber-500/15 px-1.5 py-0.5 text-caption text-amber-200">Unsaved</span>}
        </div>
        <p className="mt-0.5 hidden text-caption text-white/35 @xl:block">Configured model: {selectedProfile?.default_model || "-"}</p>
        {opsApprover.held && (
          <div className="mt-1.5 flex min-w-0">
            <OpsApproverBadge grantedBy={opsApprover.grant?.grantedBy} grantedAt={opsApprover.grant?.grantedAt} />
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={onReload}
          className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-caption font-medium text-white/65 hover:bg-white/10"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Reload
        </button>
        <button
          type="button"
          onClick={onInspect}
          disabled={!selectedSlug}
          title="Inspect the effective config the backend actually resolves for this bot"
          className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-caption font-medium text-white/60 hover:bg-white/10 hover:text-white/80 disabled:opacity-50"
        >
          <Layers className="h-3.5 w-3.5" />
          Inspect
        </button>
        <button
          type="button"
          onClick={onSave}
          disabled={!hasChanges || saving}
          className="selection-highlight inline-flex items-center gap-1.5 rounded-lg border px-3 py-1 text-caption font-medium hover:bg-cyan-400/20 disabled:opacity-50"
        >
          <Save className="h-3.5 w-3.5" />
          {saving ? "Saving..." : "Save"}
        </button>

        <span aria-hidden className="mx-1 hidden h-5 w-px bg-white/10 @xl:block" />

        <div role="group" aria-label="Delete" className="flex flex-wrap items-center gap-1.5">
          {confirmDelete ? (
            <>
              <span className="text-caption text-red-200">Delete profile {selectedSlug}? Associated data is retained.</span>
              <button
                type="button"
                onClick={onDelete}
                disabled={deleting}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-400/35 bg-red-500/20 px-2.5 py-1 text-caption font-medium text-red-200 hover:bg-red-500/30 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {deleting ? "Deleting..." : "Delete profile only"}
              </button>
              <button
                type="button"
                onClick={onCancelDelete}
                className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-caption font-medium text-white/55 hover:bg-white/10"
              >
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onRequestDelete}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-400/20 bg-red-500/10 px-2.5 py-1 text-caption font-medium text-red-300/70 hover:bg-red-500/20 hover:text-red-200"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete profile only
            </button>
          )}
          <BotPurgePreviewControl key={selectedSlug} slug={selectedSlug} onDeleted={onPurged} />
        </div>
      </div>
    </div>
  );
}
