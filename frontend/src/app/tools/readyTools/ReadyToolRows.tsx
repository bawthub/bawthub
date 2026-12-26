import type { ReactNode } from "react";
import { Plus, X } from "lucide-react";
import type { RowText } from "./model";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70";

/** Rows in one column, or three aligned ones on a wide pane. The host is an `@container`. */
export function ToolRows({ children }: { children: ReactNode }) {
  return (
    <ul className="divide-y divide-white/[0.05] @[56rem]:grid @[56rem]:grid-cols-3 @[56rem]:gap-x-6 @[56rem]:divide-y-0">{children}</ul>
  );
}

/** One listed tool: its plain name, what it does or why it can't be used, and one control. */
export function ToolRow({ name, text, error, on = true, narrow = true, children }: {
  name: string;
  text: RowText;
  /** Why its last change didn’t save, in place of the note. */
  error?: string;
  on?: boolean;
  /** Shown on a narrow pane too. */
  narrow?: boolean;
  children: ReactNode;
}) {
  return (
    <li data-tool={name} className={`items-center gap-x-2 py-1.5 ${narrow ? "flex" : "hidden @[56rem]:flex"}`}>
      <span className="min-w-0 flex-1" title={name}>
        <span className={`block text-body font-medium ${on ? "text-white/90" : "text-white/60"}`}>{text.title}</span>
        {error ? <span role="alert" className="block text-caption text-red-300">That didn’t save: {error}</span>
          : text.note && <span className={`block text-caption ${text.problem ? "text-amber-200/80" : "text-white/60"}`}>{text.note}</span>}
      </span>
      {children}
    </li>
  );
}

export function RemoveToolButton({ title, disabled, onClick }: { title: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-label={`Remove ${title}`} title={`Remove ${title}`} disabled={disabled} onClick={onClick}
      className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-white/60 transition-colors hover:bg-white/[0.06] hover:text-white disabled:opacity-40 ${FOCUS}`}>
      <X className="h-4 w-4" aria-hidden />
    </button>
  );
}

/** A small button in a list of rows: 44px high on a narrow pane or a touch screen. */
export const ROW_BUTTON = "inline-flex min-h-11 items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2.5 text-caption text-white/80 "
  + `transition-colors hover:bg-white/[0.08] disabled:opacity-40 @[40rem]:min-h-8 pointer-coarse:min-h-11 ${FOCUS}`;

export function AddToolsButton({ disabled, onClick }: { disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} className={ROW_BUTTON}>
      <Plus className="h-3.5 w-3.5" aria-hidden />Add tools
    </button>
  );
}
