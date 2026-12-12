"use client";

import type { SendMessageOptions } from "./stream/useSendMessage";
import React, { useCallback, useEffect, useRef } from "react";
import { X } from "lucide-react";
import ComposerStopButton from "./ComposerStopButton";
import ComposerNewChatButton from "./ComposerNewChatButton";
import { useComposerSubmitPending } from "./stream/useComposerSubmitPending";
import BotDropdown from "../BotDropdown";
import ThreadSwitcher from "./ThreadSwitcher";
import ImagePreviewStrip from "./ImagePreviewStrip";
import ComposerMenus from "./ComposerMenus";
import StatusActionsPopover from "./StatusActionsPopover";
import QuickContinuityControls from "./QuickContinuityControls";
import ComposerSubmitAction from "./ComposerSubmitAction";
import ChatVoiceEngine from "./voice/ChatVoiceEngine";
import VoiceStopButton from "./voice/VoiceStopButton";
import { useVoicePlaying } from "./voice/voicePlaybackStore";
import ComposerStatusWidgets from "./ComposerStatusWidgets";
import ComposerDictationButton from "../dictation/ComposerDictationButton";
import { COMPOSER_SUBMIT_EVENT } from "../dictation/useDictation";
import ComposerCallButton from "./ComposerCallButton";
import { CallBotColor, useCallLight } from "./callLight";
import { useComposerPresenceReport } from "./callComposerPresence";
import { useVoiceConfigured } from "../VoiceCapability";
import { useComposerSlash } from "./useComposerSlash";
import { useDirectMessage } from "./directMessage/useDirectMessage";
import DirectMessageBar from "./directMessage/DirectMessageBar";
import { useVoiceCallControls } from "../voiceCallControls";
import { recipientOptionId } from "./directMessage/RecipientMenu";
import { useChatStore, type Message } from "./useChatStore";
import { useTurnActive } from "./turns/useTurnActive";
import { selectBotStopping, useStopRequests, type StopProvenance } from "./turns/stopTurn";
import { useChatDraft } from "./useChatUiStore";
import { useTouchComposerResizeFollow } from "./useTouchComposerResizeFollow";
import { useContinuitySetting } from "./settings/useContinuitySetting";
import type { useImageAttachments } from "./useImageAttachments";
import { useAppStore } from "../useAppStore";
import { useThreadSwitcherControl } from "./useThreadSwitcherControl";
import type { ComposerSubmitMode } from "./stream/steerCaps";
import { useScheduleShortcut } from "./useScheduleShortcut";
import { useComposerMediaTiles } from "./useComposerMediaTiles";

const noop = () => {};

function dispatchTouchComposerEvent(name: string) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(name));
}

function blurActiveTouchInput(textarea: HTMLTextAreaElement | null) {
  textarea?.blur();
  if (typeof document === "undefined") return;
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== textarea) {
    active.blur();
  }
}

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
  selectedUser: string | null;
  botColor: string | null;
  isTouchDevice: boolean;
  compactComposer: boolean;
  /** Show the streaming-voice toggle button. Default true. Hosts that drive
   *  their own always-on voice (e.g. the avatar page) pass false to avoid a
   *  redundant/conflicting second voice. */
  showStreamingVoiceButton?: boolean;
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

  // Streaming / activity state
  isLoading: boolean;
  isStreaming: boolean;
  isLoadingHistory: boolean;
  pendingToolCalls: number;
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
  handleSend: (overrideText?: string | null, options?: SendMessageOptions) => void | Promise<void>;
  /** Whether Send steers the active turn, queues behind it, or just sends (TASK-1243). */
  submitMode: ComposerSubmitMode;
  /** Starts a new conversation via the CONTINUOUS-bound `/new` send path
   * (never carries a selected thread's session_id — TASK-255 Gavel fix). */
  onNewThread: () => void;
  handleAbortAgent: (provenance?: StopProvenance) => void | Promise<void>;
  loadRecentHistory: (showLoading?: boolean) => Promise<void>;
  openSystemPromptEditor: () => void;
  openPersonaSwitcher: () => void;
  hasActivePersona: boolean;
}

