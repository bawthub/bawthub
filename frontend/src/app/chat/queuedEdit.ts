/**
 * TASK-4093: editing the user's own queued message.
 *
 * Edit takes the message back from the queue first, so it can never be sent
 * while it is open; the box opens once the server confirms. What the caller
 * says in a call joins its end, and "send it" or Send queues it again as one
 * new message. The words are saved in this browser before anything is
 * cancelled and stay until the new message is accepted, so a reload, a dropped
 * call or a refused send never loses them.
 *
 * One message per user and bot is open at a time, shared by this browser's windows.
 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { joinWord } from "../dictation/dictationText";
import { notify } from "@/lib/notifications/notify";
import { takeEndKeyword } from "../spokenKeyword";
import { routeTypedTextToCall, useVoiceCallControls } from "../voiceCallControls";
import { useAppStore } from "@/lib/useAppStore";
import { appendToDraft } from "./appendToDraft";
import { cancelQueuedSteer, type TakenBack } from "./cancelQueuedSteer";
import { requestDeliveryCancel } from "./cancelQueuedDelivery";
import { deleteChatMessage } from "./history/useDeleteMessage";
import { makeMessageId } from "./makeMessageId";
import type { Message, MessageAttachment } from "./messageTypes";
import { isSideMessage } from "./sideChat/sideChatStore";
import { AppStillDownError, holdSend, type HeldSend } from "./stream/appDownHold";
import { showHeldSend } from "./stream/useResendRegistrations";
import { getCurrentDisplayedThread } from "./threads/currentDisplayedThread";
import { useChatStore } from "./useChatStore";
import { chatBoxKey } from "./useChatUiStore";
import { joinsSettled } from "./stream/sendJoin";
import { useOrdinaryQueuedDeliveries } from "./turns/ordinaryQueuedDeliveries";

/** Where the message waits: in a running turn, or as its own next turn. */
export type QueuedPlace = { kind: "steer"; turnId: string } | { kind: "delivery"; deliveryId: string };

export interface QueuedEdit {
  messageId: string;
  botId: string;
  userId: string;
  /** The thread it was queued in; null is the bot's ordinary chat. */
  sessionId: string | null;
  original: string;
  text: string;
  attachments: MessageAttachment[];
  place: QueuedPlace;
  /** holding: being taken back. sending: queued again, not accepted yet. */
  phase: "holding" | "editing" | "sending";
  /** "Send it" was said while the message was still being taken back. */
  finishWhenOpen?: boolean;
  /** The last send. Outside a call the same words keep its id, so the server
   *  drops the second copy of one that got through. `before`: messages with the
   *  same words that were there already. */
  attempt?: { id?: string; text: string; before: string[]; assetIds?: string[] };
  originalAttachments?: MessageAttachment[];
  uploadBlocked?: boolean;
  /** That send, or one through a call, may have arrived. */
  unsure?: boolean;
}

interface QueuedEditsState {
  edits: Record<string, QueuedEdit>;
  put: (edit: QueuedEdit) => void;
  patch: (key: string, change: Partial<QueuedEdit>) => void;
  close: (key: string) => void;
}

const STORAGE_KEY = "bawthub-queued-edits";

export const useQueuedEdits = create<QueuedEditsState>()(persist((set) => ({
  edits: {},
  put: (edit) => set((s) => ({ edits: { ...s.edits, [queuedEditKey(edit.botId, edit.userId)]: edit } })),
  patch: (key, change) => set((s) => (s.edits[key] ? { edits: { ...s.edits, [key]: { ...s.edits[key], ...change } } } : s)),
  close: (key) => set((s) => {
    if (!s.edits[key]) return s;
    const edits = { ...s.edits };
    delete edits[key];
    return { edits };
  }),
}), { name: STORAGE_KEY, version: 1, storage: createJSONStorage(() => localStorage) }));

export const queuedEditKey = (botId: string, userId: string): string => `${userId}:${botId}`;
const read = (key: string): QueuedEdit | undefined => useQueuedEdits.getState().edits[key];
const isSameText = (m: Message, text: string) => m.role === "user" && m.content.trim() === text;
const sameFiles = (files: readonly MessageAttachment[] = [], ids: string[] = []) =>
  files.length === ids.length && files.every((file, i) => file.assetId === ids[i]);
