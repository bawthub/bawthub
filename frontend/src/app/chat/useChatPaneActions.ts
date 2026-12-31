"use client";

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { findAppAction, type AppActionId } from "@/lib/appActions";
import type { ChatActionContext } from "@/lib/appActionTypes";
import { commandDraft } from "@/lib/slashCommands";
import { notify } from "@/lib/notifications/notify";
import { usePreference } from "@/lib/preferences";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
import { useBotBySlug } from "@/lib/useBots";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { appActionContext } from "../appActions/appActionStore";
import { markChatPaneFocused, registerChatPane, type ChatPane } from "../appActions/chatPanes";
import { useChatCall } from "./ComposerCallButton";
import { modelChoices, setBotModel } from "./modelChoices";
import { readEffort } from "./ReasoningEffortControl";
import { startCall } from "./startCall";
import type { SendMessageOptions, SendResult } from "./stream/useSendMessage";
import type { SideChatView } from "./sideChat/useSideChat";
import { getChatDraft, useChatUiStore } from "./useChatUiStore";
import { useScheduleShortcut } from "./useScheduleShortcut";
import { useWorkingMemoryApplies } from "./useWorkingMemoryApplies";
import { botVoice } from "./voice/botVoice";
import { useSpeakToggle } from "./voice/useSpeakToggle";

const NO_OVERRIDES: Record<string, string> = {};
let lastPane = 0;

