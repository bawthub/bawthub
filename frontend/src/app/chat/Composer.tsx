"use client";

import type { SendMessageOptions, SendResult } from "./stream/sendOptions";
import React, { useCallback, useEffect, useRef } from "react";
import ComposerStopButton from "./ComposerStopButton";
import { emitAppEvent } from "@/lib/appEvents";
import { blurActiveTouchInput } from "./composerTouch";
import ComposerClearButton from "./ComposerClearButton";
import { QueuedEditBar } from "./QueuedEditBar";
import ComposerNewChatButton from "./ComposerNewChatButton";
import { useComposerSubmitPending } from "./stream/useComposerSubmitPending";
import BotDropdown from "../BotDropdown";
import ThreadSwitcher from "./ThreadSwitcher";
import ImagePreviewStrip from "./ImagePreviewStrip";
import ComposerMenus from "./ComposerMenus";
import StatusActionsPopover from "./StatusActionsPopover";
import QuickContinuityControls from "./QuickContinuityControls";
import ComposerSubmitAction, { type ComposerSendChoice } from "./ComposerSubmitAction";
import ChatVoiceEngine from "./voice/ChatVoiceEngine";
import { useActionShortcutLabel } from "@/lib/navigation/useActionShortcutLabel";
import { VoiceStopControl } from "./voice/VoiceStopButton";
import { stopVoice, useVoicePlaybackStore, useVoicePlaying } from "./voice/voicePlaybackStore";
import ComposerStatusWidgets from "./ComposerStatusWidgets";
import PlaybackQueueButton from "./voice/PlaybackQueueButton";
import ComposerTurnStatus from "./ComposerTurnStatus";
import ComposerContextRing from "./ComposerContextRing";
import ComposerAttachButton from "./ComposerAttachButton";
import { COMPOSER_ICON_BUTTON } from "./composerRowStyles";
import ComposerDictationButton from "../dictation/ComposerDictationButton";
import { announceComposerSubmit } from "../dictation/useDictation";
import { AutoSendCancel, AutoSendStatus, useAutoSend } from "../dictation/AutoSendControls";
import ComposerCallButton from "./ComposerCallButton";
import { CallBotColor } from "./callLight";
import { useComposerCall } from "./useComposerCall";
import { useComposerPresenceReport } from "./callComposerPresence";
import { useBotInUse } from "../callWindows/botInUse";
import { useVoiceConfigured } from "../VoiceCapability";
import { useComposerSlash } from "./useComposerSlash";
import { useChatPaneActions } from "./useChatPaneActions";
import { useDirectMessage } from "./directMessage/useDirectMessage";
import DirectMessageBar from "./directMessage/DirectMessageBar";
import { useVoiceCallControls } from "../voiceCallControls";
import { recipientOptionId } from "./directMessage/RecipientMenu";
import { useChatStore, type Message } from "./useChatStore";
import { useTurnActive } from "./turns/useTurnActive";
import { selectBotStopping, useStopRequests, type StopProvenance } from "./turns/stopTurn";
import { useQueuedComposer } from "./useQueuedComposer";
import { useQueuedEditAttachments } from "./useQueuedEditAttachments";
import { useTouchComposerResizeFollow } from "./useTouchComposerResizeFollow";
import { useContinuitySetting } from "./settings/useContinuitySetting";
import type { useImageAttachments } from "./useImageAttachments";
import { useThreadSwitcherControl } from "./useThreadSwitcherControl";
import { useComposerPrivateChat } from "./threads/useStartPrivateChat";
import type { ComposerSubmitMode } from "./stream/steerCaps";
import { useComposerMediaTiles } from "./useComposerMediaTiles";
import { laneKey } from "./sideChat/sideChatStore";
import type { SideChatView } from "./sideChat/useSideChat";
import { LANE_NAME } from "./sideChat/lanes";