const sameThread = (a: string | null | undefined, b: string | null | undefined) => (a || null) === (b || null);

export function useQueuedEdit(botId: string, userId: string): QueuedEdit | undefined {
  return useQueuedEdits((s) => s.edits[queuedEditKey(botId, userId)]);
}

/** The edit that takes what the caller says now, if there is one. */
function callEdit(edits: Record<string, QueuedEdit>, bot: string | null | undefined, thread: string | null): QueuedEdit | undefined {
  const edit = bot ? edits[queuedEditKey(bot, useAppStore.getState().selectedUser)] : undefined;
  return edit && edit.phase !== "sending" && sameThread(edit.sessionId, thread) ? edit : undefined;
}

/** True while speech in the call with `bot` joins a queued message. */
export function useCallEditsQueued(bot: string | null | undefined): boolean {
  const thread = useVoiceCallControls((s) => s.callThread);
  return useQueuedEdits((s) => !!callEdit(s.edits, bot, thread));
}

type EditSender = (text: string, options: { held: HeldSend; onNotSent: (reason: string, definite: boolean) => void }) => Promise<unknown>;
const senders = new Map<string, EditSender>();

/** The open chat of `botId` sends its edited messages. Returns the unregister. */
export function registerQueuedEditSender(botId: string, send: EditSender): () => void {
  senders.set(botId, send);
  return () => { if (senders.get(botId) === send) senders.delete(botId); };
}

/** Side chats never queue, and a private bot's attachments aren't stored, so neither can be edited. */
export function canEditQueued(message: Message): boolean {
  return !!message.id && !message.uploading && !isSideMessage(message)
    && !message.attachments?.some((a) => a.inline)
    && (!!message.attachments?.length || !message.imageDataUrls?.some(Boolean));
}

function append(text: string, spoken: string): string {
  const said = spoken.trim();
  return said ? text + joinWord(text.slice(-1), said) : text;
}

/** What the user added: only the new words when the original is untouched. */
function addition({ original, text }: QueuedEdit): string {
  return (text.startsWith(original) ? text.slice(original.length) : text).trim();
}

/** Edit: take the message back from the queue, then open it. */
export async function startQueuedEdit(message: Message, botId: string, userId: string, place: QueuedPlace): Promise<void> {
  const key = queuedEditKey(botId, userId);
  if (read(key) || !canEditQueued(message)) return;
  const edit: QueuedEdit = {
    messageId: message.id!, botId, userId, place, sessionId: getCurrentDisplayedThread(botId),
    original: message.content, text: message.content, attachments: message.attachments ?? [], phase: "holding",
  };
  // Words still counting down in the call belong to the message being edited.
  const { pendingSubmit, controls, callThread, setPendingSubmit } = useVoiceCallControls.getState();
  if (pendingSubmit && controls?.callBot === botId && sameThread(callThread, edit.sessionId) && controls.cancelPending()) {
    setPendingSubmit(null);
    edit.text = append(edit.text, pendingSubmit.text);
  }
  useQueuedEdits.getState().put(edit);
  await takeBack(key);
}

/** TASK-4901: messages sent right before Edit, here or on another device, joined
 * this one or not. It is edited as it was when taken back, which this window may
 * not have heard yet; what was said since stays. */
function takeWhole(key: string, taken?: TakenBack): void {
  const edit = read(key);
  if (!edit) return;
  const row = useChatStore.getState().bots[edit.botId]?.messages.find((message) => message.id === edit.messageId);
  const original = taken?.text ?? row?.content ?? edit.original;
  const attachments = taken?.attachments ?? (row ? row.attachments ?? [] : edit.attachments);
  useQueuedEdits.getState().patch(key, { original, text: original + edit.text.slice(edit.original.length), attachments, originalAttachments: attachments });
}