interface ChatPaneActionsArgs {
  botId: string;
  userId: string | null;
  sessionId: string | null;
  isAgentBot: boolean;
  isPrivate: boolean;
  side?: SideChatView;
  onStartSide?: () => Promise<boolean>;
  /** Why this chat can't take a message now. */
  sendBlocked: string | null;
  /** This composer has the call button. */
  hasCalls: boolean;
  /** Why this chat can't start a call. */
  callBlocked: string | null;
  inCall: boolean;
  hasVoice: boolean;
  openConversations: (botId?: string) => void;
  openPersonas?: () => void;
  startPrivateChat: () => void;
  handleSend: (text: string, options?: SendMessageOptions) => SendResult;
  /** Saves pending history settings before a new chat reads them. */
  flushContinuity: () => Promise<unknown>;
  draftKey: string;
  setDraft: (value: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** The composer on screen: how a shortcut tells which chat is showing. */
  elementRef: RefObject<HTMLElement | null>;
}

/**
 * What app actions can do in one chat (TASK-4896): the context slash commands
 * and Menu tiles here run with, and that shortcuts, Search and calls find
 * through `chatPanes`.
 */
export function useChatPaneActions(args: ChatPaneActionsArgs): { actions: ChatActionContext; onFocus: () => void } {
  const { botId, userId, side, onStartSide, handleSend, setDraft, textareaRef, elementRef } = args;
  const queryClient = useQueryClient();
  const isAdmin = useIsAdmin();
  const { bot } = useBotBySlug(botId);
  const [paneId] = useState(() => `chat-pane-${(lastPane += 1)}`);
  const [voicePicks] = usePreference<Record<string, string>>(ACCOUNT_PREF_KEYS.voiceOverrides, NO_OVERRIDES);
  const speak = useSpeakToggle(botId);
  const memoryApplies = useWorkingMemoryApplies(args.isAgentBot);
  const openSchedule = useScheduleShortcut(botId, userId, args.draftKey);
  const call = useChatCall(botId, args.callBlocked);
  const onSide = !!side?.active && side.lane === "side";

  // `/side question`: the words wait here until that bot's side chat can take them.
  const question = useRef<{ botId: string; words: string } | null>(null);
  const [, setAsked] = useState(0);
  const sideReady = onSide && !!side?.side && !side.blocked;
  useEffect(() => {
    if (!sideReady || question.current?.botId !== botId) return;
    const { words } = question.current;
    question.current = null;
    void Promise.resolve(handleSend(words, { confirm: true })).then((sent) => {
      if (sent !== false) return;
      const draft = getChatDraft(args.draftKey);
      setDraft(draft ? `${words}\n\n${draft}` : words);
    });
  });

  const loadedBot = () => {
    if (!bot) throw new Error("The bot's profile hasn't loaded. Try again.");
    return bot;
  };
  const effort = () => readEffort(queryClient, bot ?? undefined, isAdmin);

  const actions: ChatActionContext = {
    ...appActionContext({ botId, userId }),
    paneId, botId, userId,
    conversationId: args.sessionId,
    isAgentBot: args.isAgentBot,
    backend: bot?.agent_backend?.toLowerCase() || null,
    isPrivate: args.isPrivate,
    sideUnavailable: !side?.supported ? "This bot doesn't have side chats"
      : !onStartSide ? "Open the full chat to start a side chat"
      : side.active ? "Side chat already open" : args.inCall ? "End call first" : null,
    onSide,
    callUnavailable: !args.hasCalls ? "Calls aren't available here"
      : call.shown ? "You're already in a call here" : call.starting ? "A call is already starting" : call.cannotCall,
    hasVoice: args.hasVoice,
    voiceSet: !!(voicePicks[botId] ?? botVoice(bot).voice),
    speakOn: speak.enabled,
    memoryApplies,
    hasPersonas: !!args.openPersonas,
    openConversations: args.openConversations,
    openPersonas: () => args.openPersonas?.(),
    startPrivateChat: args.startPrivateChat,
    startSide: async (words) => {
      const started = await onStartSide?.() ?? false;
      question.current = started && words ? { botId, words } : null;
      setAsked((n) => n + 1);
      return started;
    },
    newChat: async (keep) => {
      if (!keep) return handleSend("/new", { beforeSend: args.flushContinuity, confirm: true });
      // Only a bare /new waits for `beforeSend`.
      await args.flushContinuity();
      return handleSend(`/new ${keep}`, { confirm: true });
    },
    send: async (text) => {
      if (!args.sendBlocked) return handleSend(text, { confirm: true });
      notify.info(args.sendBlocked, { source: "chat", dedupeKey: "send-blocked" });
      return false;
    },
    startCall: () => startCall(botId, "slash-command"),
    toggleSpeak: () => {
      speak.toggle();
      notify.info(speak.enabled ? "Replies are no longer read aloud." : "Replies are read aloud.", { source: "chat", dedupeKey: "speak", replace: true });
    },
    schedule: openSchedule,
    modelChoices: async () => !isAdmin ? "Only an admin can change it." : modelChoices(queryClient, loadedBot()),
    setModel: async (value) => {
      const name = await setBotModel(queryClient, loadedBot(), value);
      notify.success(`Model set to ${name}, from your next message.`, { source: "chat", dedupeKey: "model", replace: true });
    },
    effortChoices: async () => {
      const setting = await effort();
      if (typeof setting === "string") return setting;
      return setting.options.map(({ value, label }) => ({ value, label: String(label), aliases: value ? [value] : [], current: value === setting.level }));
    },
    setEffort: async (value) => {
      const setting = await effort();
      if (typeof setting === "string") throw new Error(setting);
      await setting.save(value);
      const label = setting.options.find((option) => option.value === value)?.label;
      notify.success(`Effort set to ${label}, from your next message.`, { source: "chat", dedupeKey: "effort", replace: true });
    },
    writeCommand: (actionId) => {
      const name = findAppAction(actionId)?.command?.name;
      if (!name) return;
      // Blur first: focusing again reopens a menu that was dismissed, and closing one can rewrite the draft.
      textareaRef.current?.blur();
      const { text, caret } = commandDraft(name, getChatDraft(args.draftKey));
      setDraft(text);
      // Bound, so it is this action even where someone's own command has the name.
      useChatUiStore.getState().bindDraft(args.draftKey, { name, actionId: actionId as AppActionId });
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(caret, caret);
      });
    },
  };

  const latest = useRef(actions);
  useLayoutEffect(() => { latest.current = actions; });
  const [pane] = useState<ChatPane>(() => ({ element: () => elementRef.current, context: () => latest.current }));
  useEffect(() => registerChatPane(pane), [pane]);
  return { actions, onFocus: () => markChatPaneFocused(pane) };
}
