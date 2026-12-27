import { useEffect, useRef, type ComponentType, type ReactNode } from "react";

/** One setup step: its title and line, then the work in the dashed box. */
export function StepFrame({ eyebrow, title, description, icon: Icon, iconOnPhones = true, showProblem = false, children }: {
  eyebrow: string;
  title: string;
  description: string;
  icon: ComponentType<{ className?: string }>;
  iconOnPhones?: boolean;
  /** The new title comes with an error or warning: bring that into view instead of the top. */
  showProblem?: boolean;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const seen = useRef(title);
  useEffect(() => {
    if (seen.current === title) return;
    seen.current = title;
    const element = heading.current;
    element?.focus({ preventScroll: true });
    const problem = showProblem ? element?.parentElement?.querySelector("[data-setup-problem]") : null;
    if (problem) problem.scrollIntoView({ block: "center" });
    else element?.closest("main")?.scrollTo?.({ top: 0 });
  }, [title, showProblem]);
  return (
    <div className="flex flex-1 flex-col">
      <div className={`mb-6 h-12 w-12 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-cyan-200 ${iconOnPhones ? "flex" : "hidden sm:flex"}`}>
        <Icon className="h-6 w-6" />
      </div>
      <p className="mb-2 text-body font-medium uppercase tracking-[0.18em] text-cyan-200/80">{eyebrow}</p>
      <h2 ref={heading} tabIndex={-1} className="max-w-2xl text-heading font-semibold text-white/90 outline-none sm:text-display">{title}</h2>
      <p className="mt-3 max-w-2xl text-reading leading-7 text-white/65">{description}</p>
      <div className="mt-8 rounded-xl border border-dashed border-white/15 bg-white/[0.025] p-5 sm:p-6">{children}</div>
    </div>
  );
}
