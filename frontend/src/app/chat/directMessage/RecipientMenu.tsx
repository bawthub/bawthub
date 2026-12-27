import React, { useEffect, useRef } from "react";
import { Plus, Send, Users } from "lucide-react";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import { useBotColors } from "@/lib/bots/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import { ALL_RECIPIENT } from "./parseDirectMessage";
import { optionKey, type RecipientOption } from "./useDirectMessage";

export interface RecipientMenuProps {
  /** Shared listbox id so the textarea can point `aria-activedescendant` at rows. */
  listId: string;
  /** Picker rows: the "all" option (when offered) first, then bots. */
  options: RecipientOption[];
  /** How many bots the "all" option reaches. */
  allCount: number;
  query: string;
  activeIdx: number;
  onHover: (idx: number) => void;
  onSelect: (option: RecipientOption) => void;
  /** Add a bot and keep the picker open for another (multi-bot `/msg`). */
  onAdd: (option: RecipientOption) => void;
  /** Bots already in the list; the picker then adds one more. */
  chosenCount: number;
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
  options,
  allCount,
  query,
  activeIdx,
  onHover,
  onSelect,
  onAdd,
  chosenCount,
}: RecipientMenuProps): React.ReactElement {
  const colorMap = useBotColors();
  const activeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [activeIdx]);

  return (
    <div data-composer-menu="" className="absolute bottom-full left-0 mb-2 z-40 w-[18rem] max-w-[calc(100vw-1.5rem)] max-h-[min(24rem,calc(var(--shell-height,100dvh)-6rem))] overflow-y-auto overscroll-contain scrollbar-hide rounded-2xl border border-white/15 bg-slate-900/95 backdrop-blur-md shadow-xl p-1">
      <div className="flex items-center gap-1.5 px-2.5 pt-1.5 pb-1 text-caption font-semibold uppercase tracking-wider text-white/40">
        <Send className="w-3 h-3" aria-hidden="true" />
        {chosenCount ? `Add bot ${chosenCount + 1}` : "Message a bot"}
      </div>
      <div id={listId} role="listbox" aria-label="Message a bot">
        {options.map((option, idx) => {
          const active = idx === activeIdx;
          const key = optionKey(option)!;
          const all = option === ALL_RECIPIENT;
          const palette = all ? null : getPalette(colorMap, option.color);
          return (
            <div key={key} className="flex items-center gap-1">
            <button
              id={recipientOptionId(listId, key)}
              ref={active ? activeRef : undefined}
              type="button"
              role="option"
              aria-selected={active}
              tabIndex={-1}
              onMouseEnter={() => onHover(idx)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onSelect(option)}
              className={`flex min-w-0 flex-1 min-h-10 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                active ? "bg-white/10 text-white" : "text-white/75 hover:bg-white/5 hover:text-white"
              }`}
              style={active ? { boxShadow: `inset 2px 0 0 ${palette ? palette.hex : "rgb(255 255 255 / 0.6)"}` } : undefined}
            >
              {all ? (
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/15 bg-white/10 text-white/80" aria-hidden="true">
                  <Users className="h-4 w-4" />
                </span>
              ) : (
                <BotAvatar avatar={option.avatar} avatarRender={option.avatar_render} palette={palette} size="md" />
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-label text-white/90">{all ? "All bots" : option.name}</span>
                <span className="block truncate font-mono text-caption text-white/45">
                  {all ? `${ALL_RECIPIENT} · ${allCount} agent bot${allCount === 1 ? "" : "s"}` : option.slug}
                </span>
              </span>
            </button>
            {!all && (
              <button
                type="button"
                tabIndex={-1}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onAdd(option)}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-white/40 hover:bg-white/10 hover:text-white/85"
                aria-label={`Add ${option.name} and pick another bot`}
                title="Add and pick another bot (or type a comma)"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
            </div>
          );
        })}
        {options.length === 0 && (
          <div className="px-2.5 py-2 text-caption text-white/45">
            {query ? `No bot matches “${query}”` : "No other bots available"}
          </div>
        )}
      </div>
    </div>
  );
}

export default React.memo(RecipientMenu);
