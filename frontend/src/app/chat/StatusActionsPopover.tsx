"use client";

import React, { useCallback, useRef, useState } from "react";
import {
  CalendarClock,
  ClipboardCopy,
  FileDiff,
  FilePenLine,
  Image,
  Camera,
  ListChecks,
  Maximize2,
  MessagesSquare,
  MoreHorizontal,
  Palette,
  Paperclip,
  PlusCircle,
  RefreshCw,
  Settings2,
  Volume2,
  Slash,
  Users,
  WrapText,
} from "lucide-react";
import { usePreference } from "@/lib/preferences";
import { TOOL_WRAP_KEY, DEFAULT_TOOL_WRAP } from "./toolWrap";
import { useChangedFilesVisible } from "./changedFiles/changedFilesVisibility";
import { ChatModelSelect } from "./ChatModelSelect";
import type { useContinuitySetting } from "./settings/useContinuitySetting";
import { BotColorPicker } from "./BotColorPicker";
import ComposerNewChatButton from "./ComposerNewChatButton";
import ChatVoiceRow from "./voice/ChatVoiceRow";
import ChatVoiceSection, { ChatVoiceColumn } from "./voice/ChatVoiceSection";
import AnchoredChatActionsPanel from "./AnchoredChatActionsPanel";
import { ComposerMenuLayout, ComposerMenuStatusHeader } from "./ComposerMenuPanels";
import {
  ActionTile,
  AgentPrefixIcon,
  DebugIcon,
  HistoryIcon,
  SummariesIcon,
  type ActionTileConfig,
} from "./action-tiles/ActionTile";
import { SortableActionTileGrid } from "./action-tiles/SortableActionTileGrid";
import { useActionTileOrder } from "./action-tiles/useActionTileOrder";
import { settingsTiles } from "./action-tiles/settingsTiles";
import { useScheduleShortcut } from "./useScheduleShortcut";
import { ComposerMenuCallBar } from "./ComposerMenuCallBar";
import { WorkingMemoryDialog, useWorkingMemoryApplies } from "./WorkingMemoryDialog";
import { useComposerSubmitPending } from "./stream/useComposerSubmitPending";
import type { SendMessageOptions } from "./stream/useSendMessage";
import { useChatStream } from "./stream/ChatStreamContext";
import { useChatStore } from "./useChatStore";
import { buildBusyDiagnostics } from "./turns/busyDiagnostics";
import { useTurnActive } from "./turns/useTurnActive";
import { ToolCardDisplayControls, ToolCardQuickSegment } from "./ToolCardDisplayControls";
import { useToolCardShortcut } from "./toolCardShortcut";
import BubbleSizeControl from "./BubbleSizeControl";
import ReasoningWindowModeControl from "./ReasoningWindowModeControl";
import ResponseDividerControl from "./ResponseDividerControl";
import PromptCacheTtlControl from "./PromptCacheTtlControl";
import ReasoningEffortControl from "./ReasoningEffortControl";
import {
  ComposerActionsSheet, MenuActionRow, MenuGroupHeading, MenuSwitchRow,
  mergeSubsetOrder,
  type ComposerMenuSectionId,
} from "./ComposerMenuSections";

/**
 * The composer's status + actions popover.
 *
 * One shared trigger and popover for compact and full chat layouts.
 * TASK-2804: one page. The tool card view and a reorderable row of chat
 * actions on top, the Chat settings shown directly (TASK-3019), and a bottom
 * bar with Refresh and Call. Bots with voice also get a Voice view, which is
 * where chat bots (no tools) open. Every on/off setting is a switch. Touch
 * devices get a portaled card; desktop keeps the anchored popover.
 */

export interface StatusActionsPopoverProps {
  // Touch layout: portaled bottom sheet when true, anchored popover when false.
  compact: boolean;
  /** Hide the inline "+" new-chat button (still available in the menu). */
  hideNewChatButton?: boolean;
  /** Show the voice section (hosts that drive their own voice pass false). */
  showVoiceSection?: boolean;

  // SSE / streaming health
  sseStatus: string;
  isLoading: boolean;
  isStreaming: boolean;
  pendingToolCalls: number;

  // Popover open state — owned by ChatUI (click-outside lives there)
  composerActionsOpen: boolean;
  setComposerActionsOpen: React.Dispatch<React.SetStateAction<boolean>>;

  // Identity (Debug section)
  selectedBot: string;
  selectedUser: string | null;

  // Bot color (Rich color name from the bot profile, e.g. "bright_magenta")
  botColor: string | null;

