import type { LucideIcon } from "lucide-react";
import clsx from "clsx";

/** A Home section with nothing in it, on a wide screen: one line, so the page keeps its shape (TASK-4469). */
export function HomeIdleLine({ icon: Icon, title, text, className }: {
  icon: LucideIcon;
  title: string;
  /** Null until it is known that there is nothing. */
  text: string | null;
  className?: string;
}) {
  return (
    <section aria-label={title} className={clsx("flex min-h-[50px] min-w-0 items-center gap-2.5 rounded-2xl border border-white/10 bg-slate-900/60 px-4", className)}>
      <Icon className="h-4 w-4 shrink-0 text-slate-300" aria-hidden />
      <h2 className="text-label font-semibold uppercase tracking-[0.12em] text-white/85">{title}</h2>
      <span className="ml-auto min-w-0 truncate text-label text-slate-300">{text}</span>
    </section>
  );
}
