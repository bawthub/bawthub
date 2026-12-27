import React, { useEffect, useRef } from "react";
import { Pencil, Plus } from "lucide-react";
import {
  type SlashCommand,
  highlightTrigger,
  promptLabel,
  remainingArgHint,
} from "@/lib/slashCommands";

export interface SlashCommandMenuProps {
  /** Filtered commands to show (already narrowed by the parser). */
  matches: SlashCommand[];
  /** The trigger fragment typed so far, for highlighting. */
  query: string;
  /** Raw argument text typed after the trigger, for the arg hint. */
  argsText: string;
  /** Index of the keyboard-highlighted row. */
  activeIdx: number;
  /** Hover a row (mouse) → make it active. */
  onHover: (idx: number) => void;
  /** Pick a row (click / Enter) → execute or inline-complete. */
  onSelect: (cmd: SlashCommand) => void;
  /** Edit a row inline (pencil). */
  onEdit: (cmd: SlashCommand) => void;
  /** Create a new command inline (+ footer). */
  onCreate: () => void;
}

/**
 * The "grown bar" slash-command menu.
 *
 * Presentational + memoized: it renders the filtered command list as an overlay
 * above the composer (so the bar appears to grow upward), styled to match
 * StatusActionsPopover. All state lives in the Composer — this component just
 * draws and reports hover/select/edit/create. Rows use `onMouseDown
 * preventDefault` so a click never blurs the textarea before `onClick` fires.
 */
function SlashCommandMenu({
  matches,
  query,
  argsText,
  activeIdx,
  onHover,
  onSelect,
  onEdit,
  onCreate,
}: SlashCommandMenuProps): React.ReactElement | null {
  const activeRef = useRef<HTMLDivElement | null>(null);

  // Keep the highlighted row visible as the user arrows through a long list.
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [activeIdx]);

  return (
    <div
      data-composer-menu=""
      className="absolute bottom-full left-0 mb-2 z-40 w-[22rem] max-w-[calc(100vw-1.5rem)] max-h-[min(32rem,calc(var(--shell-height,100dvh)-6rem))] overflow-y-auto scrollbar-hide rounded-2xl border border-white/15 bg-slate-900/95 backdrop-blur-md shadow-xl p-1"
      role="listbox"
      aria-label="Slash commands"
    >
      {matches.map((cmd, idx) => {
        const active = idx === activeIdx;
        const Icon = cmd.icon;
        // Show the arg hint on the row the user is actually acting on.
        const hint =
          active || matches.length === 1 ? remainingArgHint(cmd, argsText) : "";
        return (
          <div
            key={cmd.id}
            ref={active ? activeRef : undefined}
            role="option"
            aria-selected={active}
            onMouseEnter={() => onHover(idx)}
            className={`group flex items-stretch rounded-lg transition-colors ${
              active ? "bg-white/10" : "hover:bg-white/5"
            }`}
          >
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onSelect(cmd)}
              className="min-w-0 flex-1 flex items-start gap-2 px-2.5 py-1.5 text-left"
            >
              <span
                className={`mt-0.5 flex-shrink-0 flex items-center justify-center w-5 h-5 rounded-md bg-current/10 ${cmd.color}`}
              >
                <Icon className="w-3 h-3" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-1.5">
                  <span className="font-mono text-label text-white/40 shrink-0">/</span>
                  <span className="font-mono text-label shrink-0">
                    {highlightTrigger(cmd.trigger, query).map((seg, i) => (
                      <span
                        key={i}
                        className={
                          seg.match
                            ? "text-cyan-300 font-semibold"
                            : "text-white/90"
                        }
                      >
                        {seg.text}
                      </span>
                    ))}
                  </span>
                  {hint && (
                    <span className="font-mono text-caption text-white/35 shrink-0">{hint}</span>
                  )}
                  {cmd.title && (
                    <span className="text-caption text-white/50 truncate min-w-0">
                      {cmd.title}
                    </span>
                  )}
                </span>
                <span className="block font-mono text-caption text-white/45 mt-0.5 truncate">
                  {promptLabel(cmd)}
                </span>
              </span>
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onEdit(cmd)}
              className={`flex-shrink-0 flex items-center px-1.5 text-white/30 hover:text-white/80 group-hover:opacity-100 focus:opacity-100 transition-opacity ${
                active ? "opacity-100" : "opacity-0"
              }`}
              aria-label={`Edit /${cmd.trigger}`}
              title={`Edit /${cmd.trigger}`}
            >
              <Pencil className="w-3 h-3" />
            </button>
          </div>
        );
      })}

      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={onCreate}
        className="w-full flex items-center gap-2 rounded-lg px-2.5 py-1.5 mt-0.5 text-left text-white/55 hover:bg-white/5 hover:text-white/85 border-t border-white/5"
      >
        <span className="flex-shrink-0 flex items-center justify-center w-5 h-5 rounded-md bg-white/5">
          <Plus className="w-3 h-3" />
        </span>
        <span className="text-label">New command…</span>
      </button>
    </div>
  );
}

export default React.memo(SlashCommandMenu);
