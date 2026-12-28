"use client";

/**
 * AnchorContext — signals that the current chat view was opened via a
 * deep link (`/chat/<bot>?message=<id>`) rather than the normal live-tail
 * mount.
 *
 * Tool-card groups (AgentActivityRow) read this to start collapsed
 * regardless of the user's `chat-tool-card-density` preference. With many
 * tool cards in the loaded window, auto-expanding on every card forces the
 * virtualizer through a flurry of measureElement updates as code blocks /
 * markdown settle — the visible effect is the anchor row "flipping around
 * the page" while the user is trying to read.
 *
 * The flag clears the moment the anchor leaves the URL (user navigates
 * away or clears the `?message=` param), at which point tool cards return
 * to honoring the live preference.
 */

import { createContext, useContext, type ReactNode } from "react";

interface AnchorContextValue {
  anchorMode: boolean;
}

const ANCHOR_OFF: AnchorContextValue = { anchorMode: false };
const ANCHOR_ON: AnchorContextValue = { anchorMode: true };
/** Which part of the anchored message to land on (`&part=`), null for the message itself. */
const AnchorPartContext = createContext<string | null>(null);
const AnchorContext = createContext<AnchorContextValue>(ANCHOR_OFF);

export function AnchorModeProvider({
  anchorMode,
  part,
  children,
}: {
  anchorMode: boolean;
  part: string | null;
  children: ReactNode;
}) {
  return (
    // One value object per mode: a fresh literal per render would re-render
    // every tool-card group on each streamed token (TASK-1339).
    <AnchorContext.Provider value={anchorMode ? ANCHOR_ON : ANCHOR_OFF}>
      <AnchorPartContext.Provider value={part}>{children}</AnchorPartContext.Provider>
    </AnchorContext.Provider>
  );
}

/** Returns true iff the chat surface is rendering an anchored window. */
export function useAnchorMode(): boolean {
  return useContext(AnchorContext).anchorMode;
}

export const useAnchorPart = () => useContext(AnchorPartContext);
