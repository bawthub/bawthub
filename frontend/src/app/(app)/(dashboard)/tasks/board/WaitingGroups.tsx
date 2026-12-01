import { useId, useState, type ReactNode } from "react";
import { ChevronDown, CircleHelp, Globe, Power, Rocket } from "lucide-react";
import { usePagedCards } from "./BoardColumn";
import { groupWaiting, WAIT_GROUPS, type WaitGroup } from "./waitingGroups";
import type { AllTasksRow } from "../_components/useTasksGrid";

const ICONS = { decision: CircleHelp, restart: Power, release: Rocket, external: Globe };

function WaitingGroup({ group, items, renderItem }: {
  group: WaitGroup;
  items: readonly AllTasksRow[];
  renderItem: (task: AllTasksRow) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const Icon = ICONS[group.id];
  const { shown, more } = usePagedCards(items, 8);
  const attention = group.id === "decision" && items.length > 0;
  return (
    <div className={attention ? "rounded-xl border border-amber-400/25 bg-amber-400/[0.06]" : "rounded-xl border border-white/[0.08] bg-white/[0.02]"}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-xl px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/60 hover:bg-white/[0.05]"
      >
        <Icon className={`h-4 w-4 shrink-0 ${attention ? "text-amber-300" : "text-white/55"}`} aria-hidden />
        <span className="min-w-0 flex-1">
          <span className={`block text-label font-semibold ${attention ? "text-amber-100" : "text-white/85"}`}>{group.label}</span>
          {!open && items[0] && <span className="block truncate text-caption text-white/65" title={items[0].title}>{items[0].title}</span>}
        </span>
        <span className="shrink-0 rounded-md bg-white/[0.08] px-1.5 text-caption tabular-nums text-white/80">{items.length}</span>
        <ChevronDown className={`h-4 w-4 shrink-0 text-white/60 motion-safe:transition-transform ${open ? "" : "-rotate-90"}`} aria-hidden />
      </button>
      <div id={id} hidden={!open} className="space-y-2 px-2 pb-2">
        {open && shown.map(renderItem)}
        {open && !items.length && <p className="px-2 py-2 text-caption text-white/60">No tasks waiting here.</p>}
        {open && more && <div className="grid">{more}</div>}
      </div>
    </div>
  );
}

export function WaitingGroups({ items, operator, renderItem }: {
  items: readonly AllTasksRow[];
  operator: string;
  renderItem: (task: AllTasksRow) => ReactNode;
}) {
  const groups = groupWaiting(items, operator);
  return WAIT_GROUPS.map((group) => <WaitingGroup key={group.id} group={group} items={groups[group.id]} renderItem={renderItem} />);
}
