import { useId, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

/** A full-width, keyboard/touch disclosure. Receipts mount only on request. */
export default function TaskHistoryDisclosure({ label, children, jump, enabled = true }: { label: string; jump?: string; children: ReactNode; enabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  if (!enabled) return <>{children}</>;
  return (
    <section data-task-jump={jump} className="min-w-0 rounded-xl border border-white/10 bg-white/[0.02]">
      <button
        type="button"
        data-jump-open aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-body font-medium text-white/80 transition-colors hover:bg-white/[0.05] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70"
      >
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{label}</span>
        <ChevronDown aria-hidden className={`h-4 w-4 shrink-0 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`} />
      </button>
      <div id={panelId} hidden={!open} className="space-y-3 border-t border-white/8 p-3">
        {open && children}
      </div>
    </section>
  );
}
