"use client";

import React, { useCallback, useRef, useState } from "react";
import {
  FileDiff,
  FilePenLine,
  Image,
  Camera,
  Maximize2,
  MoreHorizontal,
  Palette,
  RefreshCw,
  VolumeX,
  Bot,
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
import { COMPOSER_ICON_BUTTON, COMPOSER_ICON_BUTTON_OPEN } from "./composerRowStyles";
import ChatVoiceRow from "./voice/ChatVoiceRow";
import DictationMenuRow from "./voice/DictationMenuRow";
import { ChatVoiceColumn } from "./voice/ChatVoiceSection";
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
import { appActionTile } from "./action-tiles/appActionTile";
import { ComposerMenuCallBar } from "./ComposerMenuCallBar";
import type { ChatActionContext } from "@/lib/appActionTypes";
import { runAppAction } from "../appActions/appActionStore";
import { useRouter } from "@/lib/routing";
import { ToolCardDisplayControls, ToolCardQuickSegment } from "./ToolCardDisplayControls";
import { useToolCardShortcut } from "./toolCardShortcut";
import BubbleSizeControl from "./BubbleSizeControl";
import ReasoningWindowModeControl from "./ReasoningWindowModeControl";
import { useQuickThinking } from "./reasoning/reasoningWindowMode";
import ResponseDividerControl from "./ResponseDividerControl";
import PromptCacheTtlControl from "./PromptCacheTtlControl";
import ReasoningEffortControl from "./ReasoningEffortControl";
import CompactSizeControl from "./CompactSizeControl";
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
 * bar with Refresh and Call. TASK-3131: Refresh is now a full-width bar under
 * the quick tiles only; Call lives in the message box. Bots with voice also get a Voice view, which is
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

  // SSE health
  sseStatus: string;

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

  /** This chat, for the tiles that are app actions. */
  actions: ChatActionContext;
  /** The next three are left out by pages without the chat; their menu items are then hidden. */
  loadRecentHistory?: (showLoading?: boolean) => Promise<void>;
  openSystemPromptEditor?: () => void;
  openPersonaSwitcher?: () => void;
  /** Unset for someone the server keeps it from. */
  hasActivePersona?: boolean;
  /** TASK-3888: this chat can have a side chat at all; without it, no tile. */
  sideChatSupported?: boolean;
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
    onAttachPhotos,
    onTakePhoto,
    loadRecentHistory,
    openSystemPromptEditor,
    openPersonaSwitcher,
    hasActivePersona,
    actions,
    sideChatSupported = false, continuity, statusSlot, onOpenCommands, floating = false,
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
  const router = useRouter();

  // Global default for tool-card output wrapping (individual cards can still be
  // flipped via their inline header toggle). See toolWrap.ts.
  const [toolWrap, setToolWrap] = usePreference<boolean>(TOOL_WRAP_KEY, DEFAULT_TOOL_WRAP);
  const [changedFilesVisible, setChangedFilesVisible] = useChangedFilesVisible();
  const [thinking, nextThinking] = useQuickThinking();

  // Shared with the composer's quick continuity buttons so both surfaces reflect
  // one optimistic cache value and `/new` can await the same pending write.
  // TASK-851: History/Summaries wait for loaded settings (no guessed-scope writes).
  const { historyOn, summariesOn, setHistory, setSummaries, isLoading: continuityLoading } = continuity;

  // Color picker state/logic live in BotColorPicker (a portaled dialog); only
  // the open flag stays here.
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const [colorPickerOpen, setColorPickerOpen] = useState(false);
  const closeColorPicker = useCallback(() => setColorPickerOpen(false), []);
  const currentBotColorName = (botColor || "bright_black").toLowerCase();

  const sseOk = sseStatus === "connected";
  // The menu never tints for a running turn; Stop alone shows that (TASK-2695).
  // TASK-3130: a bare icon in the composer row; only a broken link tints it.
  const btnClass = sseOk
    ? ""
    : sseStatus === "reconnecting"
    ? "!text-amber-300/80"
    : "!text-red-400/80";

  const close = () => setComposerActionsOpen(false);
  const { sideUnavailable, isPrivate, speakOn } = actions;
  // TASK-3130: New chat is the composer row's pencil and + only attaches, so
  // the menu always carries Photos and Schedule a message.
  void hideNewChatButton;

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
    // TASK-3131: New chat and Attach left the tiles; the message box's pencil
    // and + cover them (TASK-3130).
    // Conversation switcher (TASK-255).
    appActionTile("conversations", actions, close, { order: 10, ariaHasPopup: true }),
    appActionTile("private-chat", actions, close, {
      order: 12, ...(isPrivate && { label: "Already private", shortLabel: "Already private", title: "This chat is already private" }),
    }),
    appActionTile("side-chat", actions, close, {
      order: 15, show: sideChatSupported,
      ...(sideUnavailable && { label: sideUnavailable === "End call first" ? "Side chat unavailable" : sideUnavailable, title: sideUnavailable }),
    }),
    {
      key: "commands", order: 40, icon: Slash, iconColor: "text-cyan-300",
      label: "Commands", title: "Slash commands (same as typing /)",
      show: !!onOpenCommands,
      onClick: () => { close(); onOpenCommands?.(); },
    },
    appActionTile("working-memory", actions, close, { order: 50, show: actions.memoryApplies, ariaHasPopup: true }),
    {
      key: "attach-photos", order: 60, icon: Image, iconColor: "text-sky-300",
      label: "Photos", shortLabel: "Photos", title: "Pick photos or videos from your gallery",
      show: !!onAttachPhotos,
      onClick: () => { close(); onAttachPhotos?.(); },
    },
    {
      key: "take-photo", order: 25, icon: Camera, iconColor: "text-sky-300",
      label: "Take photo", shortLabel: "Camera", title: "Take a photo with your camera and attach it",
      show: !!onTakePhoto, ariaHasPopup: true,
      onClick: () => { close(); onTakePhoto?.(); },
    },
    appActionTile("schedule-prompt", actions, close, { order: 70 }),
    // TASK-3149: Settings is a button beside Refresh in the bottom bar.
    // TASK-3131: Speak response is a one-tap toggle; voice choice and volume
    // stay in Settings › Voice.
    appActionTile("speak-response", actions, close, {
      order: 85, label: speakOn ? "Speak on" : "Speak off",
      title: speakOn ? "Speaking responses aloud: on" : "Speaking responses aloud: off",
      ...(!speakOn && { icon: VolumeX }),
      // TASK-3459: the quick menu's voice row carries this switch now.
      show: false,
      toggle: true, active: speakOn, activeText: "!text-cyan-300/90", ariaPressed: speakOn,
    }),
    {
      key: "edit-bot", order: 88, icon: Bot, iconColor: "text-orange-300",
      label: "Edit bot", title: "Open this bot's editor",
      show: !fullMenu, disabled: !selectedBot,
      onClick: () => { close(); router.push(`/bots?bot=${encodeURIComponent(selectedBot)}`); },
    },
    appActionTile("personas", actions, close, {
      order: 14, show: !fullMenu && !!openPersonaSwitcher, ariaHasPopup: true,
      toggle: true, active: hasActivePersona, activeText: "!text-cyan-300/90",
      ...(hasActivePersona && { label: "Persona on", iconColor: "text-cyan-300", title: "A persona override is active. Switch, edit, or create personas." }),
    }),
    ...settingsTiles({
      shown: !fullMenu, selectedBot, isAgentBot, toolWrap, setToolWrap,
      chatDebugOn, setChatDebugOn, historyOn, setHistory, summariesOn, setSummaries, continuityLoading,
      injectUserPrefix, setInjectUserPrefix, changedFilesVisible, setChangedFilesVisible,
      thinking, nextThinking, close, openSystemPromptEditor, openColorPicker: () => setColorPickerOpen(true),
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
      {colorPickerOpen && selectedBot && (
        <BotColorPicker
          botColorName={currentBotColorName}
          selectedBot={selectedBot}
          onClose={closeColorPicker}
        />
      )}
      <button
        ref={menuTriggerRef}
        type="button"
        onClick={() => setComposerActionsOpen((p) => !p)}
        onMouseDown={(e) => e.preventDefault()}
        aria-label="Menu"
        aria-haspopup="menu"
        aria-expanded={composerActionsOpen}
        className={floating
          ? `w-9 h-9 border border-white/[0.08] flex items-center justify-center rounded-full bg-slate-950/70 backdrop-blur-md shadow-lg text-white/70 transition-all ${btnClass}`
          : `${COMPOSER_ICON_BUTTON} ${composerActionsOpen ? COMPOSER_ICON_BUTTON_OPEN : ""} ${btnClass}`}
        title="Menu & Status"
      >
        {sseOk ? (
          <MoreHorizontal className="h-[18px] w-[18px]" />
        ) : sseStatus === "reconnecting" ? (
          <RefreshCw className="w-4 h-4 animate-spin" />
        ) : (
          <span className="w-2.5 h-2.5 rounded-full bg-red-400" />
        )}
      </button>

      {composerActionsOpen && (() => {
        // The chat actions: touch tiles, or one row of compact desktop rows when wide.
        const tileRows = (rows: boolean, quick = false) => {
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
            {openSystemPromptEditor && <MenuActionRow icon={FilePenLine} iconClassName="text-violet-400" label="System message" popup
              title={isAgentBot
                ? "Quick edit the system message. Reset the agent session after saving if you need the new prompt to apply immediately."
                : "Quick edit the system message"}
              onClick={() => { close(); openSystemPromptEditor(); }} />}
            {openPersonaSwitcher && <MenuActionRow icon={Users} iconClassName="text-cyan-300" label="Persona" popup
              value={hasActivePersona === undefined ? undefined : hasActivePersona ? "Active" : "None"}
              title="Switch, edit, or create personas (system-prompt overrides)"
              onClick={() => { close(); openPersonaSwitcher(); }} />}
            <MenuGroupHeading>Context</MenuGroupHeading>
            {/* History and Summaries are independent (TASK-518). */}
            <MenuSwitchRow icon={HistoryIcon} label="Carry recent messages" checked={historyOn}
              disabled={continuityLoading} onChange={setHistory}
              hint="Recent messages go into the bot's context" />
            <MenuSwitchRow icon={SummariesIcon} label="Carry summaries" checked={summariesOn}
              disabled={continuityLoading} onChange={setSummaries}
              hint="Rolling summaries go into the bot's context" />
            <CompactSizeControl key={selectedBot} botSlug={selectedBot} />
          </>}
        </>;

        const messagesGroup = <>
          <MenuGroupHeading>Messages</MenuGroupHeading>
          <BubbleSizeControl />
          <ReasoningWindowModeControl />
          <ResponseDividerControl />
          <MenuActionRow icon={Palette} iconClassName="text-fuchsia-400" label="Bot color" popup
            disabled={!selectedBot} title="Change bot color"
            onClick={() => { close(); setColorPickerOpen(true); }} />
        </>;

        const toolOutputGroup = <>
          <MenuGroupHeading>Tool output</MenuGroupHeading>
          <ToolCardDisplayControls />
          <MenuSwitchRow icon={WrapText} label="Wrap tool output" checked={toolWrap} onChange={setToolWrap}
            hint="Off: long lines scroll sideways" />
          <MenuSwitchRow icon={FileDiff} label="Show commit and diff summaries" checked={changedFilesVisible}
            onChange={setChangedFilesVisible} />
        </>;

        const debugGroup = <>
          <MenuGroupHeading>Debug</MenuGroupHeading>
          <MenuSwitchRow icon={DebugIcon} label="Debug logging" checked={chatDebugOn} onChange={setChatDebugOn} />
          <MenuSwitchRow icon={AgentPrefixIcon} label="Agent prefix" checked={isAgentBot && injectUserPrefix}
            disabled={!isAgentBot} onChange={setInjectUserPrefix}
            hint={isAgentBot ? "Adds the agent prefix to every message you send" : "Only for agent bots"}
            title={isAgentBot ? "Prepends chat.agent_user_prefix body to every user message for this bot. Survives agent-SDK session resume." : undefined} />
          <p className="truncate border-t border-white/5 px-3 py-2 text-right font-mono text-caption text-white/35">
            {`${selectedBot} · ${selectedUser || "no user"}`}
          </p>
        </>;

        // Wide desktop: two columns, so the open section isn't one long scroll.
        // The right one is as wide as its choice rows need in the reader's font, so
        // Reasoning's five stay on one line; the groups below them (w-0) don't widen it.
        const mainSection = (wide: boolean) => (
          // TASK-3019: settings show directly; Speak responses leads when voice exists.
          <>
            {hasVoice && selectedBot && <>
              <MenuGroupHeading>Voice</MenuGroupHeading>
              <ChatVoiceRow flush selectedBot={selectedBot} onOpen={() => setSection("voice")} />
            </>}
            {wide
              ? <div className="grid grid-cols-[minmax(0,1fr)_max-content] items-start">
                  <div className="min-w-0">{botGroups}</div>
                  <div className="border-l border-white/5">
                    {messagesGroup}
                    <div className="w-0 min-w-full border-t border-white/10">{toolOutputGroup}{debugGroup}</div>
                  </div>
                </div>
              : <>{botGroups}{messagesGroup}{toolOutputGroup}{debugGroup}</>}
          </>
        );

        const renderSection = (id: ComposerMenuSectionId, wide: boolean) => {
          if (id === "main") return mainSection(wide);
          return hasVoice ? <>
            {/* TASK-5032: first, so the long voice list never hides it. */}
            <MenuGroupHeading>Dictation</MenuGroupHeading>
            <DictationMenuRow />
            <MenuGroupHeading>Voice</MenuGroupHeading>
            {!wide && <MenuActionRow icon={Maximize2} label="Full-screen voice picker" popup
              onClick={() => { close(); runAppAction("voice", { chat: actions }); }} />}
            <ChatVoiceColumn selectedBot={selectedBot} dense={wide} />
          </> : null;
        };

        // TASK-3131/3149: Refresh and Settings share the bar under the quick
        // tiles; the expanded menu has no bar (Call lives in the message box).
        const refreshBar = <ComposerMenuCallBar botId={selectedBot} showCall={false}
          refreshing={isLoadingHistory} onRefresh={loadRecentHistory && (() => void loadRecentHistory(true))} onClose={close}
          onSettings={() => openFullMenu("main")} />;
        const header = <ComposerMenuStatusHeader status={sseStatus} statusSlot={statusSlot} quick={<ToolCardQuickSegment />} />;
        const layout = (wide: boolean) => (
          // TASK-3060: the expanded menu is settings only; the quick tiles live in the first view.
          <ComposerMenuLayout header={header} actions={null}
            sections={sections} section={shownSection} onSection={setSection}
            renderSection={(id) => renderSection(id, wide)}
            // Leaving Voice must stop a playing preview or an Add voice scan.
            unmountWhenHidden={["voice"]} />
        );

        // TASK-3060: the first view is compact square tiles right at the button.
        if (!fullMenu) {
          return (
            <AnchoredChatActionsPanel triggerRef={menuTriggerRef} quick>
              {/* TASK-3459: model and voice, the most switched settings, lead the
                  quick menu. Fixed to the tile grid's width so a long model
                  name truncates instead of widening the menu. */}
              {selectedBot && (
                <div data-quick-pickers className="w-[18.5rem] max-w-full border-b border-white/5 [&>*:first-child]:border-t-0">
                  <ChatModelSelect botSlug={selectedBot} />
                  {hasVoice && <ChatVoiceRow selectedBot={selectedBot} onOpen={() => openFullMenu("voice")} />}
                </div>
              )}
              {tileRows(false, true)}
              {refreshBar}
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
