"use client";

import { BOT_ACTIVITY_UNREAD, BotPickerAvatar, botAvatarColorAlpha as hexAlpha, type BotPickerAvatarProps } from "@/app/chat/BotAvatar";
import { BotRelayPulse } from "@/app/notifications/BotRelayPulse";

export interface BotActivityAvatarProps extends Omit<BotPickerAvatarProps, "showIdleStatus"> {
  slug: string;
  /** Unread reply dot; callers hide it for the bot already on screen. */
  unread?: boolean;
}

/**
 * The bot bar's live avatar (TASK-2119): status aura and pip, the bot→bot relay
 * pulse and the unread dot. The rail and the Campus view both render this, so
 * their activity animations are one implementation. Drop it inside a `relative`
 * box; badges position against it.
 */
export function BotActivityAvatar({ slug, unread = false, ...avatar }: BotActivityAvatarProps) {
  return (
    <>
      <BotPickerAvatar {...avatar} showIdleStatus />
      <BotRelayPulse slug={slug} />
      {unread && (
        <span
          aria-hidden
          className="absolute left-0 top-0 z-20 block h-2.5 w-2.5 rounded-full ring-2 ring-slate-950"
          style={{
            background: hexAlpha(BOT_ACTIVITY_UNREAD, 0.5),
            boxShadow: `0 0 9px ${hexAlpha(BOT_ACTIVITY_UNREAD, 0.42)}`,
          }}
        />
      )}
    </>
  );
}
