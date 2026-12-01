import { ArrowDownToLine, Maximize2 } from "lucide-react";
import { usePreference } from "@/lib/preferences";
import { SettingsSegmentRow } from "@/lib/ui";
import { MenuSwitchRow } from "./ComposerMenuSections";
import { useToolCollapseMotion } from "./toolCollapseMotion";
import { DEFAULT_TOOL_CARD_DENSITY, TOOL_CARD_DENSITY_KEY, TOOL_CARD_DENSITY_OPTIONS, type ToolCardDensity } from "./toolCardDensity";

export function ToolCardDisplayControls() {
  const [density, setDensity] = usePreference<ToolCardDensity>(TOOL_CARD_DENSITY_KEY, DEFAULT_TOOL_CARD_DENSITY);
  const [motion, setMotion] = useToolCollapseMotion();
  return <>
    <SettingsSegmentRow icon={Maximize2} label="Tool cards" options={TOOL_CARD_DENSITY_OPTIONS} value={density} onChange={setDensity} />
    <MenuSwitchRow icon={ArrowDownToLine} label="Collapse animation" checked={motion} onChange={setMotion} />
  </>;
}