/**
 * The chat composer / input bar.
 *
 * Extracted from `ChatUI.tsx` (TASK-232) — the entire Input Bar JSX
 * subtree (~500 lines).  State model:
 *
 *   - the draft text lives in the chat-UI store and is subscribed to HERE,
 *     not in ChatUI. This is INP-critical: the draft changes per keystroke,
 *     and when ChatUI subscribed to it (the pre-fix layout) every character
 *     re-rendered the whole 3k-line chat tree, including the unmemoized
 *     MessageList — ~1.3s keyboard INP on long conversations. ChatUI clears
 *     the draft via `useChatDraftSetter` and reads it at send time via
 *     `getChatDraft()`, neither of which subscribes.
 *   - `isComposerFocused` lives in ChatUI (scroll glue effects depend on it).
 *   - `composerActionsOpen` lives in ChatUI (click-outside listener).
 *
 * The compact (`compactComposer`) branch now differs from the full
 * branch only in whether the leading bot dropdown + image-attach button
 * render.  The status / actions popover (which used to be copy-pasted
 * across both branches) was extracted to `StatusActionsPopover.tsx` in
 * TASK-234.
 */
export interface ComposerProps {
  // Identity / status
  selectedBot: string;
  /** sessionId: the thread shown above the composer, when one is open. */
  selectedUser: string | null; sessionId?: string | null;
  /** The thread shown above is a private chat. */
  isPrivate?: boolean;
  botColor: string | null;
  isTouchDevice: boolean;
  compactComposer: boolean;
  /** Show the streaming-voice toggle button. Default true. Hosts that drive
   *  their own always-on voice (e.g. the avatar page) pass false to avoid a
   *  redundant/conflicting second voice. */
  showStreamingVoiceButton?: boolean;
  /** Show the mic and call button (and claim composer presence for the call
   *  card). Defaults to showStreamingVoiceButton; the avatar page keeps its own
   *  voice but still needs the call controls (TASK-3135). */
  showCallControls?: boolean;
  /** Show the in-row bot picker when the bot bar is hidden. Default true; the
   *  avatar page has its own bot chip in the toolbar. */
  showBotPicker?: boolean;
  /** Fill the host's full width instead of centering at max-w-3xl. Drops the
   *  `max-w-3xl mx-auto` cap and the rail-mirror horizontal padding so the
   *  composer stretches across its parent. Use for docked hosts (e.g. the
   *  Relay grid docked composer) where the parent already handles positioning
   *  and right-rail offset. Chat leaves this false to keep the pill aligned
   *  with its centered transcript. */
  fullWidth?: boolean;
  /** Session context is supplied only by the routed chat pane, not docked hosts. */
  sessionContext?: React.ReactNode;
  /** Conversation navigation (routed chat pane only), docked on top of the panel. */
  navigation?: React.ReactNode;
  /** TASK-3888: Main and its side chat. The host passes the attachments, send
   *  and Stop of the chat being written to. Absent where there is no side chat. */
  side?: SideChatView;
  /** The "To: Main / Side chat" strip, while a side chat is open. */
  sideStrip?: React.ReactNode;
  onStartSide?: () => Promise<boolean>;

  // Streaming / activity state
  /** A send is in progress that no stream or turn shows yet. */
  isLoading: boolean;
  isLoadingHistory: boolean;
  sseStatus: string;

  // Latest-message peek (used by the composer itself, e.g. resume hints).
  messages: Message[];

  // Settings toggles surfaced in the actions popover.
  // (Continuity/history_scope are self-contained in StatusActionsPopover — TASK-493.)
  isAgentBot: boolean;
  injectUserPrefix: boolean;
  setInjectUserPrefix: (v: boolean) => void;
  chatDebugOn: boolean;
  setChatDebugOn: (v: boolean) => void;

  // Focus / typing glue back into ChatUI's scroll controller
  setIsComposerFocused: (focused: boolean) => void;
  onComposerFocus: () => void;
  /** Called when the touch textarea's rendered height changes so the list
      stays pinned as wrapped lines grow the composer. Keyboard-open geometry
      is handled separately by useKeyboardInset; ordinary characters must not
      force scroll reads/writes. */
  onUserTyping: () => void;

  // Refs owned by ChatUI (focus / scroll glue + click-outside)
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  composerActionsRef: React.RefObject<HTMLDivElement | null>;
  statusPopupRef: React.RefObject<HTMLDivElement | null>;

  // Image attachments
  imageAttach: ReturnType<typeof useImageAttachments>;

  // Composer-actions popover state (lives in ChatUI for the click-outside)
  composerActionsOpen: boolean;
  setComposerActionsOpen: React.Dispatch<React.SetStateAction<boolean>>;

