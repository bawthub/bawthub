"use client";

import { useRef, useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import Link from "@/lib/AppLink";
import { Select } from "@/lib/ui";
import { ViewTabs } from "@/lib/ui/ViewTabs";
import AnchoredPopover from "@/app/AnchoredPopover";
import { useSectionBarFold } from "@/app/SecondaryNav";
import { SearchControl, toolButton } from "@/app/(app)/(dashboard)/tasks/board/BoardViewControls";
import BotSelectorChip from "@/app/(app)/(dashboard)/tools/_components/BotSelectorChip";
import { useToolsControls, type ToolsChoice, type ToolsPageControls } from "./toolsPageControls";

const TOOLBARS: Record<string, { label: string; foldSteps: number }> = {
  "/bots/skills": { label: "Skills options", foldSteps: 3 },
  "/bots/prompts": { label: "Prompts options", foldSteps: 3 },
  "/bots/memory": { label: "Memory options", foldSteps: 3 },
  "/voice/voices": { label: "TTS options", foldSteps: 3 },
  "/bots": { label: "Bots options", foldSteps: 3 },
  "/ops/services": { label: "Services options", foldSteps: 3 },
  "/avatar/animations": { label: "Animation options", foldSteps: 3 },
  "/avatar/bones": { label: "Bone mapping options", foldSteps: 3 },
  "/settings": { label: "Settings options", foldSteps: 3 },
  "/settings/navigation": { label: "Navigation options", foldSteps: 3 },
  "/ops/schedules": { label: "Schedules options", foldSteps: 3 },
  "/ops/turn-logs": { label: "Turn log options", foldSteps: 3 },
  "/chat/history": { label: "Chat history options", foldSteps: 3 },
  "/studio/media": { label: "Media options", foldSteps: 3 },
  "/ops/approvals": { label: "Approvals actions", foldSteps: 3 },
  "/bots/playground": { label: "Playground options", foldSteps: 3 },
  "/repos": { label: "Repository options", foldSteps: 3 },
  "/repos/files": { label: "File options", foldSteps: 3 },
};

/** Detail pages one segment below a list page that publish their own views (TASK-2168). */
const DETAIL_TOOLBARS: Array<[prefix: string, toolbar: { label: string; foldSteps: number }]> = [
  ["/settings/integrations/", { label: "Integration options", foldSteps: 3 }],
];

/** Exact lookup: hub controls never leak into nested editors/settings pages.
 *  Listed detail pages match one path segment below their list. */
export function toolsPageToolbar(pathname: string) {
  const exact = TOOLBARS[pathname];
  if (exact) return exact;
  for (const [prefix, toolbar] of DETAIL_TOOLBARS) {
    const rest = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : "";
    if (rest && !rest.includes("/")) return toolbar;
  }
  return undefined;
}

function Choice({ choice, segmented }: { choice: ToolsChoice; segmented: boolean }) {
  if (segmented) return (
    <div role="group" aria-label={choice.label} className="flex shrink-0 items-center gap-0.5">
      {choice.options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === choice.value}
          className={toolButton(o.value === choice.value)} onClick={() => choice.onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
  return <label className="block min-w-0 max-w-44 shrink-0">
    <span className="sr-only">{choice.label}</span>
    <Select size="sm" value={choice.value} triggerClassName="touch-hit h-8 min-h-0! px-2.5 text-caption"
      onChange={choice.onChange} options={choice.options} menuZIndex={240}
      menuMinWidth={choice.menuMinWidth} />
  </label>;
}

function FoldedChoices({ choices }: { choices: ToolsChoice[] }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={anchor} type="button" className={`${toolButton(false)} w-8 px-0`}
        aria-label="Filters and sort" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />
      </button>
      <AnchoredPopover anchorRef={anchor} open={open} onClose={() => setOpen(false)} align="right"
        className="floating-glass-surface z-[220] w-64 max-w-[calc(100vw-1rem)] space-y-3 rounded-xl border p-3">
        {choices.map((choice) => (
          <div key={choice.label} className="flex flex-col gap-1.5 text-caption text-white/70">
            {choice.label}<Choice choice={choice} segmented={false} />
          </div>
        ))}
      </AnchoredPopover>
    </>
  );
}

/** The page's views (the choice marked `view`) at the start of the page header row. */
export function ToolsViews({ pathname }: { pathname: string }) {
  const choice = useToolsControls((s) => s.pages[pathname]?.controls.choices?.find((c) => c.view));
  if (!choice) return null;
  return <ViewTabs label={choice.label} idBase={choice.panelIdBase ?? `views${pathname.replace(/\W+/g, "-")}`}
    panel={Boolean(choice.panelIdBase)}
    items={choice.options.map((o) => ({ key: o.value, label: o.label, count: o.count }))}
    value={choice.value} onChange={choice.onChange} />;
}

/** Whether a page publishes anything for the controls side (its views live apart). */
export function hasToolsControls(c: ToolsPageControls | undefined): boolean {
  return Boolean(c && (c.bot || c.search || c.count || c.status || c.actions?.length || c.choices?.some((choice) => !choice.view)));
}

export default function ToolsToolbar({ pathname }: { pathname: string }) {
  const controls = useToolsControls((s) => s.pages[pathname]?.controls);
  const detail = useToolsControls((s) => s.pages[controls?.detailControlsKey ?? ""]?.controls);
  const fold = useSectionBarFold();
  return hasToolsControls(controls) || hasToolsControls(detail)
    ? <ToolsToolbarContent pathname={pathname} controls={controls ?? {}} detail={detail} fold={fold} /> : null;
}

export function ToolsToolbarContent({ pathname, controls, detail, fold }: {
  pathname: string; controls: ToolsPageControls; detail?: ToolsPageControls; fold: number;
}) {
  const choices = (controls.choices ?? []).filter((choice) => !choice.view);
  return (
    <div className="flex min-w-0 items-center gap-1.5" data-tools-controls={pathname}>
      {controls.bot && <div className="min-w-0 max-w-44 shrink-0">
        <BotSelectorChip value={controls.bot.value} onChange={controls.bot.onChange}
          includeInactive={controls.bot.includeInactive} />
      </div>}
      {choices.length > 0 && (fold >= 2 && choices.length > 1
        ? <FoldedChoices choices={choices} />
        : choices.map((choice) => <Choice key={choice.label} choice={choice}
          segmented={Boolean(choice.segmented && fold < 1)} />))}
      {controls.search && <SearchControl key={pathname} query={controls.search.value}
        setQuery={controls.search.onChange} label={controls.search.label} folded={fold >= 3} />}
      {controls.count && <span title={controls.count} className="shrink-0 whitespace-nowrap text-caption text-white/45">
        {controls.count}
      </span>}
      {controls.status && <span role="status" title={controls.status.label}
        className={`shrink-0 whitespace-nowrap rounded-lg px-2 text-caption ${controls.status.className ?? "text-white/65"}`}>
        {controls.status.label}
      </span>}
      {[...(controls.actions ?? []), ...(detail?.actions ?? [])].map(({ label, Icon, onClick, href, disabled, busy, pressed }) => {
        const content = <><Icon className={`h-3.5 w-3.5 shrink-0 ${busy ? "animate-spin" : ""}`} aria-hidden />{fold < 1 && <span>{label}</span>}</>;
        const className = `${toolButton(Boolean(pressed))} ${fold >= 1 ? "w-8 px-0" : ""} disabled:cursor-not-allowed disabled:opacity-45`;
        return href ? <Link key={label} href={href} className={className} aria-label={label} title={label}>{content}</Link>
          : <button key={label} type="button" className={className} aria-label={label} title={label}
            onClick={onClick} disabled={disabled} aria-pressed={pressed}>{content}</button>;
      })}
    </div>
  );
}
