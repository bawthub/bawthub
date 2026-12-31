"use client";

import clsx from "clsx";
import { useState } from "react";
import { PRIMARY, SECONDARY } from "@/app/start/styles";
import { busyClick } from "@/lib/pressFeedback";
import { Badge, type BadgeTone } from "@/lib/ui/Badge";
import { openAccessPopup } from "./popupStore";
import { useAccessState } from "./useAccessState";
import type { AccessKind } from "./wording";

const BADGES: Record<AccessKind, [BadgeTone, string]> = {
  fresh: ["bad", "Not set up"], legacy: ["warn", "On · Review needed"], on: ["good", "On"], off: ["stale", "Off"],
};

const CAN = "work on files, run programs and fix BawtHub there";
const CANNOT = "can’t work on files, run programs or fix BawtHub there";

/**
 * TASK-4785: whether bots may sign in to the computer BawtHub runs on, the same
 * on every page. Its button opens the popup that says what that means; nothing
 * changes from here.
 */
export default function ComputerAccessRow({ canTurnOff = false, notNow = false, boxed = true, heading: Heading = "h3" }: {
  /** Offers "Turn off" while access is on. */
  canTurnOff?: boolean;
  /** Lets someone who can't decide put off what bots asked them. */
  notNow?: boolean;
  boxed?: boolean;
  heading?: "h2" | "h3";
}) {
  const { access, kind, failed, waiting, who, many, words, dismiss } = useAccessState();
  const [error, setError] = useState<string | null>(null);
  if (!access || !kind) return failed ? <p className="text-body text-white/60">Couldn’t check whether bots have computer access.</p> : null;
  const { canManage } = access;
  const { target } = words;
  const [tone, label] = BADGES[kind];
  const text = !canManage && kind !== "on"
    ? `${who ? `${who} ${many ? "need" : "needs"} access. ` : ""}Only an admin can give bots access to ${target}.`
    : kind === "legacy" ? `All bots can sign in to ${target}, to ${CAN}. No approval was recorded.`
    : kind === "on" ? `All bots can sign in to ${target}, to ${CAN}.`
    : who ? `${who} ${many ? "need" : "needs"} access to ${target}. Without it, bots ${CANNOT}.`
    : kind === "fresh" ? `Optional. Lets bots sign in to ${target}, to ${CAN}. Chat, calls and web search work without it.`
    : `Bots don’t have access to ${target}, so they ${CANNOT}. Chat, calls and web search still work.`;
  const mine = waiting.filter((request) => request.mine).map((request) => request.turnId);
  const putOff = async () => {
    setError(null);
    try {
      if (!await dismiss(mine)) setError("Nothing is waiting on this question any more.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t change that. Try again.");
    }
  };
  return (
    <div className="@container">
      <div data-access={kind} className={clsx("grid gap-x-5 gap-y-3 @min-[34rem]:grid-cols-[minmax(0,1fr)_auto] @min-[34rem]:items-center",
        boxed && "rounded-2xl border bg-white/[0.03] px-4 py-3.5", boxed && (kind === "fresh" && canManage ? "border-red-400/30" : "border-white/10"))}>
        <div className="min-w-0" role="status">
          <Heading className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-reading font-semibold text-white/90">
            Computer access
            <Badge tone={tone} icon={<span aria-hidden="true" className={clsx("h-1.5 w-1.5 rounded-full", kind === "fresh" ? "bg-red-400" : "bg-current")} />}>{label}</Badge>
          </Heading>
          <p className="mt-1 text-body leading-6 text-white/70 [overflow-wrap:anywhere]">{text}</p>
        </div>
        {/* One button in one place, so a choice made in the popup returns the focus here. */}
        {canManage && (kind !== "on" || canTurnOff) && (
          <button type="button" className={clsx("w-full @min-[34rem]:w-auto", kind === "on" ? SECONDARY : PRIMARY)}
            onClick={() => openAccessPopup(kind === "on" ? "stop" : "ask", kind)}>
            {kind === "on" ? "Turn off" : kind === "legacy" ? "Review access" : "Authorize"}
          </button>
        )}
        {!canManage && notNow && mine.length > 0 && (
          <button type="button" className={clsx("w-full @min-[34rem]:w-auto", SECONDARY)} onClick={(event) => busyClick(event, putOff)}>Not now</button>
        )}
      </div>
      {error && <p role="alert" className="mt-2 text-body text-amber-100/85">{error}</p>}
    </div>
  );
}