function Composer(props: ComposerProps): React.ReactElement {
  const {
    selectedBot,
    selectedUser,
    botColor,
    isTouchDevice,
    compactComposer,
    showStreamingVoiceButton: showVoiceControls = true,
    fullWidth = false,
    isLoading,
    isStreaming,
    isLoadingHistory,
    pendingToolCalls,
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
    imageAttach,
    composerActionsOpen,
    setComposerActionsOpen,
    handleSend,
    submitMode,
    onNewThread,
    handleAbortAgent,
    loadRecentHistory,
    openSystemPromptEditor,
    openPersonaSwitcher,
    hasActivePersona,
  } = props;
  // TASK-2616: the phone + hold menu also schedules the draft.
  const openSchedule = useScheduleShortcut(selectedBot, selectedUser, noop);

  // Draft subscription — deliberately HERE and not in ChatUI (see header
  // comment). Keystrokes re-render only this memoized subtree.
  const [inputValue, setInputValue] = useChatDraft(selectedBot);
  const continuity = useContinuitySetting(selectedBot);
  // `/msg` / `/m` (TASK-1524) takes precedence over custom slash commands.
  const dm = useDirectMessage({
    draft: inputValue, setDraft: setInputValue, selectedBot, selectedUser,
    hasAttachments: imageAttach.hasImages, injectUserPrefix, textareaRef,
  });
  const botBarHidden = useAppStore((s) => s.botBarHidden);

  const voiceConfigured = useVoiceConfigured();
  const showStreamingVoiceButton = showVoiceControls && voiceConfigured;
  // The voice Stop button only takes composer space while audio plays (TASK-1702).
  const voicePlaying = useVoicePlaying(selectedBot);
  const voiceButtonShown = showStreamingVoiceButton && voicePlaying;
  // Conversation switcher modal (TASK-255) — the dedicated composer-bar
  // trigger was retired; it now opens from the actions popup's
  // "Conversations" tile.
  const threadSwitcher = useThreadSwitcherControl();
  const addImageFiles = useCallback(
    (files: File[]) => void imageAttach.addFiles(files),
    [imageAttach],
  );
  // ---- Slash commands (state, picks, app actions: useComposerSlash) -------
  const slashMenu = useComposerSlash({ inputValue, setInputValue, textareaRef, handleSend, dmActive: dm.active });
  const { slash, visible: slashVisible, activeCmd: slashActiveCmd, runSlashCommand } = slashMenu;

  // Auto-size the textarea to its content (capped at 160px).
  //
  // FALLBACK ONLY. Modern browsers grow the textarea via CSS
  // `field-sizing: content` (set on the element), which costs zero JS and no
  // layout reads. This manual path reads scrollHeight after writing height —
  // a forced synchronous reflow on every keystroke, the confirmed typing-lag
  // source — so we skip it entirely where field-sizing is supported and only
  // run it on browsers that lack it (Firefox/Safari as of 2024).
  const resizeTextarea = useCallback(() => {
    if (typeof CSS !== "undefined" && CSS.supports?.("field-sizing", "content")) return;
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [textareaRef]);

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    // TASK-2965: never rewrite the draft while typing; a mid-composition value
    // change resets the keyboard's suggestions. Send converts emoticons.
    setInputValue(e.target.value);
    resizeTextarea();
    // Editing re-opens the menu (undo an Escape/blur dismiss) and resets the
    // highlight to the top, matching command-palette conventions.
    slashMenu.onDraftEdited();
    dm.onDraftEdited();
  };

  const notifyTouchInputFocus = useCallback(() => {
    if (!isTouchDevice) return;
    dispatchTouchComposerEvent("bawthub:touch-input-focus");
  }, [isTouchDevice]);

  // TASK-2995: a draft taller than one line gets its own full-width row.
  // A ResizeObserver reads the size the browser already laid out (no forced
  // reflow). It only expands; it collapses when the draft is cleared, so the
  // wider box re-wrapping to one line can't flip the layout back and forth.
  const [grown, setGrown] = React.useState(false);
  useEffect(() => {
    const el = textareaRef.current;
    if (!el || typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(([entry]) => {
      if (!el.value) { setGrown(false); return; }
      const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || 24;
      if (entry.contentRect.height > lineHeight * 1.5) setGrown(true);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [textareaRef]);
  const multiline = !!inputValue && (grown || inputValue.includes("\n"));

  // TASK-2995: while a call writes into the draft, keep its newest words in
  // view once the box reaches its max height. Scroll after layout, since
  // field-sizing grows the box in the same frame the value lands.
  const callActive = useVoiceCallControls((s) => !!s.controls?.inCall && s.controls.callBot === selectedBot);
  // TASK-3046: the call's state shows as the composer's light and placeholder.
  const call = useCallLight(selectedBot);
  const columnRef = useRef<HTMLDivElement>(null);
  // TASK-3047: the call follower card hides while this chat's composer is on screen.
  useComposerPresenceReport(selectedBot, columnRef);
  useEffect(() => {
    const el = textareaRef.current;
    if (!callActive || !el || document.activeElement === el) return;
    const raf = requestAnimationFrame(() => { el.scrollTop = el.scrollHeight; });
    return () => cancelAnimationFrame(raf);
  }, [callActive, inputValue, textareaRef]);

  // Reset textarea height when the draft is cleared (after send / bot switch).
  useEffect(() => {
    if (!inputValue) resizeTextarea();
  }, [inputValue, resizeTextarea]);

  useTouchComposerResizeFollow({ isTouchDevice, textareaRef, onResize: onUserTyping });

  // When the active bot has an unanswered AskUserQuestion, the DockedQuestion
  // card above is the primary input. De-emphasize this composer and relabel it
  // so the two inputs don't compete. Still usable — dimmed until focused — so a
  // normal reply stays one click away.
  const hasPendingQuestion = useChatStore(
    (s) => Object.keys(s.pendingQuestionsByBot[selectedBot] ?? {}).length > 0,
  );


  // Send, then dismiss the on-screen keyboard on touch devices. Blurring the
  // textarea is what actually closes the soft keyboard; we only do it on touch
  // so desktop keeps focus for the next message. (The send button's
  // mousedown/touchend preventDefault still avoids the focus-flicker.)
  //
  // When the slash menu is open, the Send button runs the highlighted command
  // (expand + submit) — matching Enter. Commands still missing a required arg
  // complete into the bar instead (see runSlashCommand).
  const submit = useCallback(() => {
    // A running dictation ends with the send, so late words can't refill the
    // cleared composer and jump the chat (TASK-2961).
    const field = textareaRef.current;
    const FieldEvent = field?.ownerDocument?.defaultView?.Event;
    if (field && FieldEvent) field.dispatchEvent(new FieldEvent(COMPOSER_SUBMIT_EVENT));
    // A `/msg` draft only ever goes to its recipient, never this pane's bot.
    if (dm.active) {
      void dm.send();
      return;
    }
    if (slashActiveCmd) {
      runSlashCommand(slashActiveCmd);
      return;
    }
    if (isTouchDevice) {
      dispatchTouchComposerEvent("bawthub:touch-message-submit");
    }
    void handleSend();
    if (isTouchDevice) {
      requestAnimationFrame(() => {
        blurActiveTouchInput(textareaRef.current);
      });
    }
  }, [dm, slashActiveCmd, runSlashCommand, handleSend, isTouchDevice, textareaRef]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (dm.handleKeyDown(e)) return;
    if (slashMenu.handleKeyDown(e)) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  // TASK-2490: on phones the row is avatar · field · (Stop) · mic · (Send);
  // the menu floats above the composer and secondary controls live in it.
  const isTyping = inputValue.trim().length > 0;
  const newChatPending = useComposerSubmitPending(selectedBot);
  // Local-send flags only cover turns this tab started; server-originated turns
  // (bot deliveries, dispatch, other tabs) live in activeTurnsByBot.
  const turnActive = useTurnActive(selectedBot, { isLoading, isStreaming, pendingToolCalls });
  const stopping = useStopRequests(selectBotStopping(selectedBot));
  // When this bot's chat opened here; the Composer is shared across bots.
  const chatOpenedAtRef = useRef<number | null>(null);
  const { attachPhotos, takePhoto, mediaElements } = useComposerMediaTiles({
    isTouchDevice,
    onFilesSelected: imageAttach.handleFileSelect,
    onCapture: (file) => addImageFiles([file]),
    onCameraClosed: () => textareaRef.current?.focus(),
  });
  useEffect(() => {
    chatOpenedAtRef.current = performance.now();
  }, [selectedBot]);

  const menuNode = (
    <div
      className={isTouchDevice
        // TASK-2490: phones float the menu trigger at the composer's top-right
        // corner, out of flow, so it never takes row or canvas space.
        ? "absolute bottom-full right-1 z-30 mb-2 flex items-center"
        : "relative flex flex-shrink-0 items-center gap-1"}
      ref={composerActionsRef}
    >
      <StatusActionsPopover
        compact={compactComposer}
        hideNewChatButton={isTouchDevice || (compactComposer && voiceButtonShown)}
      floating={isTouchDevice}
      onOpenCommands={() => { slashMenu.toggleSlashMenu(); textareaRef.current?.focus(); }}
        showVoiceSection={showStreamingVoiceButton}
        sseStatus={sseStatus}
        isLoading={isLoading}
        isStreaming={isStreaming}
        pendingToolCalls={pendingToolCalls}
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
        handleSend={handleSend}
        loadRecentHistory={loadRecentHistory}
        openSystemPromptEditor={openSystemPromptEditor}
        openPersonaSwitcher={openPersonaSwitcher}
        hasActivePersona={hasActivePersona}
        openThreadSwitcher={() => threadSwitcher.show()}
        continuity={continuity}
        statusSlot={isTouchDevice ? (
          <ComposerStatusWidgets
            messages={messages}
            selectedBot={selectedBot}
            isMobile={false}
            isTyping={false}
            turnActive={turnActive}
          />
        ) : undefined}
      />
    </div>
  );

  return (
    <div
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
        {/* Image preview strip */}
        <ImagePreviewStrip
          images={imageAttach.images}
          onRemove={imageAttach.removeImage}
          onAddFiles={addImageFiles}
          uploadingIds={imageAttach.uploadingIds}
          acceptFiles
        />
        <DirectMessageBar dm={dm} />
        {/* While reading history, the glass navigation row docks above the
            panel. It renders nothing at the live tail. */}
        {props.navigation}
        <div
          data-call-light={call?.light}
          className={`composer-glass-panel @container/composer relative flex flex-wrap items-end gap-x-1 glass-panel rounded-xl group-has-[[data-chat-navigator]]/composer-column:rounded-t-none border p-1.5 transition-all focus-within:border-[var(--focus-border)] ${
            hasPendingQuestion
              ? "border-amber-400/20 opacity-60 focus-within:opacity-100"
              : "border-[var(--border-default)]"
          }`}
        >
          {call && <span data-call-ring aria-hidden="true" />}
          {props.sessionContext}
          {/* Bot dropdown — shown on every device, including touch. `contents`
           * makes the wrapper transparent to flex layout so the trigger sits
           * inline with the other composer buttons. No JS `useTouchDevice`
           * gate, so no post-hydration layout shift. */}
          {botBarHidden && (
            <div className="contents">
              <BotDropdown
                selectedBot={selectedBot}
                direction="above"
                avatarSize="md"
                triggerClassName="w-9 h-9 rounded-full hover:bg-white/10 flex items-center justify-center text-white/85 transition-colors flex-shrink-0"
              />
            </div>
          )}
          {/* Continuity toggles collapse with Slash once ordinary typing begins. */}
          {(!inputValue || slash.active) && (
            <QuickContinuityControls continuity={continuity} isMobile={isTouchDevice} />
          )}
          {!isTouchDevice && (!inputValue || slash.active) && (
            <button
              type="button"
              onClick={slashMenu.toggleSlashMenu}
              onMouseDown={(e) => e.preventDefault()}
              aria-label="Slash commands"
              aria-pressed={slashVisible}
              className={`flex w-9 h-9 rounded-lg border items-center justify-center transition-colors flex-shrink-0 font-mono text-reading leading-none ${
                slashVisible
                  ? "border-cyan-400/40 bg-cyan-400/15 text-cyan-200"
                  : "border-white/15 bg-white/10 hover:bg-white/15 text-white/85"
              }`}
              title={slashVisible ? "Close slash commands" : "Slash commands"}
            >
              /
            </button>
          )}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={imageAttach.handleFileSelect}
          />
          {mediaElements}
          {/* Narrow desktop windows keep a usable input; the action slots wrap
              below it instead of squeezing the draft down to a few characters.
              Touch keeps its existing compact, single-row treatment. */}
          {/* TASK-2995: once the draft is taller than one line it takes the
              whole first row and every button moves to its own row below, so
              the buttons never narrow or cover the text. */}
          <div data-composer-multiline={multiline ? "true" : undefined} className={`relative flex-1 ${multiline ? "order-first basis-full" : isTouchDevice ? "min-w-0" : "min-w-24"}`}>
            <textarea
              ref={textareaRef}
              data-chat-composer="true"
              value={inputValue}
              onChange={handleInputChange}
              onKeyDown={handleKeyDown}
              onPaste={imageAttach.handlePaste}
              onFocus={() => {
                setIsComposerFocused(true);
                slashMenu.reopenMenu();
                dm.reopenMenu();
                notifyTouchInputFocus();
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
              placeholder={hasPendingQuestion ? "Answer the question above to continue…" : call?.placeholder ?? "Message..."}
              rows={1}
              // [field-sizing:content] lets the browser auto-grow the textarea to
              // its content natively — no JS scrollHeight read, no forced reflow
              // per keystroke (the confirmed typing-lag source). resizeTextarea is
              // kept only as a feature-detected fallback for browsers without it.
              className="block w-full min-w-0 resize-none overflow-y-auto border-none bg-transparent px-1.5 py-1.5 text-white outline-none placeholder:text-white/40 placeholder:whitespace-nowrap placeholder:overflow-hidden placeholder:text-ellipsis scrollbar-none [field-sizing:content]"
              style={{ maxHeight: "160px", paddingRight: isTouchDevice && inputValue ? "2rem" : undefined }}
            />
            {/* TASK-2490: clears typed text only; attachments keep their own ×. */}
            {isTouchDevice && inputValue && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => { setInputValue(""); textareaRef.current?.focus(); }}
                aria-label="Clear message"
                title="Clear message"
                className={`absolute right-0 flex h-7 w-7 items-center ${multiline ? "top-1" : "top-1/2 -translate-y-1/2"} justify-center rounded-full text-white/45 hover:bg-white/10 hover:text-white/80`}
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          <ComposerMenus
            slashEditor={slashMenu.editor} dm={dm} slash={slash} slashVisible={slashVisible}
            slashActiveIdx={slashMenu.activeIdx} setSlashActiveIdx={slashMenu.setActiveIdx} insertSlash={slashMenu.insertSlash}
          />
          {/* TASK-3046: in a call on a narrow composer the state words need the row, so the context chip steps aside there only. */}
          <div className={callActive ? "hidden @[40rem]/composer:contents" : "contents"}>
            <ComposerStatusWidgets
              messages={messages}
              selectedBot={selectedBot}
              isMobile={isTouchDevice}
              isTyping={isTyping}
              turnActive={turnActive}
            />
          </div>
          {/* Stable action slots (TASK-2462): the group is right-anchored even
              when it wraps to its own row on narrow panes, so the controls at
              its right end (send, call, mic, menu) keep their spot. Controls
              that come and go during a turn (voice stop, Stop) are inserted at
              the left end and push nothing that was already under a thumb. */}
          <div className="relative ml-auto flex items-center justify-end gap-1" ref={statusPopupRef}>
            {/* Streaming voice (TASK-263/1702): the engine renders nothing and
                stays mounted (it owns the turn-audio WebSocket; see
                ChatVoiceEngine). Voice settings live in the `...` menu; the
                Stop button shows only while audio plays. Hidden where the host
                drives its own voice (avatar page, TASK-426). */}
            {showStreamingVoiceButton && <ChatVoiceEngine selectedBot={selectedBot} />}
            {voiceButtonShown && <VoiceStopButton selectedBot={selectedBot} />}
            {/* TASK-2499: on phones a draft takes the row; Stop (and its timer)
                leaves entirely while drafting and returns when the draft clears.
                An in-flight stop stays visible so the spinner isn't lost. */}
            {(stopping || (turnActive && !(isTouchDevice && (isTyping || imageAttach.hasImages)))) && (
              <ComposerStopButton
                key={selectedBot}
                selectedBot={selectedBot}
                stopping={stopping}
                turnActive={turnActive}
                isTouchDevice={isTouchDevice}
                chatOpenedAtRef={chatOpenedAtRef}
                onStop={handleAbortAgent}
              />
            )}
            {!isTouchDevice && menuNode}

            {/* TASK-2490: the "+" new-chat button stays in the phone row (the
                menu trigger floats, so it can't host it); hidden while typing. */}
            {isTouchDevice && isAgentBot && ((!turnActive && !isTyping) || newChatPending) && (
              <ComposerNewChatButton
                pending={newChatPending}
                disabled={!selectedBot || !selectedUser}
                onNewChat={() => { void handleSend("/new", { beforeSend: continuity.flushWrite }); }}
                onAttachImages={() => fileInputRef.current?.click()}
                onAttachPhotos={attachPhotos}
                onSchedulePrompt={selectedBot && selectedUser ? openSchedule : undefined}
              />
            )}
            {/* Dictation mic (TASK-1003). Stays visible while typing so a
                running dictation can always be stopped; hidden where the host
                drives its own voice (same gate as the streaming toggle). */}
            {showStreamingVoiceButton && !call && <ComposerDictationButton textareaRef={textareaRef} />}
            {/* TASK-2960: call sits beside the mic at every width, one tap. */}
            {showStreamingVoiceButton && <ComposerCallButton botId={selectedBot} />}

            <ComposerSubmitAction
              messages={messages}
              isTouchDevice={isTouchDevice}
              isLoadingHistory={isLoadingHistory}
              selectedBot={selectedBot}
              selectedUser={selectedUser}
              hasInput={!!inputValue.trim() || imageAttach.hasImages}
              hideWhenEmpty={isTouchDevice}
              submitMode={submitMode}
              submit={submit}
              loadRecentHistory={loadRecentHistory}
            />
          </div>
        </div>

        {isTouchDevice && menuNode}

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
