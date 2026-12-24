"use client";

/**
 * Readable body for bots_list_available (TASK-1757). Entries fill the card's
 * own width (TASK-2071): auto-fill tracks of at least 14rem, never wider than
 * the container, so a phone gets one column and a wide card several.
 * TASK-2595: every live fact the compact or full row sends is shown.
 */

import React from "react";
import type { ToolResultBodyProps } from "./bodyProps";
import { BAD, BotSlug, GOOD, ParsedResultBody, PILL, TaskIdentity, WAIT, When } from "./ResultBodyParts";
import { botWorking, parseBotsAvailable, type BotAvailability } from "./botsResults";
import { humanize, plural } from "./parse";

export const BOTS_GRID = "grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] gap-1";

const NOTE = "text-caption text-amber-200/80";

/** A task ref opens the task like other cards; anything else stays text. */
function TaskRef({ shortId, title }: { shortId?: string; title?: string }) {
  if (!shortId) return null;
  if (!/^TASK-\d+$/.test(shortId)) return <span className="text-caption text-white/60" title={title}>{shortId}</span>;
  return <span className="inline-flex shrink-0" title={title}><TaskIdentity shortId={shortId} /></span>;
}

function BotRow({ bot }: { bot: BotAvailability }) {
  const working = botWorking(bot);
  const idle = bot.turn === "idle";
  return (
    <li className="min-w-0 space-y-0.5 rounded-md bg-white/[0.03] px-1.5 py-1" data-bot-row={bot.slug}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
        <BotSlug slug={bot.slug} />
        {bot.turn && <span className={`${PILL} ${working ? WAIT : idle ? GOOD : ""}`}>{idle ? "Idle" : humanize(bot.turn)}</span>}
        {!idle && <TaskRef shortId={bot.turnTask} title={bot.turnTaskTitle} />}
        {working && bot.turnStartedAt && <span className="text-caption text-white/45">since <When at={bot.turnStartedAt} /></span>}
        {bot.gated === true && <span className={`${PILL} ${BAD}`} title={bot.gate}>Gated</span>}
        {bot.gated === true && bot.gate && <span className="min-w-0 text-caption text-rose-200/80 [overflow-wrap:anywhere]">{bot.gate}</span>}
        {bot.gated === null && <span className={PILL} title="The gate could not be read">Gate unknown</span>}
        {bot.queued > 0 && <span className={NOTE}>{plural(bot.queued, "queued delivery", "queued deliveries")}</span>}
        {bot.pendingApprovals > 0 && <span className={NOTE}>{plural(bot.pendingApprovals, "pending approval")}</span>}
      </div>
      {!working && (bot.lastEndedAt || bot.lastTask) && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-caption text-white/45" data-bot-last-turn="1">
          <span>Last turn</span>
          {bot.lastEndedAt && <span>ended <When at={bot.lastEndedAt} /></span>}
          <TaskRef shortId={bot.lastTask} title={bot.lastTaskTitle} />
        </div>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-caption text-white/45">
        {bot.tags.length > 0 && <span>{bot.tags.join(", ")}</span>}
        {bot.location && <span className="min-w-0 [overflow-wrap:anywhere]">· {bot.location}</span>}
        {bot.provider && <span>· {bot.provider}{bot.sameProvider ? " (same as caller)" : ""}</span>}
        {bot.model && <span title={bot.model} className="min-w-0 [overflow-wrap:anywhere]">· {bot.model.split("@")[0]}</span>}
        {bot.quota && bot.quota !== "available" && bot.quota !== "unknown" && <span>· quota {bot.quota}</span>}
      </div>
      {(bot.promptStale || bot.steerable !== undefined || bot.unavailable.length > 0) && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-caption">
          {bot.promptStale && <span className="text-amber-200/80" title="The system prompt changed since this session started">Prompt stale</span>}
          {bot.steerable === false && <span className="text-white/55">Not steerable</span>}
          {bot.steerable === null && <span className="text-white/45">Steering unknown</span>}
          {bot.unavailable.length > 0 && <span className="text-rose-200/80 [overflow-wrap:anywhere]">Unreadable: {bot.unavailable.join(", ")}</span>}
        </div>
      )}
    </li>
  );
}

export function BotsAvailableBody(props: ToolResultBodyProps) {
  return (
    <ParsedResultBody {...props} parse={parseBotsAvailable}>
      {({ bots, unreadable }) => (
        <>
          {bots.length === 0
            ? <p className="text-caption text-white/55">No bots matched.</p>
            : <ul className={BOTS_GRID} data-bots-grid>{bots.map((bot) => <BotRow key={bot.slug} bot={bot} />)}</ul>}
          {unreadable ? <p className="mt-1 text-caption text-white/55" data-bots-unreadable>{unreadable} unreadable {unreadable === 1 ? "row" : "rows"}: see Raw.</p> : null}
        </>
      )}
    </ParsedResultBody>
  );
}
