"use client";

import type { ReactNode } from "react";
import { PopupShell } from "./PopupShell";

export type EditorDialogSize = "editor" | "form";

/** Record editor chrome: only the body scrolls; PopupShell owns the frame. */
export function EditorDialog({
  label,
  onClose,
  closeDisabled,
  size = "editor",
  header,
  footer,
  children,
  bodyClassName = "px-4 py-4 sm:px-6",
  zClassName = "z-[100]",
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
  /**
   * Stacking layer. The default sits under the live-events ticker (z-[9995]);
   * a dialog whose header the ticker must never cover passes "z-[9999]", as the
   * full-screen modals do.
   */
  zClassName?: string;
}) {
  return (
    <PopupShell label={label} onClose={onClose} closeDisabled={closeDisabled}
      presentation={size === "editor" ? "workspace" : "content"} zClassName={zClassName}>
      <div className="flex shrink-0 items-center gap-2 border-b border-white/[0.08] px-4 py-3 sm:px-6">{header}</div>
      <div data-popup-prose={size === "form" ? "" : undefined} className={`min-h-0 flex-1 overflow-y-auto overscroll-contain ${bodyClassName}`}>{children}</div>
      {footer ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-white/[0.08] px-4 py-3 sm:px-6">{footer}</div>
      ) : null}
    </PopupShell>
  );
}
