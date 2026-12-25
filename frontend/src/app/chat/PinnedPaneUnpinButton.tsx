"use client";

import type { CSSProperties } from "react";
import { Pin, PinOff } from "lucide-react";

interface PinnedPaneUnpinButtonProps {
  botName: string;
  onUnpin: () => void;
  /** Where the pane's top right corner is free, when a menu covers it. */
  style?: CSSProperties;
}

/** Floating affordance for removing the bot that owns the pinned left pane. */
export default function PinnedPaneUnpinButton({
  botName,
  onUnpin,
  style,
}: PinnedPaneUnpinButtonProps) {
  const label = `Unpin ${botName}`;

  return (
    <button
      type="button"
      onClick={onUnpin}
      aria-label={label}
      title={label}
      style={style}
      data-pane-corner-control=""
      className="group absolute right-3 top-3 z-[70] flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-slate-950/45 text-amber-200/85 shadow-lg shadow-black/25 backdrop-blur-md transition-[background-color,border-color,color,box-shadow,transform] duration-200 ease-out hover:scale-105 hover:border-rose-300/35 hover:bg-rose-500/15 hover:text-rose-100 hover:shadow-rose-950/30 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-300/80 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950 motion-reduce:transition-none"
    >
      <Pin className="absolute h-5 w-5 transition-[opacity,transform] duration-150 group-hover:scale-75 group-hover:-rotate-12 group-hover:opacity-0 group-focus-visible:scale-75 group-focus-visible:-rotate-12 group-focus-visible:opacity-0 motion-reduce:transition-none" />
      <PinOff className="absolute h-5 w-5 rotate-12 scale-75 opacity-0 transition-[opacity,transform] duration-150 group-hover:rotate-0 group-hover:scale-100 group-hover:opacity-100 group-focus-visible:rotate-0 group-focus-visible:scale-100 group-focus-visible:opacity-100 motion-reduce:transition-none" />
    </button>
  );
}
