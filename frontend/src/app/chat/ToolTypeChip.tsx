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
export default function ToolTypeChip({ meta, icon: Icon, name, framed, plain = false }: {
  meta: ToolMeta;
  icon: LucideIcon;
  name: string;
  /** Agent/Workflow container header: the chip keeps its frame border. */
  framed?: boolean;
  /** TASK-3062: a work-list row names the tool as dim text, without the pill. */
  plain?: boolean;
}) {
  if (plain) return (
    <span data-tool-chip data-tool-chip-plain className="inline-flex min-w-0 max-w-[30%] shrink-0 items-center gap-1 text-caption text-white/45">
      <Icon className="h-2.5 w-2.5 shrink-0 opacity-80" aria-hidden="true" />
      <span className="truncate" title={name}>{name}</span>
    </span>
  );
  return (
    <span
      data-tool-chip
      style={toolChipColorStyle(meta.family)}
      className={`inline-flex min-w-0 max-w-[45%] shrink-0 items-center gap-1 rounded-[6px] px-2 py-0.5 text-tool-header font-semibold ${meta.tintBg} ${meta.tintText} ${framed ? `border ${meta.tintBorder}` : ""}`}
    >
      {/* Tool-type chip hue (Bash emerald, Read sky, Edit amber, …) restored
          in TASK-1979 r5; the card rim still carries outcome. */}
      <Icon className="h-2.5 w-2.5 shrink-0 opacity-80" />
      <span className="truncate" title={name}>{name}</span>
    </span>
  );
}