async function takeBack(key: string): Promise<void> {
  const edit = read(key);
  if (!edit) return;
  const { messageId, botId, userId, place } = edit;
  const joining = joinsSettled(messageId);
  if (joining) {
    await joining;
    takeWhole(key);
  }
  if (place.kind === "delivery") useOrdinaryQueuedDeliveries.getState().cancelling(messageId, place.deliveryId);
  const { outcome, taken } = place.kind === "steer"
    ? await cancelQueuedSteer({ messageId, botId, userId, turnId: place.turnId })
    : await requestDeliveryCancel(place.deliveryId);
  if (place.kind === "delivery" && outcome === "uncertain") useOrdinaryQueuedDeliveries.getState().retryCancel(messageId, place.deliveryId);
  const now = read(key); // speech may have joined it meanwhile
  if (now?.messageId !== messageId || now.phase !== "holding") return;
  if (outcome === "cancelled") {
    takeWhole(key, taken);
    useQueuedEdits.getState().patch(key, { phase: "editing" });
    void deleteChatMessage(botId, messageId);
    if (now.finishWhenOpen) void finishQueuedEdit(key);
    return;
  }
  const added = addition(now);
  if (outcome === "started") {
    notify.info(added ? "The bot already picked that message up, so what you added goes as a new message."
      : "The bot already picked that message up. What you add now goes as a new message.", { source: "chat" });
    if (!added) return useQueuedEdits.getState().close(key);
    useQueuedEdits.getState().put({ ...now, original: "", text: added, attachments: [], originalAttachments: [], phase: "editing" });
    void finishQueuedEdit(key);
    return;
  }
  useQueuedEdits.getState().close(key);
  appendToDraft(chatBoxKey(botId, edit.sessionId), added);
  notify.warning(`Couldn't take that message back, so it may still be sent as it was.${added ? " What you added is in the message box." : ""}`, { source: "chat" });
}

export function setQueuedEditText(key: string, text: string): void {
  if (read(key)?.phase === "editing") useQueuedEdits.getState().patch(key, { text });
}

/** An utterance in the call with `bot`: true when an open queued message took it. */
export function queuedEditHears(bot: string, spoken: string, { finish = true }: { finish?: boolean } = {}): boolean {
  const edit = callEdit(useQueuedEdits.getState().edits, bot, useVoiceCallControls.getState().callThread);
  if (!edit) return false;
  const key = queuedEditKey(edit.botId, edit.userId);
  const { text, matched } = finish ? takeEndKeyword(spoken, useVoiceCallControls.getState().sendKeyword) : { text: spoken, matched: false };
  useQueuedEdits.getState().patch(key, { text: append(edit.text, text), ...(matched && edit.phase === "holding" ? { finishWhenOpen: true } : {}) });
  // After the caller has cancelled the server's copy of this utterance: a send
  // before that would carry it too, "send it" included.
  if (matched && edit.phase === "editing") queueMicrotask(() => void finishQueuedEdit(key));
  return true;
}

/** The voice cleanup threw words away as noise; a lone "send it" still finishes the edit. */
export function queuedEditHearsDropped(bot: string, spoken: string): boolean {
  return takeEndKeyword(spoken, useVoiceCallControls.getState().sendKeyword).matched && queuedEditHears(bot, spoken);
}

