"use client";

import { useId } from "react";
import ContinuousDiffViewer, { type ContinuousDiffViewerProps } from "./ContinuousDiffViewer";
import DiffOverlay from "./DiffOverlay";

/**
 * Overlay shell for the continuous diff document. Narrow screens get an
 * edge-to-edge, full-height sheet (dvh + safe-area insets); wider screens get a
 * large centered panel. Owns body scroll lock, focus trap, Escape (after any
 * inner sheet/menu has handled it) and focus return. The page underneath is
 * never scrolled, so dismissing returns the reader to where they were.
 *
 * Floating panel only when the screen is both wide and tall (the long
 * arbitrary media variant below); phones in either orientation keep the
 * edge-to-edge sheet. Classes stay literal so Tailwind can scan them.
 */
export interface DiffDocumentModalProps extends Omit<ContinuousDiffViewerProps, "onClose" | "titleId"> {
  onClose: () => void;
}

export default function DiffDocumentModal({ onClose, ...viewerProps }: DiffDocumentModalProps) {
  const titleId = useId();
  return (
    <DiffOverlay titleId={titleId} onClose={onClose}>
      <ContinuousDiffViewer {...viewerProps} titleId={titleId} onClose={onClose} />
    </DiffOverlay>
  );
}
