import React, { useEffect, useRef } from "react";
import { Send } from "lucide-react";
import { BotAvatar } from "../BotAvatar";
import { useBotColors } from "../useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import type { BotRecord } from "@/lib/useBots";

export interface RecipientMenuProps {
  /** Shared listbox id so the textarea can point `aria-activedescendant` at rows. */
  listId: string;
  matches: BotRecord[];
  query: string;
  activeIdx: number;
  onHover: (idx: number) => void;
  onSelect: (bot: BotRecord) => void;
}

export function recipientOptionId(listId: string, slug: string): string {
  return `${listId}-${slug}`;
}

/**
 * The `/msg` recipient picker: the bot-display suite (avatar + palette tint)
 * in the slash menu's "grown bar" overlay above the composer. Presentational;
 * state and keys live in `useDirectMessage`. Rows keep focus in the textarea
 * (`onMouseDown` preventDefault) so touch and mouse picks never close the
 * soft keyboard or blur the draft.
 */
function RecipientMenu({
  listId,
  matches,
  query,
  activeIdx,
  onHover,
  onSelect,
}: RecipientMenuProps): React.ReactElement {
  const colorMap = useBotColors();
  const activeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [activeIdx]);

  return (
    <div className="absolute bottom-full left-0 mb-2 z-40 w-[18rem] max-w-[calc(100vw-1.5rem)] max-h-[min(24rem,calc(100dvh-6rem))] overflow-y-auto overscroll-contain scrollbar-hide rounded-2xl border border-white/15 bg-slate-900/95 backdrop-blur-md shadow-xl p-1">
      <div className="flex items-center gap-1.5 px-2.5 pt-1.5 pb-1 text-caption font-semibold uppercase tracking-wider text-white/40">
        <Send className="w-3 h-3" aria-hidden="true" />
        Message a bot
      </div>
      <div id={listId} role="listbox" aria-label="Message a bot">
        {matches.map((bot, idx) => {
          const active = idx === activeIdx;
          const palette = getPalette(colorMap, bot.color);
          return (
            <button
              key={bot.slug}
              id={recipientOptionId(listId, bot.slug)}
              ref={active ? activeRef : undefined}
              type="button"
              role="option"
              aria-selected={active}
              tabIndex={-1}
              onMouseEnter={() => onHover(idx)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onSelect(bot)}
              className={`flex w-full min-h-10 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                active ? "bg-white/10 text-white" : "text-white/75 hover:bg-white/5 hover:text-white"
              }`}
              style={active ? { boxShadow: `inset 2px 0 0 ${palette.hex}` } : undefined}
            >
              <BotAvatar avatar={bot.avatar} avatarRender={bot.avatar_render} palette={palette} size="md" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-label text-white/90">{bot.name}</span>
                <span className="block truncate font-mono text-caption text-white/45">{bot.slug}</span>
              </span>
            </button>
          );
        })}
        {matches.length === 0 && (
          <div className="px-2.5 py-2 text-caption text-white/45">
            {query ? `No bot matches “${query}”` : "No other bots available"}
          </div>
        )}
      </div>
    </div>
  );
}

export default React.memo(RecipientMenu);
