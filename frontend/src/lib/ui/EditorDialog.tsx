"use client";

import type { ReactNode } from "react";
import { useBackClosesViewer } from "@/lib/navigationGuard";
import { PopupShell, type PopupPresentation } from "./PopupShell";

/**
 * "editor": a wide, full-height work surface for long text or many fields.
 * "wide": a list or table that needs a whole page's width, as tall as its rows.
 * "form": ordinary fields at a comfortable desktop width.
 * "compact": a few values or a short form that sets its own width.
 */
export type EditorDialogSize = "editor" | "wide" | "form" | "compact";

const PRESENTATION: Record<EditorDialogSize, PopupPresentation> = { editor: "workspace", wide: "wide", form: "form", compact: "content" };

/**
 * Record editor chrome: only the body scrolls; PopupShell owns the frame. The
 * browser's Back does what Escape does: `onClose`, or nothing while `closeDisabled`.
 */
export function EditorDialog({
  label,
  onClose,
  closeDisabled,
  size = "editor",
  header,
  footer,
  children,
  bodyClassName = "px-4 py-4 sm:px-6",
  ownAddress = false,
}: {
  /** Accessible name of the dialog. */
  label: string;
  onClose: () => void;
  closeDisabled?: boolean;
  size?: EditorDialogSize;
  header: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  bodyClassName?: string;
  /** Opening it added a step to the address, so Back closes it by leaving that step. */
  ownAddress?: boolean;
}) {
  useBackClosesViewer(!ownAddress);
  return (
    <PopupShell label={label} onClose={onClose} closeDisabled={closeDisabled}
      presentation={PRESENTATION[size]}>
      <div className="flex shrink-0 items-center gap-2 border-b border-white/[0.08] px-4 py-3 sm:px-6">{header}</div>
      {/* Never data-popup-prose here: that caps paragraphs, and would squeeze every field with them. */}
      <div className={`min-h-0 flex-1 overflow-y-auto overscroll-contain ${size === "editor" ? "" : "[overflow-wrap:anywhere]"} ${bodyClassName}`}>{children}</div>
      {footer ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-white/[0.08] px-4 py-3 sm:px-6">{footer}</div>
      ) : null}
    </PopupShell>
  );
}
