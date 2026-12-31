/**
 * Side chat (TASK-3888): one extra conversation with the same bot that shares
 * Main's timeline. This store owns which side is open, which chat the composer
 * writes to, and the lane of every live turn and message.
 *
 * Lanes are learned from exact ids (a send, a turn event, a history row's
 * session), never guessed from what is running. Anything unknown is Main.
 */
import { apiError } from "@/lib/apiClient";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { Message } from "../messageTypes";
import { chatBoxKey, useChatUiStore } from "../useChatUiStore";
import { RequestError } from "@/lib/requestError";
import { isSideRefusalCode, SIDE_REFUSAL_TEXT, type ChatLane } from "./lanes";

export type { ChatLane };

export interface SideChat {
  session_id: string;
  bot_id: string;
  user_id: string;
  status: "open" | "ended";
  /** When the server answered; never updated. Live turns say whether it runs. */
  running: boolean;
  parent_session_id?: string | null;
  started_at?: string | number | null;
  ended_at?: string | number | null;
}

export interface BotSide {
  userId: string;
  supported: boolean;
  /** The open side, or null. */
  side: SideChat | null;
  /** Where the composer writes. Only the user's own press moves it. */
  target: ChatLane;
  starting: boolean;
}

interface SideChatState {
  byBot: Record<string, BotSide>;
  /** Every side session seen, ended ones included, by session id. */
  sessions: Record<string, SideChat>;
  sideTurns: Record<string, true>;
  sideMessages: Record<string, true>;
  patchBot: (botId: string, userId: string, patch: Partial<BotSide>) => void;
  /** Server state for one side: a response, or the app stream's event. */
  applySide: (botId: string, userId: string, side: SideChat | null) => void;
  rememberSessions: (sides: readonly SideChat[]) => void;
  setTarget: (botId: string, target: ChatLane) => void;
  /** A send learned this side is over before its event did. */
  markEnded: (botId: string, sessionId: string) => void;
  recordLane: (turnId: string | null | undefined, messageIds: readonly (string | null | undefined)[]) => void;
}

const EMPTY: Omit<BotSide, "userId"> = { supported: false, side: null, target: "main", starting: false };

export const isSideChat = (value: unknown): value is SideChat => {
  const row = value as SideChat | null;
  return !!row && typeof row === "object" && typeof row.session_id === "string" && !!row.session_id
    && (row.status === "open" || row.status === "ended");
};

const botState = (state: SideChatState, botId: string, userId: string): BotSide => {
  const current = state.byBot[botId];
  return current?.userId === userId ? current : { ...EMPTY, userId };
};

export const useSideChats = create<SideChatState>()(persist((set) => ({
  byBot: {},
  sessions: {},
  sideTurns: {},
  sideMessages: {},
  patchBot: (botId, userId, patch) => set((state) => ({
    byBot: { ...state.byBot, [botId]: { ...botState(state, botId, userId), ...patch } },
  })),
  applySide: (botId, userId, side) => set((state) => {
    const current = botState(state, botId, userId);
    const open = side?.status === "open" ? side : null;
    if (!side && current.side) {
      // None is open any more (/new ends it too): the one shown here has ended.
      const ended: SideChat = { ...current.side, status: "ended", running: false, ended_at: Date.now() / 1000 };
      return {
        byBot: { ...state.byBot, [botId]: { ...current, side: null } },
        sessions: { ...state.sessions, [ended.session_id]: ended },
      };
    }
    // A late "ended" for an older side never closes the one open now.
    if (side && !open && current.side && current.side.session_id !== side.session_id) {
      return { sessions: { ...state.sessions, [side.session_id]: side } };
    }
    return {
      byBot: { ...state.byBot, [botId]: { ...current, supported: current.supported || !!side, side: open } },
      ...(side ? { sessions: { ...state.sessions, [side.session_id]: side } } : {}),
    };
  }),
  rememberSessions: (sides) => set((state) => (sides.length
    ? { sessions: { ...state.sessions, ...Object.fromEntries(sides.map((side) => [side.session_id, side])) } }
    : state)),
  setTarget: (botId, target) => set((state) => {
    const current = state.byBot[botId];
    return !current || current.target === target ? state
      : { byBot: { ...state.byBot, [botId]: { ...current, target } } };
  }),
  markEnded: (botId, sessionId) => set((state) => {
    const current = state.byBot[botId];
    return current?.side?.session_id !== sessionId ? state
      : { byBot: { ...state.byBot, [botId]: { ...current, side: null } } };
  }),
  recordLane: (turnId, messageIds) => set((state) => {
    const fresh = messageIds.filter((id): id is string => !!id && !state.sideMessages[id]);
    const newTurn = !!turnId && !state.sideTurns[turnId];
    if (!fresh.length && !newTurn) return state;
    return {
      sideTurns: newTurn ? { ...state.sideTurns, [turnId!]: true } : state.sideTurns,
      sideMessages: fresh.length
        ? { ...state.sideMessages, ...Object.fromEntries(fresh.map((id) => [id, true as const])) } : state.sideMessages,
    };
  }),
}), {
  name: "bawthub-side-chat",
  storage: createJSONStorage(() => localStorage),
  // A reload keeps the destination the user picked; the server confirms the side.
  partialize: (state) => ({
    byBot: Object.fromEntries(Object.entries(state.byBot)
      .filter(([, bot]) => bot.side || bot.target === "side")
      .map(([id, bot]) => [id, { ...bot, starting: false }])),
  }),
}));

// ---- Lanes ------------------------------------------------------------------

/** The draft and attachments of one chat: the side, or Main or the conversation opened there. */
export const laneKey = (botId: string, lane: ChatLane, threadId?: string | null): string =>
  (lane === "side" ? `${botId}#side` : chatBoxKey(botId, threadId));

