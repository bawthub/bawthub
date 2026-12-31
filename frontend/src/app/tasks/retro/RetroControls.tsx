"use client";

// TASK-2752: the Usage page's options in the Tasks page header row (menu layers,
// TASK-2168). Range, bots and roles live in the URL (retroFilters).

import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { FilterCount } from "@/app/SecondaryNavRows";
import { BotChip } from "@/lib/bots/BotChip";
import { BotSelect } from "@/lib/bots/BotSelect";
import { useBotColors } from "@/lib/bots/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import { useBots } from "@/lib/useBots";
import { Input, Select } from "@/lib/ui";
import { revealInHeaderRow } from "@/lib/ui/ViewTabs";
import { toolButton } from "@/app/(app)/(dashboard)/tasks/board/BoardViewControls";
import {
  RETRO_MAX_DAYS, RETRO_PRESETS, RETRO_ROLE_OPTIONS, atLatest, presetOf, spanDays, stepRange, useRetroView,
  withPreset, type RetroPreset, type RetroView,
} from "./retroFilters";

const PICKER = "h-8 px-2.5 text-caption";
/** Shown while stepped back, so "Last 24 hours" is still there to return to. */
const EARLIER = { value: "earlier", label: "Earlier 24 hours" } as const;

type Props = { view: RetroView; setView: (v: RetroView) => void };

function RangePicker({ view, onPick }: { view: RetroView; onPick: (p: RetroPreset) => void }) {
  const earlier = !!view.hours24?.end;
  return (
    <label className="shrink-0 w-36">
      <span className="sr-only">Date range</span>
      <Select<RetroPreset | "earlier">
        size="sm"
        value={earlier ? "earlier" : presetOf(view)}
        onChange={(p) => { if (p !== "earlier") onPick(p); }}
        options={earlier ? [EARLIER, ...RETRO_PRESETS] : RETRO_PRESETS}
        triggerClassName={PICKER}
      />
    </label>
  );
}

function CustomDates({ view, setView, pairRef }: Props & { pairRef: RefObject<HTMLDivElement | null> }) {
  const [error, setError] = useState<string | null>(null);
  const set = (key: "from" | "to", value: string) => {
    const next = { ...view, [key]: value };
    if (!value || next.from > next.to) { setError("From must be on or before To."); return; }
    if (spanDays(next.from, next.to) > RETRO_MAX_DAYS) { setError(`At most ${RETRO_MAX_DAYS} days.`); return; }
    setError(null);
    setView(next);
  };
  return (
    <>
      <div ref={pairRef} className="flex shrink-0 items-center gap-1.5">
        <label className="shrink-0 w-36">
          <span className="sr-only">From</span>
          <Input type="date" value={view.from} max={view.to} onChange={(e) => set("from", e.target.value)} className="h-8 py-0 text-caption" />
        </label>
        <label className="shrink-0 w-36">
          <span className="sr-only">To</span>
          <Input type="date" value={view.to} min={view.from} onChange={(e) => set("to", e.target.value)} className="h-8 py-0 text-caption" />
        </label>
      </div>
      {error ? <p role="alert" className="shrink-0 whitespace-nowrap text-caption text-amber-200">{error}</p> : null}
    </>
  );
}

function BotPicker({ view, setView }: Props) {
  const { bots } = useBots({ includeInactive: true });
  const colors = useBotColors();
  const remove = (slug: string) => setView({ ...view, bots: view.bots.filter((b) => b !== slug) });
  return (
    <div className="flex shrink-0 items-center gap-1">
        {view.bots.map((slug) => {
          const bot = bots.find((b) => b.slug === slug);
          return (
            <button key={slug} type="button" onClick={() => remove(slug)} aria-label={`Remove ${bot?.name ?? slug} filter`}
              className="touch-hit inline-flex items-center gap-0.5 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40">
              <BotChip name={bot?.name ?? slug} palette={getPalette(colors, bot?.color)} avatar={bot?.avatar} size="sm" />
              <X className="h-3 w-3 text-white/55" aria-hidden />
            </button>
          );
        })}
        <BotSelect
          bots={bots.filter((b) => !view.bots.includes(b.slug))}
          value={null}
          onChange={(slug) => setView({ ...view, bots: [...view.bots, slug] })}
          colorMap={colors}
          groupByKind
          placeholder={view.bots.length ? "Add bot" : "All bots"}
          ariaLabel="Filter by bot"
          className="h-8"
        />
    </div>
  );
}

function RolePicker({ view, setView }: Props) {
  return (
    <label className="shrink-0 w-32">
      <span className="sr-only">Role</span>
      <Select
        size="sm"
        value={view.roles[0] ?? "all"}
        onChange={(r) => setView({ ...view, roles: r === "all" ? [] : [r] })}
        options={RETRO_ROLE_OPTIONS}
        triggerClassName={PICKER}
      />
    </label>
  );
}

export default function RetroControls() {
  const { view, setView } = useRetroView();
  const span = view.hours24 ? "24 hours" : `${spanDays(view.from, view.to)} days`;
  // Picking "Custom range" brings both dates into view on a narrow row. Only the pick does:
  // a reload, an arrow or a date edit leaves the row where it is.
  const datePair = useRef<HTMLDivElement>(null);
  const pickedCustom = useRef(false);
  const pick = (preset: RetroPreset) => {
    pickedCustom.current = preset === "custom";
    setView(withPreset(view, preset));
  };
  useLayoutEffect(() => {
    if (!pickedCustom.current || !datePair.current) return;
    pickedCustom.current = false;
    revealInHeaderRow(datePair.current);
  }, [view]);
  const arrow = `${toolButton(false)} w-8 px-0 disabled:cursor-not-allowed disabled:opacity-40`;
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {/* The range picker is always in view, so only bots and roles count. */}
      <FilterCount count={view.bots.length + view.roles.length} />
      <button type="button" className={arrow} onClick={() => setView(stepRange(view, -1))}
        aria-label={`Previous ${span}`} title={`Previous ${span}`}>
        <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
      </button>
      <RangePicker view={view} onPick={pick} />
      {presetOf(view) === "custom" ? <CustomDates view={view} setView={setView} pairRef={datePair} /> : null}
      <button type="button" className={arrow} onClick={() => setView(stepRange(view, 1))} disabled={atLatest(view)}
        aria-label={`Next ${span}`} title={`Next ${span}`}>
        <ChevronRight className="h-3.5 w-3.5" aria-hidden />
      </button>
      <BotPicker view={view} setView={setView} />
      <RolePicker view={view} setView={setView} />
    </div>
  );
}
