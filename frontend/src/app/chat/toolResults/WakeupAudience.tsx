"use client";

import React from "react";
import { UserRound } from "lucide-react";
import { useRelayParty } from "../../notifications/InterBotRelay";
import type { ToolActivityCall } from "../activity/agentActivity";
import { useChatPaneBot } from "../chatPaneBot";
import { wakeupAudience } from "./controlResults";

/** The tool was called with `for_user: true`. */
export function ForYouMark() {
  return (
    <span data-for-you="1" title="for_user: true. This wake-up is for you, not the bot."
      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-cyan-200 bg-cyan-300/90 px-1.5 py-0.5 text-caption font-semibold text-black [text-shadow:none]">
      <UserRound aria-hidden="true" className="h-2.5 w-2.5 shrink-0 @max-[28rem]/tool-card:hidden" />
      for you
    </span>
  );
}

/** "via" when that bot is to tell the user, which a phone's card leaves to the body; "for" when only it is woken. */
function OtherBot({ slug, how }: { slug: string; how: "for" | "via" }) {
  const { name } = useRelayParty(slug);
  return <span title={`Wakes ${name}`} className={`max-w-[30%] truncate text-tool-header text-white/85 ${how === "via" ? "min-w-0 @max-[28rem]/tool-card:hidden" : "shrink-0"}`}>{how} {name}</span>;
}

/** Beside a schedule_wakeup chip. A bot waking itself has no mark: the chat already says which bot. */
export function WakeupAudience({ call }: { call: ToolActivityCall }) {
  const own = useChatPaneBot();
  const audience = wakeupAudience(call);
  if (!audience) return null;
  const other = own && audience.bot && audience.bot.toLowerCase() !== own.toLowerCase() ? audience.bot : null;
  if (!audience.forUser && !other) return null;
  const marks = <>{audience.forUser && <ForYouMark />}{other && <OtherBot slug={other} how={audience.forUser ? "via" : "for"} />}</>;
  // A phone's open card (or full screen) needs the room for its controls and size; the body's first row says it.
  return <span data-wakeup-audience="1" className={`contents ${audience.inBody ? "@max-[28rem]/tool-card:hidden group-aria-[expanded=false]/tool-header:@max-[28rem]/tool-card:contents" : ""}`}>{marks}</span>;
}