export const isSideTurn = (turnId: string | null | undefined): boolean =>
  !!turnId && !!useSideChats.getState().sideTurns[turnId];

export const isSideSession = (sessionId: string | null | undefined): boolean =>
  !!sessionId && !!useSideChats.getState().sessions[sessionId];

type LaneSource = Pick<SideChatState, "sessions" | "sideMessages">;

export function isSideMessage(
  message: Pick<Message, "id" | "sessionId" | "replyToMessageId" | "lane">,
  state: LaneSource = useSideChats.getState(),
  liveSession?: string,
): boolean {
  const session = message.sessionId ?? liveSession;
  return message.lane === "side"
    || (!!session && !!state.sessions[session])
    || (!!message.id && !!state.sideMessages[message.id])
    || (!!message.replyToMessageId && !!state.sideMessages[message.replyToMessageId]);
}

/** Learn a turn's lane from an event or active-turn row. Missing = Main. */
export function noteTurnLane(event: {
  lane?: string | null; session_id?: string | null; turn_id?: string | null;
  trigger_message_id?: string | null; assistant_message_id?: string | null;
}): void {
  if (event.lane !== "side" && !isSideSession(event.session_id)) return;
  useSideChats.getState().recordLane(event.turn_id, [event.trigger_message_id, event.assistant_message_id]);
}

/** Whether a turn-log row or event belongs to the side. */
export const rowIsSide = (row: { id?: string | null; lane?: string | null; session_id?: string | null }): boolean =>
  row.lane === "side" || isSideSession(row.session_id) || isSideTurn(row.id);

// ---- Server -----------------------------------------------------------------

const sideUrl = (botId: string, userId: string, suffix = "") =>
  `/api/chat/proxy/v1/bots/${encodeURIComponent(botId)}/side${suffix}?${new URLSearchParams({ user: userId })}`;

const laneDraft = (key: string) => ({ byBot }: ReturnType<typeof useChatUiStore.getState>): boolean =>
  !!byBot[key]?.draft.trim() || (byBot[key]?.images.length ?? 0) > 0;

export const hasLaneDraft = (key: string): boolean => laneDraft(key)(useChatUiStore.getState());

/** Re-renders only when the box goes from empty to not, never per keystroke. */
export const useHasLaneDraft = (key: string): boolean => useChatUiStore(laneDraft(key));

/** Read the bot's side on opening its chat and on a reconnect. */
export async function loadSide(botId: string, userId: string): Promise<void> {
  const before = useSideChats.getState().byBot[botId];
  let body: { side?: unknown; supported?: unknown; recent?: unknown };
  try {
    const res = await fetch(sideUrl(botId, userId), { cache: "no-store" });
    if (!res.ok) return;
    body = await res.json();
  } catch {
    return; // The saved state stands; a send to an ended side is refused by the server.
  }
  const store = useSideChats.getState();
  // An event or the user's own press landed during the read: it is newer.
  if (store.byBot[botId] !== before) {
    store.patchBot(botId, userId, { supported: body.supported === true });
    return;
  }
  if (Array.isArray(body.recent)) store.rememberSessions(body.recent.filter(isSideChat));
  store.applySide(botId, userId, isSideChat(body.side) ? body.side : null);
  const target = useSideChats.getState().byBot[botId]?.target ?? "main";
  store.patchBot(botId, userId, {
    supported: body.supported === true,
    // Ended while this window was closed: nothing unsent, so just open on Main.
    target: !isSideChat(body.side) && !hasLaneDraft(laneKey(botId, "side")) ? "main" : target,
  });
}

async function refusal(res: Response): Promise<string> {
  const { detail, message } = await apiError(res);
  return isSideRefusalCode(detail) ? SIDE_REFUSAL_TEXT[detail] : message;
}

/** Open a side (or join the one already open) and write to it. */
export async function startSide(botId: string, userId: string): Promise<void> {
  const store = useSideChats.getState();
  store.patchBot(botId, userId, { starting: true });
  try {
    const res = await fetch(sideUrl(botId, userId), { method: "POST" });
    if (!res.ok) throw new RequestError(await refusal(res), res.status);
    const side: unknown = await res.json();
    if (!isSideChat(side) || side.status !== "open") throw new Error("The server did not open a side chat.");
    store.applySide(botId, userId, side);
    store.setTarget(botId, "side");
  } finally {
    store.patchBot(botId, userId, { starting: false });
  }
}

/** End the open side and go back to Main. Throws the server's reason if refused. */
export async function endSide(botId: string, userId: string): Promise<void> {
  const res = await fetch(sideUrl(botId, userId, "/end"), { method: "POST" });
  // 404: it already ended, in another window or with /new.
  if (!res.ok && res.status !== 404) throw new RequestError(await refusal(res), res.status);
  const side: unknown = res.ok ? await res.json() : null;
  const store = useSideChats.getState();
  store.applySide(botId, userId, isSideChat(side) ? side : null);
  store.setTarget(botId, "main");
}

/**
 * The app stream's `side_chat` event. It never moves the composer: a side
 * ended elsewhere leaves it on Side, where sending is off, so words being
 * typed can't land in Main.
 */
export function handleSideChatEvent(event: { bot_id?: unknown; user_id?: unknown; side?: unknown }, viewerId: string | null): void {
  if (typeof event.bot_id !== "string" || !event.bot_id) return;
  const userId = typeof event.user_id === "string" && event.user_id ? event.user_id : viewerId;
  if (!userId || (viewerId && userId !== viewerId)) return;
  if (isSideChat(event.side)) useSideChats.getState().applySide(event.bot_id, userId, event.side);
  else if (event.side === null) useSideChats.getState().applySide(event.bot_id, userId, null);
}
