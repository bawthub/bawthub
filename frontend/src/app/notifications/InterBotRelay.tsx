"use client";

import type { CSSProperties, ReactNode } from "react";
import { ArrowRight, Ban, Check, CircleHelp, Clock3, Ellipsis, MessageCircleMore, MoveHorizontal, Send, X, type LucideIcon } from "lucide-react";
import Link from "@/lib/AppLink";
import { getPalette, type BotColorPalette } from "@/lib/botColorUtils";
import { useBotBySlug, type BotRecord } from "@/lib/useBots";
import { useMotionVisibility } from "@/lib/motion";
import { BotChip } from "@/lib/bots/BotChip";
import { senderKind, senderName } from "@/lib/bots/senderName";
import { useBotColors } from "@/lib/bots/useBotColors";
import type { NotificationRelay, RelayPhase } from "@/lib/notifications/useNotificationStore";

/**
 * Bot→bot message: [avatar Sender] ↔/→ [avatar Target].
 * Each party is a BotChip so name and avatar never separate; sender left,
 * target right. The connector is bidirectional for waited calls, one-way
 * otherwise. The target's single avatar badge carries delivery state:
 *   queued     connector dim, clock              ◷
 *   sending    connector flows toward target     💬
 *   working    connector solid, badge breathes   …
 *   handoff    connector sweeps, target ripples  ➤
 *   sent       connector lights, target ripples  ✓
 *   stopped   connector still, amber            ⦸  (started, then user stopped)
 *   uncertain  connector still, amber            ?  (steer may not have run)
 *   failed     connector red                    ✕
 *   cancelled  connector dim                    ⦸
 * In flight = looping motion; delivered = one-shot then still. Motion lives in
 * globals.css (.relay): the static state is the base, motion layered on top.
 */

const STATUS: Record<RelayPhase, { Icon: LucideIcon; color: string; label: string }> = {
  queued: { Icon: Clock3, color: "text-white", label: "Queued" },
  sending: { Icon: MessageCircleMore, color: "text-sky-300", label: "Sending" },
  working: { Icon: Ellipsis, color: "text-sky-300", label: "Working on it" },
  handoff: { Icon: Send, color: "text-sky-300", label: "Handed off" },
  sent: { Icon: Check, color: "text-emerald-300", label: "Delivered" },
  stopped: { Icon: Ban, color: "text-amber-300", label: "Stopped after it ran" },
  uncertain: { Icon: CircleHelp, color: "text-amber-300", label: "Delivery uncertain" },
  failed: { Icon: X, color: "text-red-300", label: "Not delivered" },
  cancelled: { Icon: Ban, color: "text-amber-300", label: "Cancelled" },
};

interface RelayParty { name: string; bot: BotRecord | null; palette: BotColorPalette }

/** Shared with the bot-bar pulse (BotRelayPulse) so both resolve a bot's colour one way. */
export function useRelayParty(slug: string): RelayParty {
  const colors = useBotColors();
  const { bot } = useBotBySlug(slug);
  return { name: bot?.name ?? senderName(slug), bot, palette: getPalette(colors, bot?.color) };
}

function PartyChip({ party, compact, adornment, chatSlug }: {
  party: RelayParty; compact: boolean; adornment?: ReactNode; chatSlug?: string;
}) {
  const chip = (
    <BotChip name={party.name} palette={party.palette} avatar={party.bot?.avatar}
      avatarRender={party.bot?.avatar_render} variant="plain" avatarVariant="rail" uppercase={false}
      size={compact ? "sm" : "md"} avatarAdornment={adornment} truncateName={!!chatSlug} />
  );
  if (!chatSlug) return chip;
  return <Link href={`/chat/${encodeURIComponent(chatSlug)}`} aria-label={`Open ${party.name} chat`}
    title={`Open ${party.name} chat`}
    className="pointer-events-auto relative -my-px inline-flex h-11 min-w-11 items-center rounded-full hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300">
    {chip}
  </Link>;
}

