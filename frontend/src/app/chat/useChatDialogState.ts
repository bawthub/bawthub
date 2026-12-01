"use client";

/**
 * Chat-root dialog state: the attachment lightbox (TASK-230: hoisted out of
 * MessageItem so arrow keys cycle one message's attachments and only one
 * lightbox is ever mounted) plus the system-prompt editor and persona
 * switcher.
 *
 * Every opener/closer keeps one identity: they are passed to memoized
 * MessageItem and Composer, which must not re-render per streamed token
 * (TASK-1339).
 */
import { useCallback, useState } from "react";
import type { MessageAttachment } from "./useChatStore";

export interface LightboxState {
  attachments: MessageAttachment[];
  index: number;
}

export function useChatDialogState() {
  const [lightbox, setLightbox] = useState<LightboxState | null>(null);
  const openLightbox = useCallback((attachments: MessageAttachment[], index: number) => {
    setLightbox({ attachments, index });
  }, []);
  const closeLightbox = useCallback(() => setLightbox(null), []);
  const [systemPromptEditorOpen, setSystemPromptEditorOpen] = useState(false);
  const [personaSwitcherOpen, setPersonaSwitcherOpen] = useState(false);
  const openSystemPromptEditor = useCallback(() => setSystemPromptEditorOpen(true), []);
  const openPersonaSwitcher = useCallback(() => setPersonaSwitcherOpen(true), []);
  return {
    lightbox, openLightbox, closeLightbox,
    systemPromptEditorOpen, setSystemPromptEditorOpen, openSystemPromptEditor,
    personaSwitcherOpen, setPersonaSwitcherOpen, openPersonaSwitcher,
  };
}
