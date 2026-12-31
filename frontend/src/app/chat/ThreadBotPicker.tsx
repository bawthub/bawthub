import { ChevronDown } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import AnchoredPopover from "@/lib/ui/AnchoredPopover";
import { getPalette } from "@/lib/botColorUtils";
import { sortBySavedOrder, useBotOrder } from "@/lib/botOrder";
import { useBots } from "@/lib/useBots";
import { BotPickerAvatar } from "@/lib/bots/BotAvatar";
import { useBotColors } from "@/lib/bots/useBotColors";

interface ThreadBotPickerProps {
  botId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (botId: string) => void;
}

export default function ThreadBotPicker({
  botId,
  open,
  onOpenChange,
  onSelect,
}: ThreadBotPickerProps) {
  const { bots } = useBots();
  const colorMap = useBotColors();
  const botOrder = useBotOrder();
  const orderedBots = useMemo(() => sortBySavedOrder(bots, botOrder), [bots, botOrder]);
  const activeBot = bots.find((bot) => bot.slug === botId);
  const activePalette = getPalette(colorMap, activeBot?.color);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const selectedRef = useRef<HTMLButtonElement>(null);
  const [byKeyboard, setByKeyboard] = useState(false);

  return (
    <div className="min-w-0 shrink-0">
      <button
        ref={triggerRef}
        type="button"
        onClick={(event) => {
          setByKeyboard(event.detail === 0);
          onOpenChange(!open);
        }}
        aria-expanded={open}
        aria-controls="conversation-bot-picker"
        aria-label={`Browse conversations by bot. Showing ${activeBot?.name || botId}`}
        className="flex h-11 max-w-32 items-center gap-1.5 rounded-xl px-1.5 text-left text-body font-medium text-white/90 hover:bg-white/8 focus:outline-none focus:ring-2 focus:ring-violet-300/50"
      >
        <BotPickerAvatar
          avatar={activeBot?.avatar}
          avatarRender={activeBot?.avatar_render}
          palette={activePalette}
          size="md"
          selected
        />
        <span className="min-w-0 truncate">{activeBot?.name || botId}</span>
        <ChevronDown
          aria-hidden="true"
          size={13}
          className={`shrink-0 text-white/45 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      {/* A popover on the page, not in the window: the window is as short as its
          list and cut the picker off (TASK-5014). */}
      <AnchoredPopover
        open={open}
        onClose={() => onOpenChange(false)}
        anchorRef={triggerRef}
        initialFocusRef={byKeyboard ? selectedRef : undefined}
        className="w-[min(20rem,calc(100vw-1.5rem))] overscroll-contain rounded-xl border border-white/15 bg-slate-950/95 p-1.5 shadow-2xl"
      >
        <div id="conversation-bot-picker">
          <div className="px-2 pb-1 pt-0.5 text-caption font-semibold uppercase tracking-[0.12em] text-white/42">
            Browse conversations
          </div>
          <div className="grid grid-cols-4 gap-1">
            {orderedBots.map((bot) => {
              const selected = bot.slug === botId;
              return (
                <button
                  key={bot.slug}
                  ref={selected ? selectedRef : undefined}
                  type="button"
                  onClick={() => {
                    triggerRef.current?.focus({ preventScroll: true });
                    onSelect(bot.slug);
                  }}
                  aria-current={selected ? "true" : undefined}
                  className={`flex min-h-16 min-w-0 flex-col items-center justify-center gap-1 rounded-lg px-1 py-1.5 text-center transition-colors focus:outline-none focus:ring-2 focus:ring-inset focus:ring-violet-300/50 ${
                    selected
                      ? "bg-violet-400/14 text-white ring-1 ring-inset ring-violet-300/25"
                      : "text-white/72 hover:bg-white/8 hover:text-white"
                  }`}
                >
                  <BotPickerAvatar
                    avatar={bot.avatar}
                    avatarRender={bot.avatar_render}
                    palette={getPalette(colorMap, bot.color)}
                    size="md"
                    selected={selected}
                  />
                  <span className="w-full truncate text-caption font-medium leading-3">
                    {bot.name || bot.slug}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </AnchoredPopover>
    </div>
  );
}
