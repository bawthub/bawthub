import { ArrowDownToLine, Maximize2 } from "lucide-react";
import { usePreference } from "@/lib/preferences";
import { MenuSwitchRow } from "./ComposerMenuSections";
import { useToolCollapseMotion } from "./toolCollapseMotion";
import { DEFAULT_TOOL_CARD_DENSITY, TOOL_CARD_DENSITY_KEY, TOOL_CARD_DENSITY_OPTIONS, type ToolCardDensity } from "./toolCardDensity";
import { TOOL_CARD_SHORTCUT_LABEL } from "./toolCardShortcut";

/** Display tab: the less frequent tool card setting (the view itself lives in the quick row). */
export function ToolCardDisplayControls() {
  const [motion, setMotion] = useToolCollapseMotion();
  return <MenuSwitchRow icon={ArrowDownToLine} label="Collapse animation" checked={motion} onChange={setMotion} />;
}

/** TASK-2784: the tool card view (Min/Med/Full) at the top of the composer menu, one tap after opening. */
export function ToolCardQuickSegment() {
  const [density, setDensity] = usePreference<ToolCardDensity>(TOOL_CARD_DENSITY_KEY, DEFAULT_TOOL_CARD_DENSITY);
  return (
    <div role="group" aria-label="Tool cards" title={`Tool cards (${TOOL_CARD_SHORTCUT_LABEL} cycles)`}
      className="flex min-w-0 items-center gap-1.5">
      <Maximize2 className="h-3.5 w-3.5 flex-shrink-0 text-white/60" aria-hidden />
      <span className="whitespace-nowrap text-caption text-white/70">Tool cards</span>
      <div className="inline-flex items-center gap-0.5 rounded-md border border-white/10 bg-white/[0.04] p-0.5">
        {TOOL_CARD_DENSITY_OPTIONS.map((opt) => (
          <button key={opt.value} type="button" onClick={() => setDensity(opt.value)}
            title={`${opt.title} (${TOOL_CARD_SHORTCUT_LABEL} cycles)`} aria-pressed={density === opt.value}
            className={`min-h-7 min-w-9 whitespace-nowrap rounded px-1.5 text-caption font-medium transition-colors ${
              density === opt.value ? "bg-cyan-400/20 text-cyan-200" : "text-white/55 hover:text-white/90"
            }`}>
            {opt.label}
          </button>
        ))}
      </div>
    </div>
  );
}
