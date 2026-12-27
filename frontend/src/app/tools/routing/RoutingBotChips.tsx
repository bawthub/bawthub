import { X } from "lucide-react";
import { BotChip } from "@/lib/bots/BotChip";
import { BotSelect } from "@/lib/bots/BotSelect";
import { useBotColors } from "@/lib/bots/useBotColors";
import { botChipStyle, getPalette } from "@/lib/botColorUtils";
import { useBots, type BotRecord } from "@/lib/useBots";
import { candidateActivity, type RoutingCandidate } from "./api";

const reasonText = (reasons: string[]) =>
  reasons.filter((reason) => reason !== "not_opted_in").map((reason) => reason.replaceAll("_", " ")).join(", ");

/**
 * Splits routing candidates into the opted-in chips, the bots "Add bot" can
 * offer, and bots that can't be opted in here (TASK-1406).
 */
export function splitRoutingCandidates(candidates: RoutingCandidate[]) {
  return {
    opted: candidates.filter((candidate) => candidate.enabled),
    addable: candidates.filter((candidate) => !candidate.enabled && candidate.configurable),
    blocked: candidates.filter((candidate) => !candidate.enabled && !candidate.configurable),
  };
}

/** One-line routing state for an opted-in chip. */
export function routingChipStatus(candidate: RoutingCandidate): { text: string; tone: "good" | "busy" | "warn" } {
  if (!candidate.eligible) return { text: reasonText(candidate.exclusion_reasons) || "not routable", tone: "warn" };
  const pending = candidate.pending_routes > 0 ? ` · ${candidate.pending_routes} pending` : "";
  return candidate.available ? { text: `available${pending}`, tone: "good" } : { text: `busy${pending}`, tone: "busy" };
}

const DOT = { good: "bg-emerald-400", busy: "bg-amber-300", warn: "bg-red-300" } as const;

/**
 * Auto-routing eligibility as chips, the same pattern as Bot Tags' "Used by":
 * opted-in bots are removable chips and "Add bot" opts another one in.
 */
export function RoutingBotChips({ candidates, disabled, readOnly = false, onToggle }: {
  candidates: RoutingCandidate[];
  disabled: boolean;
  /** The chips alone, for someone who can't opt bots in or out. */
  readOnly?: boolean;
  onToggle: (botId: string, enabled: boolean) => void;
}) {
  const { bots } = useBots();
  const colorMap = useBotColors();
  const record = (slug: string): BotRecord => bots.find((bot) => bot.slug === slug) ?? { slug, name: slug };
  const { opted, addable, blocked } = splitRoutingCandidates(candidates);
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-1.5">
      {opted.length === 0 && <span className="text-label text-white/45">No bots opted in</span>}
      {opted.map((candidate) => {
        const bot = record(candidate.bot_id);
        const palette = bots.some((item) => item.slug === bot.slug) ? getPalette(colorMap, bot.color) : null;
        const status = routingChipStatus(candidate);
        return <span key={candidate.bot_id} title={`${bot.name}: ${candidateActivity(candidate)}`}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-md border border-white/10 pl-1 text-label text-white/75"
          style={palette ? botChipStyle(palette, "tint") : undefined}>
          <BotChip name={bot.name} palette={palette} avatar={bot.avatar} avatarRender={bot.avatar_render} size="md" variant="plain" uppercase={false} />
          <span className="inline-flex items-center gap-1 text-caption text-white/60">
            <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${DOT[status.tone]}`} />{status.text}
          </span>
          {/* 28px visible, 44px hit area via the inset pseudo-element. */}
          {readOnly ? <span className="w-1" /> : <button type="button" disabled={disabled || !candidate.configurable}
            aria-label={`Stop auto-routing to ${bot.name}`} title={`Stop auto-routing to ${bot.name}`}
            className="relative mr-0.5 inline-flex h-7 w-7 items-center justify-center rounded text-current opacity-60 after:absolute after:-inset-2 after:content-[''] hover:bg-white/10 hover:opacity-100 disabled:opacity-30"
            onClick={() => onToggle(candidate.bot_id, false)}><X className="h-3.5 w-3.5" /></button>}
        </span>;
      })}
      {!readOnly && addable.length > 0 && <BotSelect bots={addable.map((candidate) => record(candidate.bot_id))} value={null}
        onChange={(slug) => onToggle(slug, true)} colorMap={colorMap} placeholder="Add bot"
        ariaLabel="Allow auto-routing to another bot" groupByKind size="md" disabled={disabled} className="min-h-11" />}
    </div>
    {blocked.length > 0 && <p className="text-caption text-white/50">
      Can&apos;t be routed: {blocked.map((candidate) => {
        const reason = reasonText(candidate.exclusion_reasons);
        return `${record(candidate.bot_id).name}${reason ? ` (${reason})` : ""}`;
      }).join(", ")}
    </p>}
  </div>;
}