  // Settings toggles
  // Session-memory continuity (session_memory_continuity + history_scope) is
  // self-contained via useContinuitySetting(selectedBot) (TASK-493).
  chatDebugOn: boolean;
  setChatDebugOn: (v: boolean) => void;
  // Agent-only: prefix `chat.agent_user_prefix` body onto every user message.
  // Survives agent-SDK session resume (unlike system-prompt edits). Shown
  // disabled for chat bots.
  isAgentBot: boolean;
  injectUserPrefix: boolean;
  setInjectUserPrefix: (v: boolean) => void;

  // History refresh state
  isLoadingHistory: boolean;

  // File input (for attach images)
  onAttachImages: () => void;
  /** Touch only: image/video-only picker, so Android opens its photo picker. */
  onAttachPhotos?: () => void;
  /** TASK-3068: desktop with a camera only; opens the in-app capture dialog. */
  onTakePhoto?: () => void;

  // Imperative callbacks back into ChatUI
  handleSend: (overrideText?: string | null, options?: SendMessageOptions) => void | Promise<void>;
  loadRecentHistory: (showLoading?: boolean) => Promise<void>;
  openSystemPromptEditor: () => void;
  openPersonaSwitcher: () => void;
  hasActivePersona: boolean;
  /** Opens the conversation switcher modal (ThreadSwitcher, TASK-255). */
  openThreadSwitcher: () => void;
  continuity: ReturnType<typeof useContinuitySetting>;
  statusSlot?: React.ReactNode; // phone usage/timer status (TASK-2490)
  onOpenCommands?: () => void; // "Commands" tile = typing "/" (TASK-2490)
  floating?: boolean; // round floating trigger on phones (TASK-2490)
}

// Literal class names so Tailwind generates them.
// TASK-3060: fixed square tile columns for the quick popover.
const QUICK_COLS = ["", "grid-cols-[4.25rem]", "grid-cols-[repeat(2,4.25rem)]", "grid-cols-[repeat(3,4.25rem)]", "grid-cols-[repeat(4,4.25rem)]"];
const GRID_COLS = ["", "grid-cols-1", "grid-cols-2", "grid-cols-3", "grid-cols-4", "grid-cols-5", "grid-cols-6"];