  // Imperative callbacks the composer triggers on ChatUI
  handleSend: (overrideText?: string | null, options?: SendMessageOptions) => SendResult;
  /** Whether Send steers the active turn, queues behind it, or just sends (TASK-1243). */
  submitMode: ComposerSubmitMode;
  /** Starts a new conversation via the CONTINUOUS-bound `/new` send path
   * (never carries a selected thread's session_id — TASK-255 Gavel fix). */
  onNewThread: () => void;
  handleAbortAgent: (provenance?: StopProvenance) => void | Promise<void>;
  /** The next three are left out by pages without the chat; their menu items are then hidden. */
  loadRecentHistory?: (showLoading?: boolean) => Promise<void>;
  openSystemPromptEditor?: () => void;
  openPersonaSwitcher?: () => void;
  /** Unset for someone the server keeps it from. */
  hasActivePersona?: boolean;
}

function Composer(props: ComposerProps): React.ReactElement {
  const {
    selectedBot,
    selectedUser, sessionId, isPrivate = false,
    botColor,
    isTouchDevice,
    compactComposer,
    showStreamingVoiceButton: showVoiceControls = true,
    showCallControls: showCallControlsProp,
    showBotPicker = true,
    fullWidth = false,
    isLoading,
    isLoadingHistory,
    sseStatus,
    messages,
    isAgentBot,
    injectUserPrefix,
    setInjectUserPrefix,
    chatDebugOn,
    setChatDebugOn,
    setIsComposerFocused,
    onComposerFocus,
    onUserTyping,
    textareaRef,
    fileInputRef,
    composerActionsRef,
    statusPopupRef,
    imageAttach: ordinaryAttachments,
    composerActionsOpen,
    setComposerActionsOpen,
    handleSend: ordinarySend,
    submitMode,
    onNewThread,
    handleAbortAgent,
    loadRecentHistory,
    openSystemPromptEditor,
    openPersonaSwitcher,
    hasActivePersona,
    side,
  } = props;
  // TASK-3888: set only while both chats are on screen, so every control names
  // the chat it acts on. Without a side chat nothing here changes.
  const lane = side?.active ? side.lane : undefined;
  const onSide = lane === "side";

  // Draft subscription — deliberately HERE and not in ChatUI (see header
  // comment). Keystrokes re-render only this memoized subtree.
  const { draftKey, inputValue, setInputValue, handleSend, edit, cancel, readDraft } = useQueuedComposer(
    selectedBot, selectedUser, sessionId, laneKey(selectedBot, side?.lane ?? "main", sessionId), onSide, textareaRef, ordinarySend,
  );
  const imageAttach = useQueuedEditAttachments(edit, ordinaryAttachments, isPrivate);
  const continuity = useContinuitySetting(selectedBot);
  // `/msg` / `/m` (TASK-1524) takes precedence over custom slash commands.
  const dm = useDirectMessage({
    draft: inputValue, draftKey, setDraft: setInputValue, selectedBot, selectedUser,
    attachments: imageAttach.images, clearAttachments: imageAttach.clearImages, injectUserPrefix, textareaRef,
  });

  const voiceConfigured = useVoiceConfigured();
  const showStreamingVoiceButton = showVoiceControls && voiceConfigured;
  const showCallControls = (showCallControlsProp ?? showVoiceControls) && voiceConfigured;
  // The voice Stop button only takes composer space while audio plays (TASK-1702).
  const voicePlaying = useVoicePlaying(selectedBot);
  const voiceButtonShown = showStreamingVoiceButton && voicePlaying;
  // Conversation switcher modal (TASK-255) — the dedicated composer-bar
  // trigger was retired; it now opens from the actions popup's
  // "Conversations" tile.
  const threadSwitcher = useThreadSwitcherControl();
  const startPrivateChat = useComposerPrivateChat(selectedBot, selectedUser);
  const addImageFiles = useCallback(
    (files: File[]) => void imageAttach.addFiles(files),
    [imageAttach],
  );
  // ---- Slash commands (state, picks, app actions: useComposerSlash) -------
  const columnRef = useRef<HTMLDivElement>(null);
  const { callActive, call } = useComposerCall(selectedBot, inputValue, textareaRef);
  const sendBlocked = side?.blocked ?? null;
  const callBlocked = lane ? "End the side chat before starting a call." : null;
  const { actions, onFocus: onPaneFocus } = useChatPaneActions({
    botId: selectedBot, userId: selectedUser, sessionId: sessionId ?? null,
    isAgentBot, isPrivate, side, onStartSide: props.onStartSide, sendBlocked,
    hasCalls: showCallControls, callBlocked, inCall: callActive || !!call, hasVoice: showStreamingVoiceButton,
    openConversations: threadSwitcher.show, openPersonas: openPersonaSwitcher, startPrivateChat,
    handleSend, flushContinuity: continuity.flushWrite,
    draftKey, readDraft, setDraft: setInputValue, textareaRef, elementRef: columnRef,
  });
  const slashMenu = useComposerSlash({
    chat: actions, draftKey, inputValue, setInputValue, readDraft, textareaRef, handleSend, dmActive: dm.active,
  });
  const { visible: slashVisible, submitRow: slashRow, runSlashCommand } = slashMenu;
  // An app action still runs while this chat can't take a message.
  const submitBlocked = dm.active || slashRow?.cmd.actionId ? null : sendBlocked;

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    // TASK-2965: keep IME composition intact until send.
    setInputValue(e.target.value);
    slashMenu.onDraftEdited();
    dm.onDraftEdited();
  };

  // TASK-3047: the call follower card hides while this chat's composer is on screen.
  // Only a composer that can show the call may claim presence, or the call
  // shows nowhere (TASK-3135: the avatar composer hid the pill and card).
  useComposerPresenceReport(showCallControls ? selectedBot : null, columnRef);
  useBotInUse(selectedBot);


  useTouchComposerResizeFollow({ isTouchDevice, textareaRef, onResize: onUserTyping });

  // When the active bot has an unanswered AskUserQuestion, the DockedQuestion
  // card above is the primary input. De-emphasize this composer and relabel it
  // so the two inputs don't compete. Still usable — dimmed until focused — so a
  // normal reply stays one click away.
  const botHasQuestion = useChatStore(
    (s) => Object.keys(s.pendingQuestionsByBot[selectedBot] ?? {}).length > 0,
  );
  const hasPendingQuestion = botHasQuestion && !onSide;

  // Send, then dismiss the on-screen keyboard on touch devices. Blurring the
  // textarea is what actually closes the soft keyboard; we only do it on touch
  // so desktop keeps focus for the next message. (The send button's
  // mousedown/touchend preventDefault still avoids the focus-flicker.)
  //
  // When the slash menu is open, the Send button runs the highlighted command
  // (expand + submit) — matching Enter. Commands still missing a required arg
  // complete into the bar instead (see runSlashCommand).
  const submit = (mode?: ComposerSendChoice) => {
    // TASK-3888: a side chat that can't take a message now keeps the draft.
    if (submitBlocked) return;
    // A running dictation ends with the send, so late words can't refill the
    // cleared composer and jump the chat (TASK-2961). A plain chat send first
    // lets it hand back a bounded wait for its last words and final re-read,
    // so the message carries them (TASK-3252); handleSend reads the draft from
    // the store after the wait. /msg and slash sends read render-time state,
    // so they just end the dictation as before.
    const waits = announceComposerSubmit(textareaRef.current, !dm.active && !slashRow);
    // A `/msg` draft only ever goes to its recipient, never this pane's bot.
    if (dm.active) {
      void dm.send();
      return;
    }
    if (slashRow) {
      runSlashCommand(slashRow);
      return;
    }
    if (isTouchDevice) {
      emitAppEvent("bawthub:touch-message-submit");
    }
    // TASK-3514: the Send menu queues a new turn or interrupts now.
    const send = () => handleSend(undefined, mode === "after" ? { afterTurn: true } : mode === "now" ? { steerPriority: "now" } : undefined);
    if (waits.length) void Promise.all(waits).then(send);
    else void send();
    if (isTouchDevice) {
      requestAnimationFrame(() => {
        blurActiveTouchInput(textareaRef.current);
      });
    }
  };

  // TASK-4823: dictation may send after a pause, but never files or a `/msg`.
  const autoSend = useAutoSend(!imageAttach.hasImages && !dm.active && !sendBlocked ? submit : undefined);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (submitBlocked && e.key === "Enter" && !e.shiftKey) { e.preventDefault(); return; }
    if (dm.handleKeyDown(e)) return;
    if (slashMenu.handleKeyDown(e)) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  const newChatPending = useComposerSubmitPending(selectedBot);
  const botTurnActive = useTurnActive(selectedBot, isLoading);
  const botStopping = useStopRequests(selectBotStopping(selectedBot));
  // TASK-3888: with a side chat open, Stop and the status follow the chat being written to.
  const turnActive = side?.active ? side.replying : botTurnActive;
  const stopping = side?.active ? side.stopping : botStopping;
  // When this bot's chat opened here; the Composer is shared across bots.
  const chatOpenedAtRef = useRef<number | null>(null);
  const { attachPhotos, takePhoto, pickPhotos, capturePhoto, mediaElements } = useComposerMediaTiles({
    isTouchDevice,
    onFilesSelected: imageAttach.handleFileSelect,
    onCapture: (file) => addImageFiles([file]),
    onCameraClosed: () => textareaRef.current?.focus(),
  });
  useEffect(() => {
    chatOpenedAtRef.current = performance.now();
  }, [selectedBot]);
  // TASK-3130: Stop stays put while drafting; it leaves only when the run ends.
  const stopShown = stopping || turnActive;
  // TASK-3169: two buttons, one job each. Stop turn only aborts the run;
  // Stop audio only silences this bot's read-aloud and, in a call, its spoken
  // reply. Stop audio shows whenever audio plays, mid-turn included.
  const callSpeaking = useVoiceCallControls((s) => s.botHeard);
  const audioStopShown = voiceButtonShown || (callActive && callSpeaking);
  const stopAudio = useCallback(() => {
    stopVoice(useVoicePlaybackStore.getState(), selectedBot);
    if (callActive) useVoiceCallControls.getState().controls?.stopTalking();
  }, [selectedBot, callActive]);
  const stopAudioShortcut = useActionShortcutLabel("stop-playback");
  const compactRing = stopShown || audioStopShown;

  const menuNode = (
    <div
      // TASK-3078: the menu trigger sits in the composer row at every width;
      // it never floats over the transcript or against the bot rail.
      className="relative flex min-w-7 shrink-[999] @[40rem]/composer:shrink-0 items-center"
      ref={composerActionsRef}
    >
      <StatusActionsPopover
        compact={compactComposer}
        hideNewChatButton
        onOpenCommands={() => { slashMenu.toggleSlashMenu(); textareaRef.current?.focus(); }}
        showVoiceSection={showStreamingVoiceButton}
        sseStatus={sseStatus}
        composerActionsOpen={composerActionsOpen}
        setComposerActionsOpen={setComposerActionsOpen}
        selectedBot={selectedBot}
        selectedUser={selectedUser}
        botColor={botColor}
        isAgentBot={isAgentBot}
        injectUserPrefix={injectUserPrefix}
        setInjectUserPrefix={setInjectUserPrefix}
        chatDebugOn={chatDebugOn}
        setChatDebugOn={setChatDebugOn}
        isLoadingHistory={isLoadingHistory}
        onAttachImages={() => fileInputRef.current?.click()}
        onAttachPhotos={attachPhotos}
        onTakePhoto={takePhoto}
        actions={actions}
        loadRecentHistory={loadRecentHistory}
        openSystemPromptEditor={openSystemPromptEditor}
        openPersonaSwitcher={openPersonaSwitcher}
        hasActivePersona={hasActivePersona}
        sideChatSupported={!!side?.supported && !!props.onStartSide}
        continuity={continuity}
        statusSlot={isTouchDevice ? (
          <ComposerStatusWidgets
            messages={messages}
            selectedBot={selectedBot}
            isMobile={false}
            isTyping={false}
          />
        ) : undefined}
      />
    </div>
  );

  return (
    <div
      data-composer-root=""
      className="relative z-20 px-2 sm:px-4"
      style={
        fullWidth
          ? // Docked hosts (e.g. Relay grid) handle their own positioning +
            // right-rail offset + safe-area padding externally. Zero every
            // side so the composer flush-mounts to its parent (no phantom
            // bottom gap under the pill on a fixed-position dock).
            { paddingLeft: 0, paddingRight: 0, paddingBottom: 0 }
          : {
              // Mirror the rail reservation on BOTH sides so the composer's centered
              // (max-w-3xl mx-auto) input stays on the same vertical axis as the
              // centered transcript. Right-only padding would drift it left, out of
              // line with the messages. Rail var is 0px on mobile → collapses away.
              paddingLeft: "calc(var(--app-right-panel-width, 0px) + 0.5rem)",
              paddingRight: "calc(var(--app-right-panel-width, 0px) + 0.5rem)",
              paddingBottom: "0.5rem",
            }
      }
    >
      <div ref={columnRef} data-composer-column className={`group/composer-column relative ${fullWidth ? "w-full" : "max-w-3xl mx-auto"}`}>
        {call && <div data-call-glow={call.light} aria-hidden="true" />}
        {call && <CallBotColor bot={selectedBot} target={columnRef} />}
        {edit && <QueuedEditBar cancel={cancel} unsure={edit.unsure} />}
        <DirectMessageBar dm={dm} />
        {props.sideStrip}
        {/* The bar docked above the panel: changed files and agents at the
            latest message, navigation while reading history, then the queue. The last one's root must stay the
            panel's previous sibling: the square top edge keys off `+`, not
            `:has()` (TASK-3277, see noGroupHas.test.ts). */}
        {props.navigation}
        <div
          data-call-light={call?.light}
          className={`composer-glass-panel @container/composer relative flex flex-col glass-panel rounded-xl [[data-chat-navigator]+&]:rounded-t-none [[data-changed-files-dock]+&]:rounded-t-none [[data-queue-dock]+&]:rounded-t-none border px-1.5 pt-1.5 pb-1.5 transition-all focus-within:border-[var(--focus-border)] ${
            hasPendingQuestion
              ? "border-amber-400/20 opacity-60 focus-within:opacity-100"
              : "border-[var(--border-default)]"
          }`}
        >
          {call && <span data-call-ring aria-hidden="true" />}
          {props.sessionContext}
          {/* TASK-3775: inside the panel, so the dock stays flush
              with the composer's top edge when files are attached. */}
          <ImagePreviewStrip
            images={imageAttach.images}
            onRemove={imageAttach.removeImage}
            onAddFiles={addImageFiles}
            acceptFiles
          />
          <input
            ref={fileInputRef}
            type="file" multiple className="hidden"
            onChange={imageAttach.handleFileSelect}
          />
          {mediaElements}
          <div data-call-notice-slot className="empty:hidden mb-1.5" />
          {/* TASK-3130 layout C: text on top, controls in the row below.
              TASK-3213: Send sits at the right end of the text line, so the
              controls row (timer, call controls) can never push it off screen. */}
          <div data-composer-text-row className="flex w-full min-w-0 items-end gap-1">
          {/* TASK-3778: the typing space (the row without Send/Stop); the status chip's cap is a share of it. */}
          <div className="flex min-w-0 flex-1 items-end gap-1"><div className="relative min-w-0 flex-1">
            <textarea
              ref={textareaRef}
              data-chat-composer="true"
              value={inputValue}
              onChange={handleInputChange}
              onKeyDown={handleKeyDown}
              onPaste={imageAttach.handlePaste}
              onPointerDown={autoSend.onReachForWords}
              onFocus={() => {
                setIsComposerFocused(true);
                onPaneFocus();
                slashMenu.reopenMenu();
                dm.reopenMenu();
                requestAnimationFrame(onComposerFocus);
              }}
              onBlur={() => {
                setIsComposerFocused(false);
                // Dismiss the menu when focus truly leaves. Row clicks use
                // onMouseDown-preventDefault so they never blur, so this only
                // fires for real focus-out (clicking elsewhere).
                slashMenu.closeMenu();
                dm.closeMenu();
              }}
              aria-controls={dm.menuVisible ? dm.listId : undefined}
              aria-activedescendant={dm.activeOptionSlug ? recipientOptionId(dm.listId, dm.activeOptionSlug) : undefined}
              aria-label={lane ? `Message ${LANE_NAME[lane]}` : undefined}
              readOnly={side?.starting || undefined}
              placeholder={side?.starting ? "Starting side chat…" : hasPendingQuestion ? "Answer the question above to continue…"
                : call?.placeholder ?? (lane ? `Message ${LANE_NAME[lane]}…` : "Message...")}
              rows={1}
              // [field-sizing:content] lets the browser auto-grow the textarea to
              // its content natively — no JS scrollHeight read, no forced reflow
              // per keystroke (the confirmed typing-lag source). resizeTextarea is
              // kept only as a feature-detected fallback for browsers without it.
              // TASK-3137: min-h holds one line. With field-sizing, deleting the
              // last character lays the box out empty (24px shorter) for one
              // frame; the transcript grew into that gap and scrolled up 24px.
              className="block min-h-[calc(1lh+0.625rem)] w-full min-w-0 resize-none overflow-y-auto border-none bg-transparent px-1.5 pt-px pb-[9px] text-white outline-none placeholder:text-white/40 placeholder:whitespace-nowrap placeholder:overflow-hidden placeholder:text-ellipsis scrollbar-none [field-sizing:content]"
              style={{ maxHeight: "160px", paddingRight: isTouchDevice && inputValue ? "2rem" : undefined }}
            />
            {isTouchDevice && inputValue && <ComposerClearButton onClear={() => { setInputValue(""); textareaRef.current?.focus(); }} />}
          </div>
            {/* TASK-3227/3237: live turn status chip just left of Send/Stop, plus the lit top edge. */}
            <ComposerTurnStatus key={`${selectedBot}:${lane ?? ""}`} botId={selectedBot} draft={inputValue} active={turnActive} lane={lane} />
          </div>
            {/* TASK-3237: panel pt-1.5 + this pb-1.5 centre the 30px row; textarea pt-px/pb-[9px] matches. */}
            <div className="flex shrink-0 pb-1.5" ref={statusPopupRef}>
              <AutoSendCancel view={autoSend}><ComposerSubmitAction
                messages={messages}
                isTouchDevice={isTouchDevice}
                isLoadingHistory={isLoadingHistory}
                selectedBot={selectedBot}
                selectedUser={selectedUser}
                hasInput={!!inputValue.trim() || imageAttach.hasImages}
                submitMode={submitMode}
                submit={submit}
                lane={lane} submitKey={side?.key} blocked={submitBlocked}
                loadRecentHistory={loadRecentHistory}
              /></AutoSendCancel>
            </div>
          </div>
          <ComposerMenus slashMenu={slashMenu} dm={dm} />
          <div
            data-composer-controls
            // TASK-4255: above a sideways iPhone's keyboard a menu has no room to open, so it closes first.
            onClickCapture={(e) => {
              if (document.documentElement.hasAttribute("data-typing-short") && (e.target as Element).closest("[aria-haspopup]")) textareaRef.current?.blur();
            }}
            className={`flex min-w-0 items-center border-t border-white/[0.12] pt-1.5 @[22rem]/composer:gap-px @[40rem]/composer:gap-0.5 ${callActive ? "-mx-[3px] @[22rem]/composer:mx-0" : "gap-px"}`}
          >
            {/* TASK-3864: New chat (/new) is always first, far from Call/End call; chat bots see it disabled. */}
            {/* TASK-3888: it starts Main over, so it is only here while writing to Main. */}
            {!onSide && <ComposerNewChatButton
              pending={newChatPending}
              disabled={!isAgentBot || !selectedBot || !selectedUser}
              disabledReason={isAgentBot ? undefined : "New chat is only available for agent bots"}
              onNewChat={() => actions.newChat("")}
            />}
            {/* Bot dropdown: always shows who you're talking to, bot bar or not
                (TASK-3698). TASK-3130: desktop only; the phone row is the spec'd
                controls alone. */}
            {showBotPicker && (
              <div className="hidden @[40rem]/composer:contents">
              <BotDropdown
                selectedBot={selectedBot}
                direction="above"
                avatarSize="md"
                triggerClassName="h-[30px] w-8 rounded-lg hover:bg-white/10 flex items-center justify-center text-white/85 transition-colors flex-shrink-0"
              />
              </div>
            )}
            <QuickContinuityControls
              continuity={continuity}
              isMobile={isTouchDevice}
              shapeClassName={`h-[30px] w-[30px] @[22rem]/composer:w-[34px] @[40rem]/composer:w-[38px] rounded-lg !border-transparent ${
                // On: keep the mode's faint tint and bright icon, like the other row toggles. Off: plain.
                continuity.historyOn || continuity.summariesOn ? "" : "!bg-transparent hover:!bg-white/10"
              }`}
            />
            {/* "/" is desktop only: hidden on touch and below 40rem. */}
            {!isTouchDevice && (
              <span className="hidden @[40rem]/composer:contents">
              <button
                type="button"
                onClick={slashMenu.toggleSlashMenu}
                onMouseDown={(e) => e.preventDefault()}
                aria-label="Slash commands"
                aria-pressed={slashVisible}
                className={`${COMPOSER_ICON_BUTTON} font-mono text-reading leading-none ${slashVisible ? "!text-cyan-200 bg-cyan-400/15" : ""}`}
                title={slashVisible ? "Close slash commands" : "Slash commands"}
              >
                /
              </button>
              </span>
            )}
            <ComposerAttachButton
              onPickPhotos={pickPhotos}
              onTakePhoto={capturePhoto}
              onAttachFiles={() => fileInputRef.current?.click()}
            />
            {menuNode}
            {/* Middle slot: the context ring, and Stop with the turn's run timer
                while a reply runs. Items start at the left so the ring never moves
                when Stop arrives; Stop is square + timer, plus the word Stop from
                44rem. Send is icon-only on a narrow row; only a narrow row drops
                the ring's number while either Stop shows or a call runs. Stop turn only aborts the run; Stop audio (right after
                it) only silences audio (TASK-3169). No min-w-0: the slot reserves its content width so
                nothing is painted over mic/call. When a call fills a phone row, the left icons
                narrow to 28 px first, then Stop drops its timer (TASK-3614). In a call on a narrow composer the
                call controls need the room: below a 390 px screen the ring goes so the
                row still fits a 344 px phone; from 390 px it returns as the ring alone.
                Screen width, not composer width: the composer is ~16 px narrower. */}
            <div
              data-composer-middle
              className="flex flex-auto items-center justify-start gap-0.5 @[40rem]/composer:gap-3.5 @[40rem]/composer:pl-2"
            >
              {/* In a call: no ring below 390 px, ring without number below 40rem;
                  with both Stops showing in a call, no ring below 40rem. */}
              <span className={!callActive ? "contents" : stopShown && audioStopShown ? "hidden @[40rem]/composer:contents" : "hidden min-[390px]:contents"}>
                <ComposerContextRing messages={messages} selectedBot={selectedBot} narrowNumber={!compactRing && !callActive} />
              </span>
              {stopShown && (
                <ComposerStopButton
                  key={`turn:${selectedBot}:${lane ?? ""}`} selectedBot={selectedBot} lane={lane}
                  stopping={stopping} turnActive={turnActive}
                  chatOpenedAtRef={chatOpenedAtRef}
                  onStop={handleAbortAgent}
                />
              )}
              <VoiceStopControl key={`audio:${selectedBot}`} playing={audioStopShown} onStop={stopAudio} layoutKey={stopShown} shortcut={stopAudioShortcut} muteBot={showStreamingVoiceButton ? selectedBot : undefined} />{showStreamingVoiceButton && <PlaybackQueueButton />}
              {autoSend.session && <AutoSendStatus view={autoSend} />}
            </div>
            {/* Streaming voice (TASK-263/1702): the engine renders nothing and
                stays mounted (it owns the turn-audio WebSocket). Hidden where
                the host drives its own voice (avatar page, TASK-426). */}
            {showStreamingVoiceButton && <ChatVoiceEngine selectedBot={selectedBot} />}
            {/* Dictation mic (TASK-1003), same gate as the streaming voice. */}
            {showCallControls && !call && (
              // Keyed by chat: switching ends a running dictation, so late words can't land in the other draft.
              <ComposerDictationButton key={draftKey} textareaRef={textareaRef} botId={selectedBot} userId={selectedUser} sessionId={onSide ? side?.side?.session_id : sessionId}
                onAutoSend={autoSend.send} onAutoSendChange={autoSend.setSession} />
            )}
            {/* TASK-2960: call sits beside the mic at every width, one tap. */}
            {showCallControls && <ComposerCallButton botId={selectedBot} blocked={callBlocked} />}
          </div>
        </div>


        {/* Conversation switcher modal (TASK-255) — opened from the actions
         * popup. New conversations go through the normal `/new` send path so
         * agent bots get full rotation + SDK-reset semantics, not a bare DB
         * rotate. */}
        <ThreadSwitcher
          open={threadSwitcher.open} onClose={threadSwitcher.close} selectedBot={selectedBot}
          initialBot={threadSwitcher.initialBot} selectedUser={selectedUser} onNewThread={onNewThread}
        />
      </div>
    </div>
  );
}

export default React.memo(Composer);
