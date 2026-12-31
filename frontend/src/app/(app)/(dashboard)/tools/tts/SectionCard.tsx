import type { ReactNode } from "react";

import type { SaveStatus } from "./useSettingsDraft";

/** One settings group's save state: unsaved badge and result message. Save and
 * Discard live in the window's save bar (TASK-3230). */
export function SaveState({ dirty, status }: { dirty: boolean; status: SaveStatus }) {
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

/** One group of settings in a Voices window. */
export function SectionCard({ title, description, actions, children }: {
  title: string; description: ReactNode; actions?: ReactNode; children: ReactNode;
}) {
  return (
    <section className="rounded-xl border border-white/10 bg-black/20 p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-body font-semibold text-white">{title}</h2>
          <p className="text-caption text-white/55">{description}</p>
        </div>
        {actions}
      </div>
      <div className="mt-3 space-y-4">{children}</div>
    </section>
  );
}

/** Sub-heading inside a group ("Speech and voice", "Pauses"). */
export function SubHeading({ title, hint, actions }: { title: string; hint?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h3 className="text-caption font-semibold uppercase tracking-wide text-white/60">{title}</h3>
        {hint && <p className="text-caption text-white/55">{hint}</p>}
      </div>
      {actions}
    </div>
  );
}

export const fieldInput =
  "w-full rounded-md border border-white/15 bg-slate-950/70 px-2 py-1 text-caption text-white placeholder:text-white/30 focus:border-cyan-300/55 focus:outline-none pointer-coarse:min-h-11";
