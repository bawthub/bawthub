"use client";

import { useCallback, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import BotRosterStrip, { type StripOverflow } from "@/app/_components/BotRosterStrip";
import InfoTip from "@/app/_components/InfoTip";

const ARROW = "touch-hit flex h-11 w-9 items-center justify-center rounded-lg text-white/75 transition hover:bg-white/10 hover:text-white disabled:pointer-events-none disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-cyan-300 @[526px]:h-8 @[526px]:border @[526px]:border-white/10";

/** Every bot in one sideways strip; picking one opens its live /new preview. */
export default function BotPreviewStrip({ selected, onSelect }: { selected: string | null; onSelect: (slug: string) => void }) {
  const strip = useRef<HTMLElement | null>(null);
  const [more, setMore] = useState<StripOverflow>({ left: false, right: false });
  const onOverflow = useCallback((next: StripOverflow, node: HTMLElement) => {
    strip.current = node;
    setMore(next);
  }, []);
  const page = (direction: 1 | -1) => {
    const node = strip.current;
    node?.scrollBy({ left: direction * node.clientWidth * 0.8, behavior: "smooth" });
  };

  return (
    <section className="@container rounded-2xl border border-white/10 bg-white/[0.02] px-3 pb-2 pt-1.5">
      <div className="flex min-h-11 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1">
          <h2 className="text-body font-medium text-white/85">Preview a bot&apos;s /new context</h2>
          <InfoTip label="About the bot preview" roomy text="The exact payload — budget, summaries, recent messages — a fresh session would receive. Pick a bot to see it and edit its overrides." />
        </div>
        {more.left || more.right ? (
          <div className="flex shrink-0 gap-2">
            <button type="button" aria-label="Previous bots" disabled={!more.left} onClick={() => page(-1)} className={ARROW}><ChevronLeft className="h-4 w-4" /></button>
            <button type="button" aria-label="Next bots" disabled={!more.right} onClick={() => page(1)} className={ARROW}><ChevronRight className="h-4 w-4" /></button>
          </div>
        ) : null}
      </div>
      <BotRosterStrip selected={selected} onSelect={onSelect} onOverflow={onOverflow} />
    </section>
  );
}
