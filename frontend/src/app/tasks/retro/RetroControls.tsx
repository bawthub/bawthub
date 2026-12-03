"use client";

// TASK-2752: Weekly Retro options in the Tasks page header row (menu layers,
// TASK-2168). Range, bots and roles live in the URL (retroFilters). They fold
// as the row narrows: first the bot/role/custom-date pickers go into one
// Filters menu, then the range picker joins them; the previous/next arrows
// always stay.

import { useCallback, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, SlidersHorizontal, X } from "lucide-react";
import AnchoredPopover from "@/app/AnchoredPopover";
import { useSectionBarFold } from "@/app/SecondaryNav";
import { BotChip } from "@/app/chat/BotChip";
import { BotSelect } from "@/app/chat/BotSelect";
import { useBotColors } from "@/app/chat/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import { useBots } from "@/lib/useBots";
import { Input, Select } from "@/lib/ui";
import { toolButton } from "@/app/(app)/(dashboard)/tasks/board/BoardViewControls";
import {
  RETRO_MAX_DAYS, RETRO_PRESETS, RETRO_ROLE_OPTIONS, atLatest, presetOf, presetRange, spanDays, stepRange,
  useRetroView, type RetroPreset, type RetroView,
} from "./retroFilters";

export const RETRO_FOLD = { filters: 1, range: 2 } as const;
export const RETRO_FOLD_STEPS = RETRO_FOLD.range;

const PANEL_Z = 230;
const PICKER = "h-8 px-2.5 text-caption";

type Props = { view: RetroView; setView: (v: RetroView) => void; inPanel: boolean };

function field(inPanel: boolean, width: string) {
  return { wrap: inPanel ? "flex flex-col gap-1" : `shrink-0 ${width}`, caption: inPanel ? "text-caption font-medium text-white/55" : "sr-only" };
}

function RangePicker({ view, setView, inPanel }: Props) {
  const { wrap, caption } = field(inPanel, "w-36");
  const preset = presetOf(view);
  return (
    <label className={wrap}>
      <span className={caption}>Date range</span>
      <Select<RetroPreset>
        size="sm"
        value={preset}
        onChange={(p) => setView({ ...view, ...(p === "custom" ? {} : presetRange(p)) })}
        options={RETRO_PRESETS}
        menuZIndex={inPanel ? PANEL_Z : undefined}
        triggerClassName={PICKER}
      />
    </label>
  );
}

function CustomDates({ view, setView, inPanel }: Props) {
  const [error, setError] = useState<string | null>(null);
  const set = (key: "from" | "to", value: string) => {
    const next = { ...view, [key]: value };
    if (!value || next.from > next.to) { setError("From must be on or before To."); return; }
    if (spanDays(next.from, next.to) > RETRO_MAX_DAYS) { setError(`At most ${RETRO_MAX_DAYS} days.`); return; }
    setError(null);
    setView(next);
  };
  const { wrap, caption } = field(inPanel, "w-36");
  return (
    <>
      <label className={wrap}>
        <span className={caption}>From (UTC)</span>
        <Input type="date" value={view.from} max={view.to} onChange={(e) => set("from", e.target.value)} className="h-8 py-0 text-caption" />
      </label>
      <label className={wrap}>
        <span className={caption}>To (UTC)</span>
        <Input type="date" value={view.to} min={view.from} onChange={(e) => set("to", e.target.value)} className="h-8 py-0 text-caption" />
      </label>
      {error ? <p role="alert" className="text-caption text-amber-200">{error}</p> : null}
    </>
  );
}

function BotPicker({ view, setView, inPanel }: Props) {
  const { bots } = useBots();
  const colors = useBotColors();
  const remove = (slug: string) => setView({ ...view, bots: view.bots.filter((b) => b !== slug) });
  return (
    <div className={inPanel ? "flex flex-col gap-1" : "flex shrink-0 items-center gap-1"}>
      {inPanel ? <span className="text-caption font-medium text-white/55">Bots</span> : null}
      <div className="flex flex-wrap items-center gap-1">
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
          zClassName={inPanel ? "z-[230]" : undefined}
          className={`h-8 ${inPanel ? "w-full justify-between" : ""}`}
        />
      </div>
    </div>
  );
}

