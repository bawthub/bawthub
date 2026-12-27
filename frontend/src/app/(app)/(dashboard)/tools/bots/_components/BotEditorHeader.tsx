import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Layers, MoreHorizontal, RefreshCw, Trash2 } from "lucide-react";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import { OpsApproverBadge, useOpsApproverGrant } from "@/app/chat/OpsApproverBadge";
import type { BotProfileDetail } from "@/app/tools/api";
import { bubbleStyle, derivePalette, getBubbleShapeClass, type BotColorPalette } from "@/lib/botColorUtils";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import type { PurgeReceipt } from "../_lib/purgePreview";
import { BotPurgePreviewDialog } from "./BotPurgePreviewDialog";

type HeaderProfile = Pick<BotProfileDetail, "slug" | "name" | "default_model"> & Partial<Pick<BotProfileDetail, "description" | "color" | "avatar">>;

const item = "flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-body hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50";

/** The ⋯ menu's actions (TASK-3231). Exported so tests can render them closed-menu-free. */
export function BotEditorMenuItems({ selectedSlug, onInspect, onReload, onRequestDelete, onRequestPurge, close, readOnly = false }: {
  selectedSlug: string;
  /** Someone who isn't an admin can't delete a bot. */
  readOnly?: boolean;
  onInspect: () => void;
  onReload: () => void;
  onRequestDelete: () => void;
  onRequestPurge: () => void;
  close: () => void;
}) {
  const run = (action: () => void) => () => { close(); action(); };
  return (
    <>
      <button type="button" role="menuitem" className={`${item} text-white/85`} disabled={!selectedSlug} onClick={run(onInspect)}
        title="The configuration the backend actually resolves for this bot">
        <Layers className="h-4 w-4" />Show final setup
      </button>
      <button type="button" role="menuitem" className={`${item} text-white/85`} onClick={run(onReload)}>
        <RefreshCw className="h-4 w-4" />Reload
      </button>
      {!readOnly && <>
        <div role="separator" className="my-1 h-px bg-white/10" />
        <button type="button" role="menuitem" className={`${item} text-red-200`} onClick={run(onRequestDelete)}>
          <Trash2 className="h-4 w-4" />Delete profile only
        </button>
        <button type="button" role="menuitem" className={`${item} text-red-200`} disabled={!selectedSlug} onClick={run(onRequestPurge)}>
          <Trash2 className="h-4 w-4" />Delete and purge data…
        </button>
      </>}
    </>
  );
}

