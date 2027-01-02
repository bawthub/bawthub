import { useState } from "react";
import { X } from "lucide-react";
import type { BotTag } from "@/app/tools/api";
import {
  assignableBots, botSettingsHref, confirmCopy, needsConfirm, protectsRetainedData, RETAINED_PRIVACY_NOTE,
} from "@/app/tools/botTagAssignment";
import { splitRetired } from "./builtinTagCopy";
import { BotChip } from "@/lib/bots/BotChip";
import { BotSelect } from "@/lib/bots/BotSelect";
import { useBotColors } from "@/lib/bots/useBotColors";
import Link from "@/lib/AppLink";
import { botChipStyle, getPalette } from "@/lib/botColorUtils";
import type { BotRecord } from "@/lib/useBots";
import { Button } from "@/lib/ui";

type Pending = { bot: string; on: boolean };

/**
 * "Used by" for one catalog tag (TASK-1398). Each bot links to its settings and
 * can be removed; "Add bot" assigns the tag to a bot that lacks it. Both write
 * through the bot editor's mutation (onAssign). Behaviour tags change who can
 * see or reach a bot, so they confirm inline first. A profile-less assignment
 * (BOT_TAGS.md §6) has no editor and is removed through onRemoveOrphan.
 */
export function TagUsedBy({
  tag,
  bots,
  allBots,
  busy,
  readOnly = false,
  onAssign,
  onRemoveOrphan,
}: {
  /** Just the bots, for someone who isn't an admin. */
  readOnly?: boolean;
  tag: BotTag;
  bots: Map<string, BotRecord>;
  allBots: BotRecord[];
  busy: boolean;
  onAssign: (bot: string, on: boolean) => void;
  onRemoveOrphan: (bot: string) => void;
}) {
  const colorMap = useBotColors();
  const [pending, setPending] = useState<Pending | null>(null);
  const [confirmingOrphan, setConfirmingOrphan] = useState<string | null>(null);
  const [showRetired, setShowRetired] = useState(false);
  const uses = tag.used_by;
  const { live, retired } = splitRetired(uses);
  const protects = protectsRetainedData(tag.slug);
  const candidates = readOnly ? [] : assignableBots(allBots, uses);
  const nameOf = (slug: string) => bots.get(slug)?.name ?? slug;

  const request = (bot: string, on: boolean) => {
    if (needsConfirm(tag)) setPending({ bot, on });
    else onAssign(bot, on);
  };

  return (
    <div className="space-y-2">
      {/* A fixed grid of equal cells (TASK-3236): chips line up across rows and tags, "Add bot" is the last cell. */}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] items-center gap-1.5">
        {uses.length === 0 && <span className="text-label text-white/45">No bots yet</span>}
        {[...live, ...(showRetired ? retired : [])].map((use) => {
          const bot = bots.get(use.bot);
          if (!use.has_profile) {
            return (
              <span key={use.bot} className={`flex min-h-9 min-w-0 items-center gap-1.5 rounded-md border border-dashed border-white/20 px-2 py-1 text-label text-white/65 ${confirmingOrphan === use.bot ? "col-span-full flex-wrap" : ""}`}
                title={protects ? RETAINED_PRIVACY_NOTE : "Assigned to a bot whose profile was deleted"}>
                <span className="min-w-0 flex-1 truncate font-mono">{use.bot}</span>
                {readOnly ? null : confirmingOrphan === use.bot ? (
                  <>
                    {protects && <span className="text-amber-200">Expose its retained history?</span>}
                    <button type="button" disabled={busy} className="text-red-300 hover:text-red-200 disabled:opacity-50"
                      onClick={() => { setConfirmingOrphan(null); onRemoveOrphan(use.bot); }}>Remove</button>
                    <button type="button" className="text-white/55 hover:text-white/85" onClick={() => setConfirmingOrphan(null)}>Keep</button>
                  </>
                ) : (
                  <button type="button" disabled={busy} aria-label={`Remove ${tag.name} from ${use.bot}`}
                    className="text-white/45 hover:text-white/85 disabled:opacity-50"
                    onClick={() => setConfirmingOrphan(use.bot)}><X className="h-3.5 w-3.5" /></button>
                )}
              </span>
            );
          }
          const palette = bot ? getPalette(colorMap, bot.color) : null;
          return (
            <span key={use.bot} className="flex min-w-0 items-center rounded-md border border-white/10 text-label text-white/75"
              style={palette ? botChipStyle(palette, "tint") : undefined}>
              <Link href={botSettingsHref(use.bot)} title={`Open ${nameOf(use.bot)} settings`}
                className="flex min-w-0 flex-1 items-center rounded-l-md py-1 pl-1 pr-1.5 hover:brightness-125 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40">
                {bot ? (
                  <BotChip name={bot.name} palette={palette} avatar={bot.avatar} avatarRender={bot.avatar_render}
                    size="md" variant="plain" uppercase={false} truncateName />
                ) : (
                  <span className="truncate px-1 font-mono">{use.bot}</span>
                )}
              </Link>
              {/* 28px visible, 44px hit area via the inset pseudo-element; pinned to the cell's right edge. */}
              {!readOnly && <button type="button" disabled={busy} aria-label={`Remove ${tag.name} from ${nameOf(use.bot)}`}
                title={`Remove ${tag.name} from ${nameOf(use.bot)}`}
                className="relative mr-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-current opacity-60 after:absolute after:-inset-2 after:content-[''] hover:bg-white/10 hover:opacity-100 disabled:opacity-30"
                onClick={() => request(use.bot, false)}><X className="h-3.5 w-3.5" /></button>}
            </span>
          );
        })}
        {retired.length > 0 && (
          <button type="button" aria-expanded={showRetired} onClick={() => setShowRetired((v) => !v)}
            title={protects ? RETAINED_PRIVACY_NOTE : "Bots whose profile was deleted"}
            className="flex min-h-9 min-w-0 items-center rounded-md border border-dashed border-white/20 px-2 text-left text-label text-white/55 hover:border-white/35 hover:text-white/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40">
            {showRetired ? "Hide retired bots" : `+${retired.length} retired bot${retired.length === 1 ? "" : "s"}${protects ? " (history protected)" : ""}`}
          </button>
        )}
        {candidates.length > 0 && (
          <BotSelect bots={candidates} value={null} onChange={(slug) => request(slug, true)} colorMap={colorMap}
            placeholder="+ Add bot" ariaLabel={`Add ${tag.name} to a bot`} groupByKind size="md" disabled={busy}
            className="min-h-9 w-full min-w-0 justify-center border-dashed" />
        )}
      </div>
      {pending && (
        <div role="alertdialog" aria-label={`Confirm ${tag.name} change`}
          className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-300/25 bg-amber-400/10 px-3 py-2 text-body text-amber-100">
          <p className="min-w-0 flex-1">{confirmCopy(tag, nameOf(pending.bot), pending.on)}</p>
          <Button size="sm" variant={pending.on ? "accent" : "danger"} disabled={busy}
            onClick={() => { const next = pending; setPending(null); onAssign(next.bot, next.on); }}>
            {pending.on ? "Add" : "Remove"}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setPending(null)}>Cancel</Button>
        </div>
      )}
    </div>
  );
}
