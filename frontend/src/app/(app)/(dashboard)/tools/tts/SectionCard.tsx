import { createContext, useContext, useState, type ReactNode } from "react";
import { AudioLines, ChevronDown } from "lucide-react";

import type { SaveStatus } from "./useSettingsDraft";

type SaveProps = {
  dirty: boolean;
  status: SaveStatus;
  onSave: () => void;
  onDiscard: () => void;
  label: string;
};

/** Per-section save state: unsaved badge and result message. Save and Discard
 * live in the page save bar (TASK-3230); the props stay for its callers. */
export function SaveControls({ dirty, status }: SaveProps) {
  const saving = status.state === "saving";
  return (
    <div className="flex flex-wrap items-center gap-2">
      {status.message && (
        <p
          role={status.state === "error" ? "alert" : "status"}
          className={`text-caption ${status.state === "error" ? "text-rose-300" : "text-emerald-300/70"}`}
        >
          {status.message}
        </p>
      )}
      {(dirty || saving) && <span className="text-caption text-amber-200/70">Unsaved changes</span>}
    </div>
  );
}

type CardProps = {
  title: string;
  description: ReactNode;
  badge?: ReactNode;
  actions?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
};

/** TASK-3711: inside a Voices tool dialog a section is the dialog's whole body, so always open. */
export const SectionCardOpen = createContext(false);

/** One provider section: collapsible header with its own actions. */
export function SectionCard({ title, description, badge, actions, defaultOpen = false, children }: CardProps) {
  const pinned = useContext(SectionCardOpen);
  const [toggled, setOpen] = useState(defaultOpen);
  const open = pinned || toggled;
  return (
    <section className="rounded-xl border border-white/10 bg-black/20 p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          disabled={pinned}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-body font-semibold text-white">{title}</h2>
              {badge}
            </div>
            <p className="text-caption text-white/55">{description}</p>
          </div>
          {!pinned && <ChevronDown className={`h-4 w-4 shrink-0 text-white/50 transition-transform ${open ? "" : "-rotate-90"}`} />}
        </button>
        {actions}
      </div>
      {open && <div className="mt-3 space-y-4">{children}</div>}
    </section>
  );
}

/** Opens the catalog browser. Lives in the card header (the actions slot),
 *  so it is reachable while the card is collapsed (TASK-1767). */
export function AddVoiceButton({ provider, onClick }: { provider: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-label={`Add ${provider} voice`}
      className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-violet-300/35 bg-violet-500/12 px-2.5 py-1.5 text-caption text-violet-100 hover:bg-violet-500/20 sm:min-h-0">
      <AudioLines className="h-3.5 w-3.5" /> Add voice
    </button>
  );
}

/** Sub-heading inside a section ("Settings", "Voices"). */
export function SubHeading({ title, hint, actions }: { title: string; hint?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h3 className="text-caption font-semibold uppercase tracking-wide text-white/60">{title}</h3>
        {hint && <p className="text-caption text-white/45">{hint}</p>}
      </div>
      {actions}
    </div>
  );
}
