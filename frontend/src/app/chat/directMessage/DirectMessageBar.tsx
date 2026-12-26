import React from "react";
import { AlertCircle, Loader2, Send, Users, X } from "lucide-react";
import { BotChip } from "@/lib/bots/BotChip";
import { useBotColors } from "@/lib/bots/useBotColors";
import { useStreamingBotIds } from "../stream/useStreamingBotIds";
import { getPalette } from "@/lib/botColorUtils";
import type { DirectMessageState } from "./useDirectMessage";

/**
 * The visible "you are messaging another bot" strip above the composer while
 * the draft is a `/msg`. Shows the chosen recipient (or a picking hint), the
 * send status and any recipient-specific error. The draft stays editable.
 */
function DirectMessageBar({ dm }: { dm: DirectMessageState }): React.ReactElement | null {
  const colorMap = useBotColors();
  const streaming = useStreamingBotIds();
  if (!dm.active) return null;
  const bot = dm.recipient;
  const palette = bot ? getPalette(colorMap, bot.color) : null;

  return (
    <div
      className="mb-1.5 flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-white/10 bg-slate-900/70 px-2.5 py-1 text-caption text-white/60 backdrop-blur-md"
      style={palette ? { borderColor: `${palette.hex}55` } : undefined}
      role="status"
      aria-live="polite"
    >
      <Send className="h-3.5 w-3.5 shrink-0 text-white/45" aria-hidden="true" />
      {dm.toAll ? (
        <>
          <span className="text-white/45">To</span>
          <span className="flex items-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-2 py-0.5 text-white/85">
            <Users className="h-3.5 w-3.5" aria-hidden="true" />
            All bots ({dm.allRecipients.length})
          </span>
          <span className="hidden text-white/35 sm:inline">· Enter to pick bots</span>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={dm.clearRecipient}
            className="ml-auto flex h-7 w-7 items-center justify-center rounded-md text-white/40 hover:bg-white/10 hover:text-white/85"
            aria-label="Stop messaging all bots"
            title="Remove recipient"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </>
      ) : dm.toMany.length ? (
        <>
          <span className="text-white/45">To</span>
          {dm.toMany.map((b) => (
            <BotChip
              key={b.slug}
              name={b.name}
              palette={getPalette(colorMap, b.color)}
              avatar={b.avatar}
              avatarRender={b.avatar_render}
              size="sm"
              inTurn={streaming.has(b.slug)}
            />
          ))}
          <span className="hidden text-white/35 sm:inline">· stays in this chat</span>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={dm.clearRecipient}
            className="ml-auto flex h-7 w-7 items-center justify-center rounded-md text-white/40 hover:bg-white/10 hover:text-white/85"
            aria-label={`Stop messaging ${dm.toMany.map((b) => b.name).join(", ")}`}
            title="Remove recipients"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </>
      ) : bot ? (
        <>
          <span className="text-white/45">To</span>
          <BotChip
            name={bot.name}
            palette={palette}
            avatar={bot.avatar}
            avatarRender={bot.avatar_render}
            size="sm"
            inTurn={streaming.has(bot.slug)}
          />
          <span className="hidden text-white/35 sm:inline">· stays in this chat</span>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={dm.clearRecipient}
            className="ml-auto flex h-7 w-7 items-center justify-center rounded-md text-white/40 hover:bg-white/10 hover:text-white/85"
            aria-label={`Stop messaging ${bot.name}`}
            title="Remove recipient"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </>
      ) : dm.chosen.length ? (
        <span>Pick another bot, or press Space to start the message.</span>
      ) : (
        <span>Pick a bot to message. You’ll stay in this chat.</span>
      )}
      {dm.sending && (
        <span className="flex basis-full items-center gap-1.5 text-white/55">
          <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          Sending…
        </span>
      )}
      {dm.error && !dm.sending && (
        <span className="flex basis-full items-center gap-1.5 text-rose-300/90">
          <AlertCircle className="h-3 w-3 shrink-0" aria-hidden="true" />
          {dm.error}
        </span>
      )}
    </div>
  );
}

export default React.memo(DirectMessageBar);