/**
 * Compact bot header: who the bot is at a glance, with every page action in
 * one ⋯ menu. It scrolls with the page (pinning covered the form on phones).
 * Saving is the page's save bar (TASK-3230). With `tags` (the Context tab) it is
 * one line on a wide pane; the tags take their own row on a narrow one.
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
  resolvePalette,
  tags,
  action,
  readOnly,
}: {
  readOnly?: boolean;
  activeProfile: HeaderProfile | null;
  /** Resolves a saved colour (hex or preset name) to the chat palette. */
  resolvePalette?: (color: string | null | undefined) => BotColorPalette | null;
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
  /** `BotEditorTags`: lays itself out as items of this row. */
  tags?: ReactNode;
  /** The view's own button, beside the menu. */
  action?: ReactNode;
}) {
  const opsApprover = useOpsApproverGrant(selectedSlug);
  const [menuOpen, setMenuOpen] = useState(false);
  const [purgeSlug, setPurgeSlug] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // Keep the saved configuration distinct from unsaved form edits. While the
  // next profile loads, never attribute the previous bot's model to this bot.
  const selectedProfile = activeProfile?.slug === selectedSlug ? activeProfile : null;
  const name = selectedProfile?.name || selectedSlug;
  const palette = useMemo(() => {
    if (!selectedProfile) return null;
    if (resolvePalette) return resolvePalette(selectedProfile.color);
    const color = selectedProfile.color?.trim();
    return color && /^#[0-9a-f]{6}$/i.test(color) ? derivePalette(color) : null;
  }, [selectedProfile, resolvePalette]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [menuOpen]);
  useOverlayEscape(menuOpen, () => setMenuOpen(false));

  return (
    <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] px-3 py-2.5">
      <div className={`flex min-w-0 items-center gap-3 ${tags ? "flex-wrap gap-y-1.5" : ""}`}>
        <BotAvatar avatar={selectedProfile?.avatar} palette={palette} size="row" />
        <div className={`min-w-0 flex-1 ${tags ? "@[900px]:flex @[900px]:max-w-[45%] @[900px]:flex-none @[900px]:items-center @[900px]:gap-3" : ""}`}>
          <div className="flex min-w-0 items-center gap-2.5">
            <h2 className="truncate text-body font-semibold text-white">{name}</h2>
            {hasChanges && <span className="shrink-0 rounded border border-amber-400/30 bg-amber-500/15 px-1.5 py-0.5 text-caption text-amber-200">Unsaved</span>}
          </div>
          <p title={tags ? selectedProfile?.default_model ?? undefined : undefined}
            className={`mt-0.5 truncate text-caption ${tags ? "text-white/65 @[900px]:mt-0" : "text-white/45"}`}>
            <span className={tags ? "sr-only" : undefined}>Configured model: </span>{selectedProfile?.default_model || "-"}</p>
          {!tags && selectedProfile?.description && (
            <div className="mt-0.5 hidden truncate text-caption text-white/55 @3xl:block">{selectedProfile.description}</div>
          )}
        </div>
        {tags}
        {palette && (
          <span className={`hidden max-w-[16rem] shrink truncate px-3 py-1 text-caption font-medium text-white ${tags ? "@[900px]:block" : "@3xl:block"} ${getBubbleShapeClass(false)}`}
            style={bubbleStyle(palette, false)}>
            Hi, I&apos;m {name}.
          </span>
        )}
        {action}
        <div ref={menuRef} className="relative shrink-0">
          <button
            type="button"
            aria-label="Bot actions"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
            className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-white/70 hover:bg-white/10 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300"
          >
            <MoreHorizontal className="h-5 w-5" />
          </button>
          {menuOpen && (
            <div role="menu" aria-label="Bot actions" className="absolute right-0 top-full z-30 mt-1 w-60 rounded-xl border border-white/10 bg-slate-950/95 p-1 shadow-xl backdrop-blur">
              <BotEditorMenuItems
                readOnly={readOnly} selectedSlug={selectedSlug} onInspect={onInspect} onReload={onReload}
                onRequestDelete={onRequestDelete} onRequestPurge={() => setPurgeSlug(selectedSlug)}
                close={() => setMenuOpen(false)}
              />
            </div>
          )}
        </div>
      </div>
      {opsApprover.held && (
        <div className="mt-1.5 flex min-w-0">
          <OpsApproverBadge grantedBy={opsApprover.grant?.grantedBy} grantedAt={opsApprover.grant?.grantedAt} />
        </div>
      )}
      {confirmDelete && (
        <div role="group" aria-label="Delete" className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-white/10 pt-2">
          <span className="text-caption text-red-200">Delete profile {selectedSlug}? Associated data is retained.</span>
          <button
            type="button"
            onClick={onDelete}
            disabled={deleting}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-red-400/35 bg-red-500/20 px-3 py-1 text-caption font-medium text-red-200 hover:bg-red-500/30 disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {deleting ? "Deleting..." : "Delete profile only"}
          </button>
          <button
            type="button"
            onClick={onCancelDelete}
            className="min-h-11 rounded-lg border border-white/10 bg-white/5 px-3 py-1 text-caption font-medium text-white/55 hover:bg-white/10"
          >
            Cancel
          </button>
        </div>
      )}
      {/* Keyed by slug: switching bots unmounts an open preview and aborts it. */}
      {purgeSlug && purgeSlug === selectedSlug && (
        <BotPurgePreviewDialog key={purgeSlug} slug={purgeSlug} onClose={() => setPurgeSlug(null)} onDone={onPurged} />
      )}
    </div>
  );
}
