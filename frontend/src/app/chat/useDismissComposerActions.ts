"use client";

/**
 * Click-outside + Escape dismissal for the composer actions popup.
 * Effect moved verbatim from ChatUI.tsx (TASK-193 phase 7); lives at the
 * chat root next to Composer.tsx, which renders the popup the listeners
 * dismiss.
 */
import { useEffect, type Dispatch, type RefObject, type SetStateAction } from "react";

export function useDismissComposerActions(
  composerActionsOpen: boolean,
  composerActionsRef: RefObject<HTMLDivElement | null>,
  setComposerActionsOpen: Dispatch<SetStateAction<boolean>>,
) {
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!composerActionsOpen) return;
      const target = event.target as Node;

      // The compact (touch) layout portals the panel to document.body as a
      // bottom sheet, so it is NOT inside composerActionsRef — exempt taps
      // within it or every tile tap would dismiss before its click fires.
      if (target instanceof Element && target.closest("[data-composer-actions-panel]")) {
        return;
      }
      if (composerActionsRef.current && !composerActionsRef.current.contains(target)) {
        setComposerActionsOpen(false);
      }
    };

    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setComposerActionsOpen(false);
    };

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onEscape);
    };
  }, [composerActionsOpen, composerActionsRef, setComposerActionsOpen]);
}
