"use client";

import type { ReactNode, Ref } from "react";
import { ChevronDown } from "lucide-react";
import InfoTip from "@/app/_components/InfoTip";

// Sizes follow the list's own width (split pane or phone), not the window. The host is an `@container`.
export const CONTEXT_SIZES = [
  "[--gap:14px] [--pad:12px] [--head:48px] [--row:62px] [--field:126px] [--control:44px] [--unit:0px]",
  "@[526px]:[--pad:14px] @[526px]:[--head:50px] @[526px]:[--row:56px] @[526px]:[--field:206px] @[526px]:[--unit:70px]",
  "@[900px]:[--gap:12px] @[900px]:[--row:53px] @[900px]:[--field:184px] @[900px]:[--control:36px]",
  "@[1120px]:[--gap:16px] @[1120px]:[--pad:18px] @[1120px]:[--field:204px]",
].join(" ");

const BOX = "min-w-0 overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--surface-1)]";
const HEAD = "flex min-h-[var(--head)] items-center gap-2.5 bg-white/[0.03] px-[var(--pad)]";
const NUMBER = "text-body font-semibold tabular-nums text-cyan-200";

/** One card of context settings: a numbered title over its rows. */
export function ContextSection({ number, title, blurb, className = "", children }: {
  /** Omitted when the host page leaves sections out, so the numbers never skip. */
  number?: number;
  title: string;
  blurb: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`${BOX} ${className}`}>
      <div className={`${HEAD} border-b border-white/10`}>
        {number ? <b className={NUMBER}>{number}</b> : null}
        <h3 className="text-body font-semibold text-white">{title}</h3>
        <InfoTip label={`About ${title}`} text={blurb} roomy className="-ml-2" />
      </div>
      {children}
    </section>
  );
}

/** A full-width section that folds to its header. Its content stays mounted, so unsaved drafts survive. */
export function ContextFold({ number, title, end, defaultOpen = false, id, ref, children }: {
  number: number;
  title: string;
  /** What the fold holds, readable while it is closed. */
  end?: ReactNode;
  defaultOpen?: boolean;
  id?: string;
  ref?: Ref<HTMLDetailsElement>;
  children: ReactNode;
}) {
  return (
    <details ref={ref} id={id} open={defaultOpen} aria-label={title} className={`group/fold scroll-mt-4 ${BOX}`}>
      <summary className={`${HEAD} cursor-pointer list-none transition hover:bg-white/[0.055] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan-300 [&::-webkit-details-marker]:hidden`}>
        <b className={NUMBER}>{number}</b>
        {/* A long title wraps rather than cutting off what the fold holds. */}
        <h3 className="min-w-0 wrap-anywhere text-body font-semibold text-white">{title}</h3>
        <span className="ml-auto max-w-[60%] shrink-0 truncate text-right text-caption text-white/65">{end}</span>
        <ChevronDown aria-hidden className="h-4 w-4 shrink-0 text-white/60 transition-transform group-open/fold:rotate-180" />
      </summary>
      <div className="border-t border-white/10">{children}</div>
    </details>
  );
}