/** `floating` = live ticker bubbles; `compact` = the event log's static receipt. */
export function RelayLane({ relay, compact = false, floating = false, linkParties = false, senderAdornment }: {
  relay: NotificationRelay; compact?: boolean; floating?: boolean; linkParties?: boolean;
  /** Extra avatar badge on the sender (the ticker's folded count). */
  senderAdornment?: ReactNode;
}) {
  const motionRef = useMotionVisibility<HTMLSpanElement>();
  const from = useRelayParty(relay.from);
  const to = useRelayParty(relay.to);
  const { Icon, color, label: relayLabel } = STATUS[relay.phase];
  const modelSwitch = relay.kind === "model-switch";
  const label = modelSwitch ? ({ queued: "Continuation queued", sending: "Continuing", working: "Continuing",
    handoff: "Continuation handed off", sent: relay.deliveryMode === "steer" ? "Continuation accepted" : "Continuation finished",
    stopped: "Continuation stopped after it ran", uncertain: "Continuation uncertain",
    failed: "Continuation failed", cancelled: "Continuation cancelled" })[relay.phase]
    : relay.phase === "working" && relay.replyMode === "waited" ? "Waiting for reply"
      : relay.phase === "failed" && relay.failedAfterStart ? "Delivered, but the turn failed" : relayLabel;
  const mode = !modelSwitch && relay.replyMode ? {
    Icon: relay.replyMode === "waited" ? MoveHorizontal : ArrowRight,
    label: relay.replyMode === "waited" ? "Synchronous · waits for reply" : "Asynchronous · no reply wait",
  } : null;
  const description = modelSwitch ? `${to.name}: Model switch · ${label}`
    : `${from.name} to ${to.name}: ${label}${mode ? ` · ${mode.label}` : ""}`;
  // Older receipts still show direction, without claiming a reply mode.
  const Connector = mode?.Icon ?? ArrowRight;
  const connectorSize = compact ? "h-4 w-4" : "h-6 w-6";
  const status = (
    <>
      <span className="relay-ring" />
      {/* Keyed by phase so every transition re-pops the badge. */}
      <span key={relay.phase}
        className={`relay-badge absolute flex items-center justify-center rounded-full bg-slate-900 ring-1 ring-white/15 ${
          relay.phase === "working" && !compact ? "motion-breathe" : ""} ${
          compact ? "-bottom-0.5 -right-0.5 h-3 w-3" : "-bottom-1 -right-1 h-4 w-4"}`}>
        <Icon className={`${compact ? "h-2 w-2" : "h-2.5 w-2.5"} ${color}`} strokeWidth={3} />
      </span>
    </>
  );
  return (
    <span ref={motionRef} role={linkParties ? "group" : "img"} aria-label={description} title={description}
      // Linked parties opt back into hit testing; the remaining surface reaches
      // the toast's sibling event-log button. Links span the 44px pill without
      // adding vertical padding. The pill hugs its content: the count and X
      // targets sit in the toast's outside gutters, not inside the pill.
      className={`relay inline-flex items-center ${linkParties ? "pointer-events-none" : ""} ${floating ? `floating-glass-surface relay-floating min-h-11 max-w-full rounded-full border ${linkParties ? "h-11 pl-1 pr-3" : "py-1 pl-1 pr-3.5"}` : ""}`}
      data-phase={relay.phase} data-compact={compact || undefined}
      // accentColor = the palette's light-on-dark tone; `hex` can be near-black.
      style={{ "--relay-from": from.palette.accentColor, "--relay-to": to.palette.accentColor } as CSSProperties}>
      {floating && <span aria-hidden="true" className="floating-glass-surface relay-glass-fill" />}
      {!modelSwitch && <>
        <PartyChip party={from} compact={compact} adornment={senderAdornment}
          chatSlug={linkParties && senderKind(relay.from) === "bot" ? relay.from : undefined} />
        <span className="relay-arrows" aria-hidden="true" title={mode?.label} data-reply-mode={relay.replyMode}>
          <Connector className={connectorSize} strokeWidth={2.5} />
        </span>
      </>}
      <PartyChip party={to} compact={compact} adornment={status} chatSlug={linkParties ? relay.to : undefined} />
      {modelSwitch && !floating && <span className="min-w-0 text-left text-caption leading-tight text-white/80">
        <span className="block">Model switch</span>
        <span className="block text-caption text-white/55">{label}</span>
      </span>}
    </span>
  );
}
