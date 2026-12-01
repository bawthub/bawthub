"use client";

import { type ComponentType, type ReactNode, useRef, useState } from "react";
import { MoreHorizontal } from "lucide-react";
import Link from "@/lib/AppLink";
import AnchoredPopover from "@/app/AnchoredPopover";
import { useFoldLadder } from "@/lib/foldLadder";

/**
 * A page's actions (refresh, new, export…), beside its view row (TASK-2173).
 * The toolbar is the only part of the page chrome that folds: labels become
 * icons first, then every action moves into one "⋯" menu. Views never fold.
 */
export interface PageToolbarAction {
  label: string;
  Icon: ComponentType<{ className?: string }>;
  onClick?: () => void;
  href?: string;
  disabled?: boolean;
  busy?: boolean;
}

/** Folding steps: 0 labeled, 1 icons only, 2 "⋯" menu. */
export const PAGE_TOOLBAR_FOLD_STEPS = 2;

const buttonClass = (iconOnly: boolean) =>
  `touch-hit inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-white/10 text-caption text-white/75 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:cursor-not-allowed disabled:opacity-45 ${
    iconOnly ? "w-8" : "px-2.5"
  }`;

function ActionButton({ action, iconOnly, onDone }: { action: PageToolbarAction; iconOnly: boolean; onDone?: () => void }) {
  const { label, Icon, onClick, href, disabled, busy } = action;
  const content = <><Icon className={`h-3.5 w-3.5 shrink-0 ${busy ? "animate-spin" : ""}`} aria-hidden />{!iconOnly && <span>{label}</span>}</>;
  const className = buttonClass(iconOnly);
  if (href) return <Link href={href} className={className} aria-label={label} title={label} onClick={onDone}>{content}</Link>;
  return (
    <button type="button" className={className} aria-label={label} title={label} disabled={disabled} aria-busy={busy || undefined}
      onClick={() => { onClick?.(); onDone?.(); }}>
      {content}
    </button>
  );
}

function OverflowMenu({ label, actions }: { label: string; actions: readonly PageToolbarAction[] }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={anchor} type="button" className={buttonClass(true)} aria-label={`More ${label.toLowerCase()}`}
        title={`More ${label.toLowerCase()}`} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <MoreHorizontal className="h-4 w-4" aria-hidden />
      </button>
      <AnchoredPopover anchorRef={anchor} open={open} onClose={() => setOpen(false)} align="right"
        className="floating-glass-surface z-[220] flex w-56 max-w-[calc(100vw-1rem)] flex-col gap-1 rounded-xl border p-2">
        {actions.map((action) => (
          <div key={action.label} className="[&>*]:w-full [&>*]:justify-start">
            <ActionButton action={action} iconOnly={false} onDone={() => setOpen(false)} />
          </div>
        ))}
      </AnchoredPopover>
    </>
  );
}

export function PageToolbar({ label, actions }: {
  /** Accessible name, e.g. "Approvals actions". */
  label: string;
  actions: readonly PageToolbarAction[];
}) {
  const box = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const fold = useFoldLadder(box, row, actions.length ? PAGE_TOOLBAR_FOLD_STEPS : 0);
  if (!actions.length) return null;
  return (
    <div ref={box} role="toolbar" aria-label={label} className="flex min-w-8 flex-1 justify-end" data-page-toolbar-fold={fold}>
      <div ref={row} className="flex shrink-0 items-center gap-1.5">
        {fold >= 2
          ? <OverflowMenu label={label} actions={actions} />
          : actions.map((action) => <ActionButton key={action.label} action={action} iconOnly={fold >= 1} />)}
      </div>
    </div>
  );
}

/**
 * The row at the top of a page's content: views on the left, toolbar on the
 * right. On a phone the toolbar takes its own row under the views.
 */
export function ViewBar({ views, toolbar }: { views: ReactNode; toolbar?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center" data-view-bar>
      <div className="min-w-0 max-w-full sm:shrink">{views}</div>
      {toolbar}
    </div>
  );
}
