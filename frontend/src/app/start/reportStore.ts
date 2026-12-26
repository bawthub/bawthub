"use client";

/**
 * TASK-4073: each bot's topic report for the current user, one copy for the
 * start page and the chat. Read when a view first needs it and on app:resync;
 * after that every `topic_report` event carries the whole view.
 */
import { useEffect } from "react";
import { create } from "zustand";
import { onAppResync } from "@/lib/appResync";
import { eventTargetsDisplayedThread } from "@/app/chat/threads/currentDisplayedThread";
import { useMessageSessions } from "@/app/chat/threads/messageSessions";
import { useChatStore } from "@/app/chat/useChatStore";
import { useAppStore } from "@/lib/useAppStore";
import {
  changeReportWatch, fetchReportWatch, retryReport, setPhoneDeclined, type ReportChange, type ReportWatch,
} from "@/lib/topicReports";

interface ReportStore {
  /** Whose reports these are; another user starts empty. */
  user: string;
  /** Null: this bot makes no reports. Absent: not read yet. */
  watches: Record<string, ReportWatch | null>;
  failed: Record<string, true>;
}

export const useReportStore = create<ReportStore>()(() => ({ user: "", watches: {}, failed: {} }));

const reading = new Map<string, Promise<void>>();
/** Counts what was applied for each user and bot, so a slow read never replaces something newer. */
const applied = new Map<string, number>();
const keyOf = (user: string, bot: string) => `${user}\n${bot}`;

const currentUser = () => useAppStore.getState().selectedUser;

function apply(user: string, bot: string, watch: ReportWatch | null): void {
  if (user !== currentUser()) return;
  const key = keyOf(user, bot);
  applied.set(key, (applied.get(key) ?? 0) + 1);
  useReportStore.setState((state) => {
    const same = state.user === user;
    const failed = same ? { ...state.failed } : {};
    delete failed[bot];
    return { user, watches: { ...(same ? state.watches : {}), [bot]: watch }, failed };
  });
}

export function loadReport(bot: string): Promise<void> {
  const user = currentUser();
  if (!user || !bot) return Promise.resolve();
  const key = keyOf(user, bot);
  const running = reading.get(key);
  if (running) return running;
  const before = applied.get(key);
  const read = fetchReportWatch(bot, user)
    .then((watch) => { if (applied.get(key) === before || useReportStore.getState().watches[bot] === undefined) apply(user, bot, watch); })
    .catch(() => {
      if (user === currentUser()) useReportStore.setState((state) => (state.user === user ? { failed: { ...state.failed, [bot]: true } }
        : { user, watches: {}, failed: { [bot]: true } }));
    })
    .finally(() => { reading.delete(key); });
  reading.set(key, read);
  return read;
}

/** Saves a change and shows the server's answer. Throws the reason it was refused. */
export async function changeReport(bot: string, change: ReportChange): Promise<void> {
  const user = currentUser();
  apply(user, bot, await changeReportWatch(bot, user, change));
}

export async function tryReportNow(bot: string): Promise<void> {
  const user = currentUser();
  apply(user, bot, await retryReport(bot, user));
}

export async function declinePhone(bot: string, declined: boolean): Promise<void> {
  const user = currentUser();
  apply(user, bot, await setPhoneDeclined(bot, user, declined));
}

/** The bot's own message that tells the report, in the chat it was sent to. */
interface ReportMessage { id: string; content: string; timestamp: number; session_id: string; role: "assistant" }

/** A `topic_report` frame: the report as it now is, and the message that told it. */
export function handleTopicReport(event: {
  bot_id?: unknown; user_id?: unknown; report?: ReportWatch | null; message?: ReportMessage | null;
}): void {
  if (typeof event.bot_id !== "string" || typeof event.user_id !== "string") return;
  if (event.user_id.toLowerCase() !== currentUser().toLowerCase()) return;
  if (event.report !== undefined) apply(currentUser(), event.bot_id, event.report);
  const { message } = event;
  if (!message?.id || typeof message.content !== "string") return;
  useMessageSessions.getState().record(event.bot_id, [message.id], message.session_id);
  if (eventTargetsDisplayedThread(event.bot_id, message.session_id)) {
    useChatStore.getState().upsertMessage(event.bot_id, {
      id: message.id, role: "assistant", content: message.content, timestamp: message.timestamp,
      historyTimestamp: message.timestamp, sessionId: message.session_id,
    });
  }
}

/** Keeps `bot`'s report loaded while a view that shows it is open. */
export function useReportLoader(bot: string | null | undefined): void {
  const user = useAppStore((state) => state.selectedUser);
  useEffect(() => {
    if (!bot || !user) return;
    const state = useReportStore.getState();
    if (state.user !== user || state.watches[bot] === undefined) void loadReport(bot);
    return onAppResync(() => void loadReport(bot));
  }, [bot, user]);
}

/** The bot's report: undefined while unread, null when it makes none. */
export function useReportWatch(bot: string | null | undefined): ReportWatch | null | undefined {
  const user = useAppStore((state) => state.selectedUser);
  return useReportStore((state) => (bot && state.user === user ? state.watches[bot] : undefined));
}
