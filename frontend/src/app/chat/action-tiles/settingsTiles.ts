import { FileDiff, FilePenLine, Lightbulb, Palette, Users, WrapText } from "lucide-react";
import {
  AgentPrefixIcon,
  DebugIcon,
  HistoryIcon,
  SummariesIcon,
  type ActionTileConfig,
} from "./ActionTile";

/** What the restored setting tiles read and call (state lives in the menu). */
export interface SettingsTileState {
  shown: boolean;
  selectedBot: string | null | undefined;
  isAgentBot: boolean;
  hasActivePersona: boolean;
  toolWrap: boolean;
  setToolWrap: (next: boolean) => void;
  chatDebugOn: boolean;
  setChatDebugOn: (next: boolean) => void;
  historyOn: boolean;
  setHistory: (next: boolean) => void;
  summariesOn: boolean;
  setSummaries: (next: boolean) => void;
  continuityLoading: boolean;
  injectUserPrefix: boolean;
  setInjectUserPrefix: (next: boolean) => void;
  reasoningKeepOpen: boolean;
  setReasoningKeepOpen: (next: boolean) => void;
  changedFilesVisible: boolean;
  setChangedFilesVisible: (next: boolean) => void;
  close: () => void;
  openSystemPromptEditor: () => void;
  openPersonaSwitcher: () => void;
  openColorPicker: () => void;
}

/**
 * TASK-3128: the quick tiles the menu had before TASK-2616 moved them into
 * the settings sections. Settings keeps its rows; these are the one-tap
 * copies in the first view, rearrangeable like every other tile.
 */
export function settingsTiles(s: SettingsTileState): ActionTileConfig[] {
  const noBot = !s.selectedBot;
  return [
    {
      key: "system-message", order: 12, icon: FilePenLine, iconColor: "text-violet-400",
      label: "System message",
      title: s.isAgentBot
        ? "Quick edit the system message. Reset the agent session after saving if you need the new prompt to apply immediately."
        : "Quick edit the system message",
      show: s.shown, disabled: noBot, ariaHasPopup: true,
      onClick: () => { s.close(); s.openSystemPromptEditor(); },
    },
    {
      key: "personas", order: 14, icon: Users,
      iconColor: s.hasActivePersona ? "text-cyan-300" : "text-cyan-400",
      label: s.hasActivePersona ? "Persona on" : "Personas",
      title: s.hasActivePersona
        ? "A persona override is active. Switch, edit, or create personas."
        : "Switch, edit, or create personas (system-prompt overrides)",
      show: s.shown, disabled: noBot, ariaHasPopup: true,
      toggle: true, active: s.hasActivePersona, activeText: "!text-cyan-300/90",
      onClick: () => { s.close(); s.openPersonaSwitcher(); },
    },
    {
      key: "tool-wrap", order: 72, icon: WrapText,
      iconColor: s.toolWrap ? "text-lime-300" : "text-lime-400",
      label: s.toolWrap ? "Wrap on" : "Wrap off",
      title: s.toolWrap
        ? "Tool output wraps to card width (click to scroll horizontally instead)"
        : "Tool output scrolls horizontally (click to wrap to card width)",
      show: s.shown, toggle: true, active: s.toolWrap, activeText: "!text-lime-300/90", ariaPressed: s.toolWrap,
      onClick: () => s.setToolWrap(!s.toolWrap),
    },
    {
      key: "bot-color", order: 74, icon: Palette, iconColor: "text-fuchsia-400",
      label: "Bot color", title: "Change bot color",
      show: s.shown, disabled: noBot, ariaHasPopup: true,
      onClick: () => { s.close(); s.openColorPicker(); },
    },
    {
      key: "debug", order: 76, icon: DebugIcon,
      iconColor: s.chatDebugOn ? "text-amber-300" : "text-amber-400",
      label: s.chatDebugOn ? "Debug on" : "Debug log",
      title: s.chatDebugOn ? "Debug logging on" : "Debug logging off",
      show: s.shown, toggle: true, active: s.chatDebugOn, activeText: "!text-amber-300/90", ariaPressed: s.chatDebugOn,
      onClick: () => {
        const next = !s.chatDebugOn;
        s.setChatDebugOn(next);
        try {
          if (next) localStorage.setItem("debug:chat", "1");
          else localStorage.removeItem("debug:chat");
        } catch { /* Storage may be unavailable in private browsing. */ }
      },
    },
    {
      key: "history", order: 78, icon: HistoryIcon,
      iconColor: s.historyOn ? "text-teal-300" : "text-teal-400",
      label: s.historyOn ? "History on" : "History off",
      title: s.historyOn
        ? "Recent messages are carried into context (click to drop them)"
        : "Recent messages are not carried (click to add them)",
      show: s.shown, toggle: true, active: s.historyOn, activeText: "!text-teal-300/90", ariaPressed: s.historyOn,
      disabled: noBot || s.continuityLoading, onClick: () => s.setHistory(!s.historyOn),
    },
    {
      key: "summaries", order: 80, icon: SummariesIcon,
      iconColor: s.summariesOn ? "text-teal-300" : "text-teal-400",
      label: s.summariesOn ? "Summaries on" : "Summaries off",
      title: s.summariesOn
        ? "Rolling summaries are carried into context (click to drop them)"
        : "Rolling summaries are not carried (click to add them)",
      show: s.shown, toggle: true, active: s.summariesOn, activeText: "!text-teal-300/90", ariaPressed: s.summariesOn,
      disabled: noBot || s.continuityLoading, onClick: () => s.setSummaries(!s.summariesOn),
    },
    {
      key: "agent-prefix", order: 82, icon: AgentPrefixIcon,
      iconColor: s.injectUserPrefix ? "text-indigo-300" : "text-indigo-400",
      label: s.injectUserPrefix ? "Agent prefix on" : "Agent prefix off",
      title: "Prepends chat.agent_user_prefix body to every user message for this bot. Survives agent-SDK session resume.",
      show: s.shown && s.isAgentBot, toggle: true, active: s.injectUserPrefix,
      activeText: "!text-indigo-300/90", ariaPressed: s.injectUserPrefix,
      onClick: () => s.setInjectUserPrefix(!s.injectUserPrefix),
    },
    {
      key: "changed-files", order: 84, icon: FileDiff,
      iconColor: s.changedFilesVisible ? "text-emerald-300" : "text-emerald-400",
      label: s.changedFilesVisible ? "Diffs shown" : "Diffs hidden",
      title: `Commit/diff summaries ${s.changedFilesVisible ? "shown (click to hide)" : "hidden (click to show)"}`,
      show: s.shown, toggle: true, active: s.changedFilesVisible,
      activeText: "!text-emerald-300/90", ariaPressed: s.changedFilesVisible,
      onClick: () => s.setChangedFilesVisible(!s.changedFilesVisible),
    },
    {
      // TASK-3150: keeps every turn's thinking open instead of tucking it away.
      key: "reasoning-keep-open", order: 86, icon: Lightbulb,
      iconColor: s.reasoningKeepOpen ? "text-amber-300" : "text-amber-400",
      label: s.reasoningKeepOpen ? "Thinking open" : "Thinking auto",
      title: s.reasoningKeepOpen
        ? "Thinking stays open on every reply (click to auto-hide)"
        : "Thinking tucks away after you read it (click to keep it open)",
      show: s.shown, toggle: true, active: s.reasoningKeepOpen,
      activeText: "!text-amber-300/90", ariaPressed: s.reasoningKeepOpen,
      onClick: () => s.setReasoningKeepOpen(!s.reasoningKeepOpen),
    },
  ];
}
