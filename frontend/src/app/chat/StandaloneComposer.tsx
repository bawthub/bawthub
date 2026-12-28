"use client";

/**
 * StandaloneComposer — the shared chat input bar (Composer) usable OUTSIDE
 * ChatUI (TASK-426).
 *
 * The avatar page (and any future host) reuses the exact same composer +
 * send pipeline as the main chat instead of hand-rolling its own prompt box
 * and `startStream` call. This wrapper supplies the ChatUI-only scaffolding
 * (scroll-follow glue, resume controller, message-list refs, status-popover
 * data) with safe stubs, and wires the genuinely shared pieces —
 * `useImageAttachments` + `useSendMessage` — internally.
 *
 * Result: submission goes through the identical path (optimistic insert,
 * image upload-first, `chatStream.startStream`), and the embedded
 * ChatVoiceEngine drives the SAME streaming TTS the chat uses — no
 * divergent voice or submit code on the avatar page.
 *
 * Composer.tsx itself is untouched: the chat path keeps passing its real
 * scroll/refs/status props, so its INP-critical behavior is unchanged.
 */

import React, { useRef, useState } from "react";
import { useInjectUserPrefix } from "./chatPreferences";
import { useChatVoicePrefs } from "./voice/useChatVoicePrefs";
import { useTouchDevice } from "./viewport/useTouchDevice";
import { useDismissComposerActions } from "./useDismissComposerActions";
import { useImageAttachments } from "./useImageAttachments";
import { useSavedAttachments } from "./savedAttachments";
import { useChatDraftSetter } from "./useChatUiStore";
import { useChatStore } from "./useChatStore";
import { useChatStream } from "./stream/ChatStreamContext";
import { useSendMessage } from "./stream/useSendMessage";
import { useStopReply } from "./turns/useAbortTurns";
import Composer from "./Composer";
import type { Message } from "./useChatStore";
import { isAgentBot, useBotBySlug } from "@/lib/useBots";
import { useDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";
import { CHAT_DEBUG_FORMAT } from "./chatDebug";

// Stable empty references so the memoized Composer doesn't re-render on
// identity churn from inline literals.
const EMPTY_MESSAGES: Message[] = [];
const noop = () => {};

export interface StandaloneComposerProps {
  selectedBot: string;
  selectedUser: string | null;
  /** Show the Composer's streaming-voice toggle. Default true. The avatar
   *  drives its own always-on voice, so it passes false. */
  showStreamingVoiceButton?: boolean;
  /** Show the mic and call controls; defaults to showStreamingVoiceButton. */
  showCallControls?: boolean;
  /** Show the composer's own bot picker. Default true. */
  showBotPicker?: boolean;
  /** Fill the host's full width instead of the composer's default
   *  max-w-3xl centered layout. Docked hosts (e.g. the Relay grid docked
   *  composer) pass true so the bar stretches edge-to-edge in its parent. */
  fullWidth?: boolean;
}

/**
 * Renders the shared Composer wired to the shared send pipeline, with all
 * ChatUI-specific scroll/history/status scaffolding stubbed out.
 */
export default function StandaloneComposer({
  selectedBot,
  selectedUser,
  showStreamingVoiceButton = true,
  showCallControls,
  showBotPicker = true,
  fullWidth = false,
}: StandaloneComposerProps): React.ReactElement {
  const { bot } = useBotBySlug(selectedBot);
  const botColor = bot?.color ?? null;
  const isAgent = isAgentBot(bot);

  const isTouchDevice = useTouchDevice();
  const chatStream = useChatStream();
  const imageAttach = useImageAttachments(selectedBot, { allowFiles: true });
  useSavedAttachments(selectedBot, selectedUser);
  const setInputValue = useChatDraftSetter(selectedBot);

  // Settings toggles — share the same preference keys as the chat composer so
  // a user's choices carry across surfaces.
  const [injectUserPrefix, setInjectUserPrefix] = useInjectUserPrefix();
  const { enabled: ttsMode } = useChatVoicePrefs(selectedBot);
  const [chatDebugOn, setChatDebugOn] = useDevicePreference(DEVICE_PREF_KEYS.chatDebug, CHAT_DEBUG_FORMAT);

  // Real SSE connection status from the shared store (defaults "connected");
  // hardcoding it would make the status dot falsely read "Connection lost".
  const sseStatus = useChatStore((s) => s.sseStatus);

  // Composer-owned refs (ChatUI owns these; here they're local).
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const composerActionsRef = useRef<HTMLDivElement | null>(null);
  const statusPopupRef = useRef<HTMLDivElement | null>(null);
  const [composerActionsOpen, setComposerActionsOpen] = useState(false);
  useDismissComposerActions(composerActionsOpen, composerActionsRef, setComposerActionsOpen);

  const handleSend = useSendMessage({
    selectedBot,
    selectedUser: selectedUser ?? "",
    isAgentBot: isAgent,
    injectUserPrefix,
    ttsMode,
    isTouchDevice,
    imageAttach,
    chatStream,
    setInputValue,
    setIsLoading: noop,
    // unlockAndFollow / textareaRef are chat-only; the
    // hook no-ops them when omitted. textareaRef is passed for desktop
    // post-send refocus.
    textareaRef,
  });

  const handleAbortAgent = useStopReply({
    selectedBot, selectedUser: selectedUser ?? "", isAgentBot: isAgent, chatStream,
  });

  return (
    <Composer
      selectedBot={selectedBot}
      selectedUser={selectedUser}
      botColor={botColor}
      isTouchDevice={isTouchDevice}
      compactComposer={isTouchDevice}
      showStreamingVoiceButton={showStreamingVoiceButton}
      showCallControls={showCallControls}
      showBotPicker={showBotPicker}
      fullWidth={fullWidth}
      isLoading={false}
      isLoadingHistory={false}
      sseStatus={sseStatus}
      messages={EMPTY_MESSAGES}
      injectUserPrefix={injectUserPrefix}
      setInjectUserPrefix={setInjectUserPrefix}
      isAgentBot={isAgent}
      chatDebugOn={chatDebugOn}
      setChatDebugOn={setChatDebugOn}
      setIsComposerFocused={noop}
      onComposerFocus={noop}
      onUserTyping={noop}
      textareaRef={textareaRef}
      fileInputRef={fileInputRef}
      composerActionsRef={composerActionsRef}
      statusPopupRef={statusPopupRef}
      imageAttach={imageAttach}
      composerActionsOpen={composerActionsOpen}
      setComposerActionsOpen={setComposerActionsOpen}
      handleSend={handleSend}
      submitMode="send"
      // Standalone hosts never carry a thread binding (no sessionId passed
      // to useSendMessage above), so plain handleSend IS the continuous path.
      onNewThread={() => void handleSend("/new")}
      handleAbortAgent={handleAbortAgent}
      hasActivePersona={false}
    />
  );
}
