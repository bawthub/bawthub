import type { LucideIcon } from "lucide-react";
import { toolChipColorStyle } from "@/lib/toolChipColors";
import type { ToolMeta } from "./toolRegistry";

/**
 * Tool-type header chip (Bash, Read, tasks_get, …). Its text color comes from
 * the family's `--tool-chip-*` variable (TASK-1999); inside `.tool-card-head`
 * the fill is the family's saved background, else derived from that color, and
 * the Agent border follows the text color. Settings →
 * Appearance renders this same component for its live previews.
 */
export default function ToolTypeChip({ meta, icon: Icon, name, narrowName, framed }: {
  meta: ToolMeta;
  icon: LucideIcon;
  name: string;
  /** Shorter label shown on a narrow card; screen readers keep `name`. */
  narrowName?: string;
  /** Agent/Workflow container header: the chip keeps its frame border. */
  framed?: boolean;
}) {
  return (
    <span
      data-tool-chip
      style={toolChipColorStyle(meta.family)}
      // mr-1: a little more room before the title than the header's own gap;
      // a capped chip gives up those 4px itself, so a narrow title keeps its room.
      className={`mr-1 inline-flex min-w-0 max-w-[calc(45%-0.25rem)] shrink-0 items-center gap-1 rounded-[6px] px-2 py-0.5 text-tool-header font-semibold ${meta.tintBg} ${meta.tintText} ${framed ? `border ${meta.tintBorder}` : ""}`}
    >
      {/* Tool-type chip hue (Bash emerald, Read sky, Edit amber, …) restored
          in TASK-1979 r5; the card rim still carries outcome. */}
      <Icon className="h-2.5 w-2.5 shrink-0 opacity-80" />
      <span className={narrowName ? "truncate @max-[28rem]/tool-card:sr-only" : "truncate"} title={name}>{name}</span>
      {narrowName && <span aria-hidden="true" title={name} className="hidden truncate @max-[28rem]/tool-card:inline">{narrowName}</span>}
    </span>
  );
}
