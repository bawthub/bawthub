"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useFocusTrap } from "./useFocusTrap";
import { lockOverlayScroll } from "@/lib/ui/overlayScrollLock";
import { useBackClosesViewer } from "@/lib/navigationGuard";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";

/** Shared nested-safe shell; React portal presses must stop before the outer diff. */
export default function DiffOverlay({ titleId, onClose, children }: {
  titleId: string; onClose: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref);
  useOverlayEscape(true, onClose, { modal: true });
  useBackClosesViewer();
  useEffect(() => {
    const release = lockOverlayScroll(document.body);
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus({ preventScroll: true });
    return release;
  }, []);
  if (typeof document === "undefined") return null;
  return createPortal(
    <div className="fixed inset-0 z-popup flex items-stretch justify-center bg-slate-950/75 [@media(min-width:640px)_and_(min-height:600px)]:items-center [@media(min-width:640px)_and_(min-height:600px)]:p-4"
      onMouseDown={(event) => { event.stopPropagation(); if (event.target === event.currentTarget) onClose(); }}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="flex h-dvh w-full flex-col overflow-hidden bg-slate-950 pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] pt-[env(safe-area-inset-top)] outline-none [@media(min-width:640px)_and_(min-height:600px)]:h-[min(92dvh,72rem)] [@media(min-width:640px)_and_(min-height:600px)]:max-w-[min(96rem,calc(100vw-2rem))] [@media(min-width:640px)_and_(min-height:600px)]:rounded-xl [@media(min-width:640px)_and_(min-height:600px)]:border [@media(min-width:640px)_and_(min-height:600px)]:border-white/10 [@media(min-width:640px)_and_(min-height:600px)]:p-0 [@media(min-width:640px)_and_(min-height:600px)]:shadow-2xl">
        {children}
      </div>
    </div>, document.body,
  );
}