function RolePicker({ view, setView, inPanel }: Props) {
  const { wrap, caption } = field(inPanel, "w-32");
  return (
    <label className={wrap}>
      <span className={caption}>Role</span>
      <Select
        size="sm"
        value={view.roles[0] ?? "all"}
        onChange={(r) => setView({ ...view, roles: r === "all" ? [] : [r] })}
        options={RETRO_ROLE_OPTIONS}
        menuZIndex={inPanel ? PANEL_Z : undefined}
        triggerClassName={PICKER}
      />
    </label>
  );
}

function FiltersMenu({ view, setView, withRange }: Omit<Props, "inPanel"> & { withRange: boolean }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const changed = view.bots.length + view.roles.length + (withRange && presetOf(view) !== "week" ? 1 : 0);
  const custom = presetOf(view) === "custom";
  return (
    <>
      <button ref={trigger} type="button" onClick={() => setOpen((v) => !v)} aria-haspopup="dialog" aria-expanded={open}
        aria-label={changed ? `Filters, ${changed} changed` : "Filters"} className={toolButton(open || changed > 0)}>
        <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />
        Filters
        {changed ? <span aria-hidden className="min-w-4 rounded-full bg-cyan-300/20 px-1 text-center text-caption font-semibold tabular-nums text-cyan-100">{changed}</span> : null}
      </button>
      <AnchoredPopover open={open} onClose={close} anchorRef={trigger} align="right" offset={6} className="floating-glass-surface z-[220] w-72 rounded-xl border p-3 text-white/90 shadow-xl">
        <div role="dialog" aria-label="Retro filters" className="flex flex-col gap-3">
          {withRange ? <RangePicker view={view} setView={setView} inPanel /> : null}
          {custom ? <CustomDates view={view} setView={setView} inPanel /> : null}
          <BotPicker view={view} setView={setView} inPanel />
          <RolePicker view={view} setView={setView} inPanel />
          <div className="flex justify-end gap-1 border-t border-white/10 pt-2">
            {changed ? (
              <button type="button" className={toolButton(false)} onClick={() => setView({ ...view, ...(withRange ? presetRange("week") : {}), bots: [], roles: [] })}>
                <X className="h-3.5 w-3.5" aria-hidden />Clear
              </button>
            ) : null}
            <button type="button" onClick={close}
              className="min-h-11 rounded-lg bg-white/[0.08] px-4 text-body font-medium text-white/90 transition-colors hover:bg-white/[0.12] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-200/70">
              Done
            </button>
          </div>
        </div>
      </AnchoredPopover>
    </>
  );
}

export default function RetroControls() {
  const fold = useSectionBarFold();
  const { view, setView } = useRetroView();
  const days = spanDays(view.from, view.to);
  const filtersFolded = fold >= RETRO_FOLD.filters;
  const rangeFolded = fold >= RETRO_FOLD.range;
  const arrow = `${toolButton(false)} w-8 px-0 disabled:cursor-not-allowed disabled:opacity-40`;
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <button type="button" className={arrow} onClick={() => setView(stepRange(view, -1))}
        aria-label={`Previous ${days} days`} title={`Previous ${days} days`}>
        <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
      </button>
      {rangeFolded ? (
        <span className="shrink-0 px-1 text-caption tabular-nums text-white/70">{view.from.slice(5)} – {view.to.slice(5)}</span>
      ) : (
        <RangePicker view={view} setView={setView} inPanel={false} />
      )}
      {!filtersFolded && presetOf(view) === "custom" ? <CustomDates view={view} setView={setView} inPanel={false} /> : null}
      <button type="button" className={arrow} onClick={() => setView(stepRange(view, 1))} disabled={atLatest(view)}
        aria-label={`Next ${days} days`} title={`Next ${days} days`}>
        <ChevronRight className="h-3.5 w-3.5" aria-hidden />
      </button>
      {filtersFolded ? (
        <FiltersMenu view={view} setView={setView} withRange={rangeFolded} />
      ) : (
        <>
          <BotPicker view={view} setView={setView} inPanel={false} />
          <RolePicker view={view} setView={setView} inPanel={false} />
        </>
      )}
    </div>
  );
}