function StatusActionsPopover(props: StatusActionsPopoverProps): React.ReactElement {
  const {
    compact,
    hideNewChatButton = false,
    showVoiceSection = false,
    sseStatus,
    isLoading,
    isStreaming,
    pendingToolCalls,
    composerActionsOpen,
    setComposerActionsOpen,
    selectedBot,
    selectedUser,
    botColor,
    chatDebugOn,
    setChatDebugOn,
    isAgentBot,
    injectUserPrefix,
    setInjectUserPrefix,
    isLoadingHistory,
    onAttachImages,
    onAttachPhotos,
    onTakePhoto,
    handleSend,
    loadRecentHistory,
    openSystemPromptEditor,
    openPersonaSwitcher,
    hasActivePersona,
    openThreadSwitcher,
    continuity, statusSlot, onOpenCommands, floating = false,
  } = props;
  // TASK-2804: every open starts on Voice for chat bots, on Chat for agent bots.
  const openingSection: ComposerMenuSectionId = isAgentBot ? "main" : "voice";
  const [section, setSection] = useState<ComposerMenuSectionId>(openingSection);
  const [wasOpen, setWasOpen] = useState(composerActionsOpen);
  // TASK-3060: every open starts as the compact tile popover at the button;
  // the Settings tile expands it to the full settings menu.
  const [fullMenu, setFullMenu] = useState(false);
  if (wasOpen !== composerActionsOpen) {
    setWasOpen(composerActionsOpen);
    if (composerActionsOpen) { setSection(openingSection); setFullMenu(false); }
  }
  useToolCardShortcut();
  // TASK-2138's full-screen voice picker, opened from the Voice section.
  const [voicePopupBot, setVoicePopupBot] = useState<string | null>(null);

  const submitPending = useComposerSubmitPending(selectedBot);

  // Global default for tool-card output wrapping (individual cards can still be
  // flipped via their inline header toggle). See toolWrap.ts.
  const [toolWrap, setToolWrap] = usePreference<boolean>(TOOL_WRAP_KEY, DEFAULT_TOOL_WRAP);
  const [changedFilesVisible, setChangedFilesVisible] = useChangedFilesVisible();

  // Shared with the composer's quick continuity buttons so both surfaces reflect
  // one optimistic cache value and `/new` can await the same pending write.
  // TASK-851: History/Summaries wait for loaded settings (no guessed-scope writes).
  const { historyOn, summariesOn, setHistory, setSummaries, flushWrite, isLoading: continuityLoading } = continuity;

  // Color picker state/logic live in BotColorPicker (a portaled dialog); only
  // the open flag stays here.
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const [colorPickerOpen, setColorPickerOpen] = useState(false);
  const closeColorPicker = useCallback(() => setColorPickerOpen(false), []);
  const currentBotColorName = (botColor || "bright_black").toLowerCase();

  // Working memory (TASK-1333): the bot editor's owner view in a dialog.
  const [workingMemoryOpen, setWorkingMemoryOpen] = useState(false);
  const closeWorkingMemory = useCallback(() => setWorkingMemoryOpen(false), []);
  const workingMemoryApplies = useWorkingMemoryApplies(isAgentBot);

  const { streams, hydratedStreamingBotIds } = useChatStream();
  const [busyCopied, setBusyCopied] = useState(false);
  const copyBusyState = () => {
    const chat = useChatStore.getState();
    const snapshot = buildBusyDiagnostics({
      botId: selectedBot,
      composer: { isLoading, isStreaming, pendingToolCalls },
      activeTurnsByBot: chat.activeTurnsByBot,
      turnCompletions: chat.turnCompletions,
      streams,
      hydratedBotIds: hydratedStreamingBotIds,
    });
    void navigator.clipboard?.writeText(JSON.stringify(snapshot, null, 2))
      .then(() => setBusyCopied(true), () => {});
  };

  const sseOk = sseStatus === "connected";
  // Same "turn running" as the composer Stop (TASK-2686): the local stream
  // flags drop between tool calls, but the server-tracked turn holds steady.
  const isActive = useTurnActive(selectedBot, { isLoading, isStreaming, pendingToolCalls });
  // The menu never tints for a running turn; Stop alone shows that (TASK-2695).
  const btnClass = sseOk
    ? "border-white/[0.08] bg-transparent hover:bg-white/5 text-white/25"
    : sseStatus === "reconnecting"
    ? "border-amber-400/30 bg-amber-400/10 hover:bg-amber-400/15 text-amber-300/80"
    : "border-red-500/30 bg-red-500/10 hover:bg-red-500/15 text-red-400/80";

  const close = () => setComposerActionsOpen(false);
  const openSchedule = useScheduleShortcut(selectedBot, selectedUser, close);
  const scheduleDisabled = !selectedBot || !selectedUser;
  // The composer's "+" (new chat; hold for attach/schedule). When it isn't
  // shown (phones, chat bots, a turn running), the menu's actions carry
  // Attach images and Schedule prompt instead, so they always have a home.
  const plusShown = (!isActive || submitPending) && isAgentBot && (!hideNewChatButton || submitPending);
  // The + hold menu offers Attach/Schedule only when it is usable; a pending
  // spinner is disabled, so the action row keeps both then.
  const plusUsable = plusShown && !submitPending && !!selectedBot && !!selectedUser;

  const hasVoice = showVoiceSection && !!selectedBot;
  // Quick tiles → full menu: the tile unmounts, so focus the menu's first control.
  const openFullMenu = (id: ComposerMenuSectionId) => {
    setSection(id);
    setFullMenu(true);
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>("[data-composer-actions-panel] button, [data-composer-actions-panel] [tabindex]")?.focus();
    });
  };

  // The chat actions as data (TASK-540). `order` is only the default
  // arrangement; the user's hold-to-drag order (useActionTileOrder) wins.
  const actionTiles: ActionTileConfig[] = [
    {
      key: "new-chat", order: 30, icon: PlusCircle, iconColor: "text-emerald-400",
      label: "New chat",
      title: isAgentBot ? "Start a new chat" : "New chat is only available for agent bots",
      show: isAgentBot,
      disabled: submitPending || !selectedBot || !selectedUser,
      onClick: () => { close(); void handleSend("/new", { beforeSend: flushWrite }); },
    },
    // Conversation switcher (TASK-255).
    {
      key: "conversations", order: 10, icon: MessagesSquare, iconColor: "text-violet-300",
      label: "Conversations", shortLabel: "Chats", title: "Switch, rename, or start conversations",
      disabled: !selectedBot, ariaHasPopup: true,
      onClick: () => { close(); openThreadSwitcher(); },
    },
    {
      key: "commands", order: 40, icon: Slash, iconColor: "text-cyan-300",
      label: "Commands", title: "Slash commands (same as typing /)",
      show: !!onOpenCommands,
      onClick: () => { close(); onOpenCommands?.(); },
    },
    {
      key: "working-memory", order: 50, icon: ListChecks, iconColor: "text-emerald-300",
      label: "Working memory", shortLabel: "Memory", title: "View and edit this bot's working-memory list for this user",
      show: workingMemoryApplies, disabled: !selectedBot, ariaHasPopup: true,
      onClick: () => { close(); setWorkingMemoryOpen(true); },
    },
    {
      key: "attach-images", order: 20, icon: Paperclip, iconColor: "text-sky-400",
      label: "Attach files", shortLabel: "Attach", title: "Attach images or files",
      onClick: () => { close(); onAttachImages(); },
    },
    {
      key: "attach-photos", order: 60, icon: Image, iconColor: "text-sky-300",
      label: "Photos", shortLabel: "Photos", title: "Pick photos or videos from your gallery",
      show: !plusUsable && !!onAttachPhotos,
      onClick: () => { close(); onAttachPhotos?.(); },
    },
    {
      key: "take-photo", order: 25, icon: Camera, iconColor: "text-sky-300",
      label: "Take photo", shortLabel: "Camera", title: "Take a photo with your camera and attach it",
      show: !!onTakePhoto, ariaHasPopup: true,
      onClick: () => { close(); onTakePhoto?.(); },
    },
    {
      key: "schedule-prompt", order: 70, icon: CalendarClock, iconColor: "text-sky-300",
      label: "Schedule prompt", shortLabel: "Schedule", title: "Create a schedule from the draft text without sending or clearing it",
      show: !plusUsable, disabled: scheduleDisabled, onClick: openSchedule,
    },
    {
      key: "settings", order: 90, icon: Settings2, iconColor: "text-slate-300",
      label: "Settings", title: "Model, voice, display and debug settings",
      show: !fullMenu, onClick: () => openFullMenu("main"),
    },
    {
      key: "voice-settings", order: 85, icon: Volume2, iconColor: "text-cyan-300",
      label: "Voice", title: "Speak responses, volume and voice",
      show: !fullMenu && hasVoice, onClick: () => openFullMenu("voice"),
    },
    ...settingsTiles({
      shown: !fullMenu, selectedBot, isAgentBot, hasActivePersona, toolWrap, setToolWrap,
      chatDebugOn, setChatDebugOn, historyOn, setHistory, summariesOn, setSummaries, continuityLoading,
      injectUserPrefix, setInjectUserPrefix, changedFilesVisible, setChangedFilesVisible,
      close, openSystemPromptEditor, openPersonaSwitcher, openColorPicker: () => setColorPickerOpen(true),
    }),
  ];

  const defaultSortedTiles = [...actionTiles].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const { orderedVisibleSeq, commitVisibleSeq } = useActionTileOrder(
    defaultSortedTiles.map((t) => t.key),
    defaultSortedTiles.filter((t) => t.show !== false).map((t) => t.key),
  );
  const tileByKey = new Map(actionTiles.map((t) => [t.key, t]));
  const sections: ComposerMenuSectionId[] = hasVoice ? ["main", "voice"] : ["main"];
  const shownSection: ComposerMenuSectionId = sections.includes(section) ? section : "main";

  return (
    <>
      {showVoiceSection && selectedBot && voicePopupBot === selectedBot && (
        <ChatVoiceSection selectedBot={selectedBot} onClose={() => {
          setVoicePopupBot(null);
          requestAnimationFrame(() => menuTriggerRef.current?.focus());
        }} />
      )}
      {colorPickerOpen && selectedBot && (
        <BotColorPicker
          botColorName={currentBotColorName}
          selectedBot={selectedBot}
          onClose={closeColorPicker}
        />
      )}
      {workingMemoryOpen && selectedBot && (
        <WorkingMemoryDialog
          selectedBot={selectedBot}
          selectedUser={selectedUser}
          onClose={closeWorkingMemory}
        />
      )}
      {plusShown && (
        <ComposerNewChatButton
          pending={submitPending}
          disabled={!selectedBot || !selectedUser}
          onNewChat={() => { void handleSend("/new", { beforeSend: flushWrite }); }}
          onAttachImages={onAttachImages}
          onAttachPhotos={onAttachPhotos}
          onSchedulePrompt={scheduleDisabled ? undefined : openSchedule}
        />
      )}
      <button
        ref={menuTriggerRef}
        type="button"
        onClick={() => { setVoicePopupBot(null); setBusyCopied(false); setComposerActionsOpen((p) => !p); }}
        onMouseDown={(e) => e.preventDefault()}
        className={`w-9 h-9 border flex items-center justify-center transition-all ${floating ? "rounded-full bg-slate-950/70 backdrop-blur-md shadow-lg" : "rounded-lg"} ${btnClass}`}
        title="Menu & Status"
      >
        {sseOk ? (
          <MoreHorizontal className="w-4.5 h-4.5" />
        ) : sseStatus === "reconnecting" ? (
          <RefreshCw className="w-4 h-4 animate-spin" />
        ) : (
          <span className="w-2.5 h-2.5 rounded-full bg-red-400" />
        )}
      </button>

      {composerActionsOpen && (() => {
        // The chat actions: touch tiles, or one row of compact desktop rows when wide.
        const actions = (rows: boolean, quick = false) => {
          const seq = orderedVisibleSeq;
          // Five compact rows don't fit their labels in the menu width (TASK-2764): wrap to threes.
          // TASK-2784 tiles: one compact row, two rows only past five actions.
          // TASK-3060 quick popover: fixed square tiles, four across.
          const columns = quick ? Math.min(4, Math.max(seq.length, 1))
            : rows ? (seq.length > 4 ? 3 : Math.max(seq.length, 1)) : seq.length > 5 ? Math.ceil(seq.length / 2) : Math.max(seq.length, 1);
          return seq.length > 0 && <SortableActionTileGrid
            seq={seq}
            onCommit={(sub) => commitVisibleSeq(mergeSubsetOrder(orderedVisibleSeq, sub))}
            columns={columns}
            className={quick ? `grid gap-1 p-1.5 [&>*]:aspect-square ${QUICK_COLS[columns]}`
              : `grid border-b border-white/5 ${GRID_COLS[columns]} ${rows ? "gap-0.5 p-1.5" : "gap-1 p-1.5"}`}
            renderTile={(k, sortable) => {
              const t = tileByKey.get(k);
              if (!t) return null;
              const { key, ...tileProps } = t;
              return <ActionTile key={key} {...tileProps} {...sortable} compact={compact} row={rows} />;
            }}
          />;
        };

        // TASK-2804/3019: the Chat page settings, shown directly.
        const botGroups = <>
          <MenuGroupHeading>Bot</MenuGroupHeading>
          {selectedBot && <>
            <ChatModelSelect botSlug={selectedBot} />
            <ReasoningEffortControl botSlug={selectedBot} />
            <PromptCacheTtlControl botSlug={selectedBot} />
            <MenuActionRow icon={FilePenLine} iconClassName="text-violet-400" label="System message" popup
              title={isAgentBot
                ? "Quick edit the system message. Reset the agent session after saving if you need the new prompt to apply immediately."
                : "Quick edit the system message"}
              onClick={() => { close(); openSystemPromptEditor(); }} />
            <MenuActionRow icon={Users} iconClassName="text-cyan-300" label="Persona" popup
              value={hasActivePersona ? "Active" : "None"}
              title="Switch, edit, or create personas (system-prompt overrides)"
              onClick={() => { close(); openPersonaSwitcher(); }} />
            <MenuGroupHeading>Context</MenuGroupHeading>
            {/* History and Summaries are independent (TASK-518). */}
            <MenuSwitchRow icon={HistoryIcon} label="Carry recent messages" checked={historyOn}
              disabled={continuityLoading} onChange={setHistory}
              hint="Recent messages go into the bot's context" />
            <MenuSwitchRow icon={SummariesIcon} label="Carry summaries" checked={summariesOn}
              disabled={continuityLoading} onChange={setSummaries}
              hint="Rolling summaries go into the bot's context" />
          </>}
        </>;

        const displayGroups = <>
          <MenuGroupHeading>Messages</MenuGroupHeading>
          <BubbleSizeControl />
          <ReasoningWindowModeControl />
          <ResponseDividerControl />
          <MenuActionRow icon={Palette} iconClassName="text-fuchsia-400" label="Bot color" popup
            disabled={!selectedBot} title="Change bot color"
            onClick={() => { close(); setColorPickerOpen(true); }} />
          <MenuGroupHeading>Tool output</MenuGroupHeading>
          <ToolCardDisplayControls />
          <MenuSwitchRow icon={WrapText} label="Wrap tool output" checked={toolWrap} onChange={setToolWrap}
            hint="Off: long lines scroll sideways" />
          <MenuSwitchRow icon={FileDiff} label="Show commit and diff summaries" checked={changedFilesVisible}
            onChange={setChangedFilesVisible} />
        </>;

        const debugGroup = <>
          <MenuGroupHeading>Debug</MenuGroupHeading>
          <MenuSwitchRow icon={DebugIcon} label="Debug logging" checked={chatDebugOn}
            onChange={(next) => {
              setChatDebugOn(next);
              try {
                if (next) localStorage.setItem("debug:chat", "1");
                else localStorage.removeItem("debug:chat");
              } catch { /* Storage may be unavailable in private browsing. */ }
            }} />
          <MenuSwitchRow icon={AgentPrefixIcon} label="Agent prefix" checked={isAgentBot && injectUserPrefix}
            disabled={!isAgentBot} onChange={setInjectUserPrefix}
            hint={isAgentBot ? "Adds the agent prefix to every message you send" : "Only for agent bots"}
            title={isAgentBot ? "Prepends chat.agent_user_prefix body to every user message for this bot. Survives agent-SDK session resume." : undefined} />
          {/* TASK-2481: copy which source holds this bot "busy" (read-only). */}
          <MenuActionRow icon={ClipboardCopy} iconClassName="text-slate-300" label="Copy busy state"
            value={busyCopied ? "Copied" : undefined} disabled={!selectedBot}
            title="Copy why this bot shows as working (turn ids, local sends, snapshot)"
            onClick={copyBusyState} />
          <p className="truncate border-t border-white/5 px-3 py-2 text-right font-mono text-caption text-white/35">
            {`${selectedBot} · ${selectedUser || "no user"}`}
          </p>
        </>;

        // Wide desktop: two columns, so the open section isn't one long scroll.
        const mainSection = (wide: boolean) => (
          // TASK-3019: settings show directly; Speak responses leads when voice exists.
          <>
            {hasVoice && selectedBot && <>
              <MenuGroupHeading>Voice</MenuGroupHeading>
              <ChatVoiceRow flush selectedBot={selectedBot} onOpen={() => setSection("voice")} />
            </>}
            {wide
              ? <div className="grid grid-cols-2 items-start">
                  <div className="min-w-0">{botGroups}</div>
                  <div className="min-w-0 border-l border-white/5">{displayGroups}{debugGroup}</div>
                </div>
              : <>{botGroups}{displayGroups}{debugGroup}</>}
          </>
        );

        const renderSection = (id: ComposerMenuSectionId, wide: boolean) => {
          if (id === "main") return mainSection(wide);
          return hasVoice ? <>
            {!wide && <MenuActionRow icon={Maximize2} label="Full-screen voice picker" popup
              onClick={() => { close(); setVoicePopupBot(selectedBot); }} />}
            <ChatVoiceColumn selectedBot={selectedBot} dense={wide} />
          </> : null;
        };

        const footer = <ComposerMenuCallBar botId={selectedBot} showCall={hasVoice}
          refreshing={isLoadingHistory} onRefresh={() => void loadRecentHistory(true)} onClose={close} />;
        const header = <ComposerMenuStatusHeader status={sseStatus} statusSlot={statusSlot} quick={<ToolCardQuickSegment />} />;
        const layout = (wide: boolean) => (
          // TASK-3060: the expanded menu is settings only; the quick tiles live in the first view.
          <ComposerMenuLayout header={header} actions={null} footer={footer}
            sections={sections} section={shownSection} onSection={setSection}
            renderSection={(id) => renderSection(id, wide)}
            // Leaving Voice must stop a playing preview or an Add voice scan.
            unmountWhenHidden={["voice"]} />
        );

        // TASK-3060: the first view is compact square tiles right at the button.
        if (!fullMenu) {
          return (
            <AnchoredChatActionsPanel triggerRef={menuTriggerRef} quick>
              {actions(false, true)}
            </AnchoredChatActionsPanel>
          );
        }

        // Touch: portaled card at the lower right (see ComposerActionsSheet).
        if (compact) return <ComposerActionsSheet onClose={close}>{layout(false)}</ComposerActionsSheet>;

        // Desktop/non-touch: portal beyond split-pane containment and clamp to
        // the visible viewport; the section rail needs a wide, tall window.
        return (
          <AnchoredChatActionsPanel triggerRef={menuTriggerRef} maxColumns={3}>
            {(columns) => layout(columns > 1)}
          </AnchoredChatActionsPanel>
        );
      })()}
    </>
  );
}

export default React.memo(StatusActionsPopover);