/** Queue the edited message again. It closes only once the new message is accepted. */
export async function finishQueuedEdit(key: string, delivery: Pick<import("./stream/sendOptions").SendMessageOptions, "afterTurn" | "steerPriority"> = {}): Promise<void> {
  const edit = read(key);
  const text = edit?.text.trim() ?? "";
  if (!edit || edit.phase !== "editing") return;
  if (edit.uploadBlocked) {
    notify.warning("Finish or remove the pending attachments before sending.", { source: "chat", dedupeKey: `queued-edit:${key}` });
    return;
  }
  if (!text && !edit.attachments.length) return;
  const { botId, userId, sessionId, attachments } = edit;
  const assetIds = attachments.map(a => a.assetId);
  const store = useQueuedEdits.getState();
  const mine = () => { const now = read(key); return now?.messageId === edit.messageId && now.phase === "sending"; };
  const reopen = (reason: string, unsure: boolean) => {
    if (!mine()) return;
    store.patch(key, { phase: "editing", unsure });
    notify.warning(`${reason} Your message is still open for editing.`, { source: "chat", dedupeKey: `queued-edit:${key}` });
  };
  // A window opened meanwhile may have reopened it as unsure; it did arrive.
  const accepted = () => {
    const now = read(key);
    if (now?.messageId === edit.messageId && (mine() || now.unsure) && now.text.trim() === text && sameFiles(now.attachments, assetIds) && !now.uploadBlocked) store.close(key);
  };

  const before = [edit.messageId, ...(useChatStore.getState().bots[botId]?.messages ?? []).filter((m) => isSameText(m, text)).map((m) => m.id!)];
  store.patch(key, { phase: "sending", attempt: { text, before, assetIds }, unsure: undefined });
  if (routeTypedTextToCall(botId, text, {
    sessionId, assetIds,
    restore: () => reopen("The call didn't take that message.", false),
    admitted: accepted,
    unsure: () => reopen("The call couldn't confirm that message.", true),
  })) return;

  const send = senders.get(botId);
  if (!send) return reopen("Open this bot's chat to send it.", false);
  const id = (edit.attempt?.text === text && sameFiles(attachments, edit.attempt.assetIds) && edit.attempt.id) || makeMessageId();
  store.patch(key, { attempt: { id, text, before, assetIds } });
  const held: HeldSend = {
    messageId: id, userId, botId, sessionId, text, timestamp: new Date().toISOString(), images: [], attachments, heldAt: Date.now(),
  };
  let refused = false;
  try {
    const result = await send(text, { ...delivery, held, onNotSent: (reason, definite) => { refused = true; reopen(reason, !definite); } });
    if (result === false && !refused) return reopen("The message wasn't sent.", false);
  } catch (error) {
    if (error instanceof AppStillDownError) {
      // The app is restarting: it waits with the other held sends, saved.
      showHeldSend(held);
      await holdSend(held);
    } else return reopen(error instanceof Error ? error.message : String(error), true);
  }
  if (!refused) accepted();
}

/** Cancel requeues only the original and leaves the existing composer draft alone. */
export function keepOriginalQueued(key: string): void {
  const edit = read(key);
  if (!edit || edit.phase !== "editing") return;
  const attachments = edit.originalAttachments ?? edit.attachments;
  if (!edit.original.trim() && !attachments.length) return useQueuedEdits.getState().close(key);
  useQueuedEdits.getState().patch(key, { text: edit.original, attachments, uploadBlocked: false });
  void finishQueuedEdit(key);
}

/** Close an edit whose message is in the chat. A call confirms typed text only
 * once the bot answers, which a busy bot may not do for minutes. */
export function settleArrivedEdits(): void {
  for (const [key, { phase, attempt, unsure, text, botId, attachments, uploadBlocked }] of Object.entries(useQueuedEdits.getState().edits)) {
    if (!attempt || uploadBlocked || text.trim() !== attempt.text || !sameFiles(attachments, attempt.assetIds)) continue;
    // A chat's own send shows its bubble before the server has it, and withdraws it if it fails.
    const waiting = phase === "sending" ? !attempt.id : phase === "editing" && unsure;
    if (waiting && useChatStore.getState().bots[botId]?.messages.some((m) => m.id === attempt.id
      || (isSameText(m, attempt.text) && sameFiles(m.attachments, attempt.assetIds) && !attempt.before.includes(m.id!)))) useQueuedEdits.getState().close(key);
  }
}

/** After a reload: finish taking a message back, and reopen one whose send was cut off. */
export function resumeQueuedEdits(): void {
  for (const [key, edit] of Object.entries(useQueuedEdits.getState().edits)) {
    if (edit.phase === "sending") useQueuedEdits.getState().patch(key, { phase: "editing", unsure: true });
    else if (edit.phase === "holding") void takeBack(key);
  }
}

if (typeof window !== "undefined") {
  setTimeout(resumeQueuedEdits); // once every module it calls has loaded
  useChatStore.subscribe(settleArrivedEdits);
  window.addEventListener("storage", (event) => {
    if (event.key === STORAGE_KEY) void useQueuedEdits.persist.rehydrate();
  });
}
