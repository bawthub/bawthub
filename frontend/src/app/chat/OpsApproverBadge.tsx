/**
 * The gold grant marks (TASK-1609), one home for every surface:
 *
 * - `OpsApproverBadge`: the "Ops approver" pill, optionally with who granted
 *   it and when.
 * - `DelegatedDecisionBadge`: the big "Approved by / Denied by <bot>" panel on
 *   an approval a granted bot decided, with its reason.
 *
 * The avatar ring lives in BotAvatar (`opsApprover`); in chat it is the only
 * mark per message, never repeated beside the name (TASK-1647). Colours come from the
 * `--grant-gold*` tokens and `.grant-gold-*` classes in globals.css.
 * Display only: llm-bawt re-checks the grant on every decision.
 */

import { ShieldCheck, ShieldX } from "lucide-react";
import { useBotColors } from "@/lib/bots/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import { useBots } from "@/lib/useBots";
import { BotAvatar, OPS_APPROVER_LABEL } from "@/lib/bots/BotAvatar";
import { grantActor, type BotGrant } from "@/lib/botGrants";
import { findGrant, useBotGrants } from "@/app/tools/botGrantsApi";
import { BEHAVIOR_TAG, isOpsApprover } from "@/lib/botTags";

/** Whether the bot with this slug holds approve_ops, from the cached bots list. */
export function useIsOpsApprover(slug: string | null | undefined): boolean {
  const { bots } = useBots();
  return !!slug && isOpsApprover(bots.find((b) => b.slug === slug));
}

/**
 * Whether the bot holds approve_ops and, once the grant list has loaded, who
 * granted it and when. Holding comes from either source: the bot's tags load
 * with every page, the grant list only where a surface asks for it.
 */
export function useOpsApproverGrant(slug: string | null | undefined): { held: boolean; grant: BotGrant | null } {
  const tagged = useIsOpsApprover(slug);
  const grants = useBotGrants();
  const grant = slug ? findGrant(grants.data, BEHAVIOR_TAG.approveOps, slug) : null;
  return { held: tagged || grant !== null, grant };
}

function formatWhen(iso: string | null): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  return at.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** Who granted, for display: a bot by its name, a person by their id. */
export function useGranterLabel(grantedBy: string | null): string | null {
  const { bots } = useBots();
  const actor = grantActor(grantedBy);
  if (!actor) return null;
  if (actor.kind === "person") return actor.id;
  return bots.find((b) => b.slug === actor.slug)?.name || actor.slug;
}

export function OpsApproverBadge({
  grantedBy = null,
  grantedAt = null,
  size = "md",
}: {
  grantedBy?: string | null;
  grantedAt?: string | null;
  size?: "sm" | "md";
}) {
  const granter = useGranterLabel(grantedBy);
  const when = formatWhen(grantedAt);
  const detail = [granter ? `granted by ${granter}` : null, when ? `at ${when}` : null].filter(Boolean).join(" ");
  const pad = size === "sm" ? "gap-1 px-2 py-0.5 text-caption" : "gap-1.5 px-2.5 py-1 text-caption";
  return (
    <span
      className={`inline-flex min-w-0 max-w-full items-center rounded-full grant-gold-panel font-semibold ${pad}`}
      title={detail ? `${OPS_APPROVER_LABEL}, ${detail}` : OPS_APPROVER_LABEL}
    >
      <ShieldCheck className={`${size === "sm" ? "h-3 w-3" : "h-3.5 w-3.5"} shrink-0 text-grant-gold`} strokeWidth={2.5} aria-hidden />
      <span className="shrink-0 uppercase tracking-wider grant-gold-text">{OPS_APPROVER_LABEL}</span>
      {detail ? <span className="min-w-0 truncate font-normal normal-case tracking-normal text-white/60">{detail}</span> : null}
    </span>
  );
}

/** The bot that decided an approval under its grant, the outcome and its reason. */
export function DelegatedDecisionBadge({
  bot,
  approved,
  reason,
}: {
  bot: string;
  approved: boolean;
  reason?: string | null;
}) {
  const { bots } = useBots();
  const colorMap = useBotColors();
  const record = bots.find((b) => b.slug === bot);
  const name = record?.name || bot;
  const Icon = approved ? ShieldCheck : ShieldX;
  return (
    <div className="flex min-w-0 items-start gap-2.5 rounded-xl grant-gold-panel px-3 py-2" data-delegated-decision>
      <BotAvatar
        avatar={record?.avatar}
        avatarRender={record?.avatar_render}
        palette={getPalette(colorMap, record?.color)}
        size="md"
        variant="rail"
        opsApprover
      />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon className={`h-4 w-4 shrink-0 ${approved ? "text-grant-gold" : "text-red-300"}`} strokeWidth={2.5} aria-hidden />
          <span className="truncate text-label font-bold uppercase tracking-wide grant-gold-text">
            {approved ? "Approved by" : "Denied by"} {name}
          </span>
        </div>
        <div className="mt-0.5 text-caption font-medium uppercase tracking-wider text-grant-gold/70">
          Delegated {OPS_APPROVER_LABEL.toLowerCase()}
        </div>
        {reason?.trim() ? (
          <p className="mt-1 whitespace-pre-wrap break-words text-caption leading-relaxed text-white/80">{reason.trim()}</p>
        ) : null}
      </div>
    </div>
  );
}
