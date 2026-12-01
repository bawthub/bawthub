import type { ReactNode } from "react";
import { PopupShell } from "@/lib/ui/PopupShell";
import { X } from "lucide-react";

export default function MediaDialog({ title, children, onClose }: {
  title: string; children: ReactNode; onClose: () => void;
}) {
  return (
    <PopupShell label={title} onClose={onClose} overlayClassName="bg-black/75" panelClassName="!bg-slate-950">
      <div className="min-h-0 overflow-y-auto">
        <header className="flex items-center gap-2 border-b border-white/10 px-3">
          <h2 className="min-w-0 flex-1 truncate text-body font-semibold">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close dialog" className="flex h-11 w-11 shrink-0 items-center justify-center rounded hover:bg-white/10 focus-visible:outline focus-visible:outline-sky-300"><X size={18} /></button>
        </header>
        {children}
      </div>
    </PopupShell>
  );
}
