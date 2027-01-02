/**
 * TASK-3257 / TASK-3316: a send made while the app is restarting is held and
 * sent, in order, when the app comes back, instead of failing with a raw
 * "turn-state lookup failed: HTTP 502".
 *
 * A send whose connection dropped may or may not have arrived (TASK-4160). It is
 * held too, marked `inflight`, and the server is asked for the message by id
 * before it goes again, so it is never sent twice. Held sends are kept in
 * IndexedDB, so a page reload (a release reloads every open page) or a reopened
 * tab still sends each one once. An open chat re-sends its own bot's messages;
 * for a closed one HeldSendHost does, from any page (TASK-4198).
 *
 * The app's return is announced by `app:resync`, but an outage the event stream
 * never noticed brings none, so waiting messages are also retried, slower and
 * slower, until they go (TASK-4239).
 */
import { UNREACHABLE } from "@/lib/apiClient";
import { idbStore } from "@/lib/idbStore";
import { chatUploadFile, chatUploadImage, type ChatUploadResult } from "@/lib/uploads";
import type { MessageAttachment } from "../useChatStore";
import type { SavedCopy } from "../savedAttachments";
import { onAppResync } from "@/lib/appResync";
import { SteerRequestError } from "./steerRequest";
import { sessionDetailsUrl } from "../threads/sessionDetailsApi";
import { AppUnreachableError, SendUnconfirmedError } from "./streamFailure";

const LOOKUP_UNREACHABLE = /^Could not verify the active turn: turn-state lookup failed: (HTTP 50[234]|(?!HTTP ).+)$/;

/** True when a steer-path send failed only because the app was unreachable before delivery. */
export function failedBeforeAppReached(error: unknown): boolean {
  return error instanceof SteerRequestError && error.stage === "lookup" && LOOKUP_UNREACHABLE.test(error.message);
}

/**
 * True when the web server says it could not connect to the app, so nothing was
 * delivered. A dropped connection or a gateway error may follow delivery: see
 * {@link chatPostUnconfirmed}.
 */
export function chatPostFailedBeforeAppReached(error: unknown): boolean {
  return error instanceof AppUnreachableError;
}

/** The chat POST got no answer from the app: it may or may not have arrived. */
export function chatPostUnconfirmed(error: unknown): boolean {
  return error instanceof SendUnconfirmedError;
}

/**
 * TASK-4239: whether a send that got no answer arrived, for one that can't be
 * held; null when the server can't be asked. An offline browser is not waited for.
 */
export async function unansweredSendArrived(message: SentMessage): Promise<boolean | null> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return null;
  await new Promise((resolve) => setTimeout(resolve, current().checkDelayMs));
  return current().arrived(message);
}

/** Whether the server has the message, or null when it could not be asked. */
async function messageArrived(entry: SentMessage): Promise<boolean | null> {
  try {
    const response = await fetch(sessionDetailsUrl({
      messageId: entry.messageId, botId: entry.botId, userId: entry.userId, limit: 1,
    }), { cache: "no-store", signal: AbortSignal.timeout(10_000) });
    return response.ok ? true : response.status === 404 ? false : null;
  } catch { return null; }
}

/** Every image upload failed because the app (or web server) was unreachable. Uploads are safe to repeat. */
export function uploadsFailedBeforeAppReached(errors: ReadonlyArray<{ error: string }>): boolean {
  return errors.length > 0 && errors.every(({ error }) =>
    error === "app_unreachable" || /^Chat upload failed \(50[24]\)$/.test(error)
    || error === UNREACHABLE);
}

/** A held message's retry found the app still down; it stays first in line. */
export class AppStillDownError extends Error {
  constructor() { super("The app is still restarting"); this.name = "AppStillDownError"; }
}

/** A held message's re-send lost its connection; it is checked before the next try. */
export class HeldSendUnconfirmedError extends Error {
  constructor() { super("The connection dropped while sending"); this.name = "HeldSendUnconfirmedError"; }
}

/** The chat switched bot or user before a held message went out; it waits for its own chat. */
export class HeldSenderChangedError extends Error {
  constructor() { super("The chat changed before the held message was sent"); this.name = "HeldSenderChangedError"; }
}

/** A closed chat's message was refused for good: it stays saved for its chat.
 * `definite`: it can't have arrived, so the server need not be asked again. */
export class HeldSendRefusedError extends Error {
  constructor(message: string, readonly definite: boolean) { super(message); this.name = "HeldSendRefusedError"; }
}

export const HELD_SEND_NOTICE = "The server is restarting. Your message waits here and is sent when it's back.";
export const UNCONFIRMED_SEND_NOTICE = "Can't reach the server. Your message waits here and is sent when the connection is back.";
/** Time for a message that did arrive to be saved before it is looked up. */
const UNCONFIRMED_CHECK_DELAY_MS = 3000;
/** The wait before the nth retry of a waiting message: 3 s, doubling to 30 s. */
const retryDelay = (attempt: number) => Math.min(30_000, 3000 * 2 ** attempt);

export interface HeldSend {
  messageId: string;
  userId: string;
  botId: string;
  /** The thread it was typed into; null is the bot's current thread. */
  sessionId: string | null;
  text: string;
  timestamp: string;
  /** Images not yet uploaded, re-uploaded on retry: the full-size `original` when there is one. */
  images: { dataUrl: string; filename: string; original?: File }[];
  /** Images already uploaded before the outage. */
  attachments: MessageAttachment[];
  /** The box's saved copies of both, for the box if the re-send fails (TASK-5051). */
  copies?: readonly SavedCopy[];
  heldAt: number;
  /** A send got no answer (dropped, or cut off by a reload): ask the server before sending. */
  inflight?: boolean;
  /** Refused while its chat was closed: only the open chat tries it again. */
  needsChat?: boolean;
}

/** Upload a held message's images, each at the size it was picked when that was kept. */
export function uploadHeldImages(held: HeldSend): Promise<ChatUploadResult[]> {
  const options = { source: "chat_upload" as const, entityId: held.userId, targetBot: held.botId, sessionId: held.sessionId };
  return Promise.all(held.images.map(({ dataUrl, filename, original }) =>
    original ? chatUploadFile(original, { ...options, modelCopy: dataUrl }) : chatUploadImage(dataUrl, filename, options)));
}

/** What the server is asked about: is this message there? */
type SentMessage = Pick<HeldSend, "messageId" | "userId" | "botId">;

/** Re-sends one held message; throws {@link AppStillDownError} while the app is
 * down and {@link HeldSendUnconfirmedError} when the send got no answer. */
export type HeldResend = (entry: HeldSend) => Promise<void>;

export interface HeldSender {
  userId: string;
  resend: HeldResend;
  /** Paint a held message (bubble and notice) in this chat. */
  showHeld: (entry: HeldSend) => void;
  /** It arrived, or another page sent it: drop its bubble's waiting notice. */
  clearHeld: (entry: HeldSend) => void;
  /** Set on the sender that stands in while the bot's chat is closed: tell the
   * user its message was refused. */
  onRefused?: (entry: HeldSend, error: HeldSendRefusedError) => void;
}

export interface HeldStore {
  load(): Promise<HeldSend[]>;
  get(messageId: string): Promise<HeldSend | undefined>;
  put(entry: HeldSend): Promise<void>;
  remove(messageId: string): Promise<void>;
}

interface Deps {
  store: HeldStore;
  listen: typeof onAppResync;
  /** Resolves true when the page is reloading onto a new build: don't send now. */
  reloading: () => Promise<boolean>;
  arrived: (entry: SentMessage) => Promise<boolean | null>;
  checkDelayMs: number;
  /** Milliseconds before retry number `attempt`; null never retries by itself. */
  retryDelay: (attempt: number) => number | null;
  /** Run `work` holding a lock shared by every open page, queued behind any
   * page holding it. The browser frees it when a page dies. */
  withLock: <T>(name: string, work: () => Promise<T>) => Promise<T | null>;
}

const held: HeldSend[] = [];
const senders = new Map<string, HeldSender>();
/** Stand-ins for closed chats; an open chat always goes first. */
const standIns = new Map<string, HeldSender>();
const senderFor = (botId: string) => senders.get(botId) ?? standIns.get(botId);
/** Told when the held messages change, while something watches them. */
const watchers = new Set<() => void>();
const changed = () => { for (const notifyWatcher of watchers) notifyWatcher(); };
const draining = new Set<string>();
/** The next retry of each bot's waiting messages, and how many came before it. */
const retries = new Map<string, { attempt: number; timer: ReturnType<typeof setTimeout> | null }>();
let loaded: Promise<void> | null = null;
let unsubscribe: (() => void) | null = null;
let deps: Deps | null = null;

function current(): Deps {
  deps ??= {
    store: idbStore<HeldSend>("bawthub-held-sends", "sends", "messageId"),
    listen: onAppResync,
    reloading: async () => (await import("@/app/useVersionGate")).checkForNewBuild(),
    arrived: messageArrived,
    checkDelayMs: UNCONFIRMED_CHECK_DELAY_MS,
    retryDelay,
    withLock: browserLock,
  };
  return deps;
}

function ensureLoaded(): Promise<void> {
  loaded ??= readSaved().then(() => {});
  return loaded;
}

/** Take in saved messages this page doesn't know yet; returns those. */
async function readSaved(): Promise<HeldSend[]> {
  try {
    const rows = await current().store.load();
    const known = new Set(held.map((entry) => entry.messageId));
    const added = rows.filter((row) => !known.has(row.messageId));
    held.push(...added);
    held.sort((a, b) => a.heldAt - b.heldAt);
    if (added.length) changed();
    return added;
  } catch (error) {
    console.error("[ChatUI] held sends unreadable", error);
    return [];
  }
}

/** Another tab may have held messages since this page read
 * them, and may be closed by now, so read them again before sending. */
async function readOtherTabs(): Promise<void> {
  for (const entry of await readSaved()) {
    const chat = senders.get(entry.botId);
    if (chat?.userId === entry.userId) chat.showHeld(entry);
  }
}

async function sendAll(): Promise<void> {
  await ensureLoaded();
  await readOtherTabs();
  for (const botId of new Set([...senders.keys(), ...standIns.keys()])) void drain(botId);
}

function persist(op: (store: HeldStore) => Promise<void>): Promise<void> {
  return op(current().store).catch((error: unknown) => { console.error("[ChatUI] held send not saved", error); });
}

function listenForApp(): void {
  if (unsubscribe) return;
  unsubscribe = current().listen(() => void sendAll());
}

/** Hold a send for the app's return; it is saved before this resolves. */
export async function holdSend(entry: HeldSend): Promise<void> {
  await ensureLoaded();
  held.push(entry);
  listenForApp();
  await persist((store) => store.put(entry));
  changed(); // a stand-in may send it at once, and looks for the saved row
  // One lost request with the event stream still up brings no resync: look for
  // it now. A message the app refused as down waits for the first retry.
  if (entry.inflight) void drain(entry.botId);
  else scheduleRetry(entry.botId);
}

/** Try `botId`'s waiting messages again after a while. One timer per bot. */
function scheduleRetry(botId: string): void {
  const retry = retries.get(botId) ?? { attempt: 0, timer: null };
  if (retry.timer) return;
  const delay = current().retryDelay(retry.attempt);
  if (delay === null) return;
  retry.attempt++;
  retry.timer = setTimeout(() => {
    retry.timer = null;
    void retryWaiting(botId);
  }, delay);
  retries.set(botId, retry);
}

function stopRetrying(botId: string): void {
  const timer = retries.get(botId)?.timer;
  if (timer) clearTimeout(timer);
  retries.delete(botId);
}

/** A failed send repaints its bubble, so ask first whether the app is back. */
async function retryWaiting(botId: string): Promise<void> {
  const sender = senderFor(botId);
  const next = sender && held.find((row) => row.botId === botId && row.userId === sender.userId);
  if (!next) return stopRetrying(botId); // the next sender to register starts over
  if (await current().arrived(next) === null) scheduleRetry(botId);
  else await drain(botId);
}

/**
 * The open composer for `botId` sends its held messages. Registering paints
 * them and tries to send them now (the app may already be back, e.g. after
 * a reload). Returns the unregister.
 */
export function registerHeldSender(botId: string, sender: HeldSender): () => void {
  senders.set(botId, sender);
  void ensureLoaded().then(async () => {
    if (senders.get(botId) !== sender) return;
    for (const entry of held.filter((row) => row.botId === botId && row.userId === sender.userId)) {
      sender.showHeld(entry);
    }
    if (held.some((row) => row.botId === botId)) { listenForApp(); await drain(botId); }
  });
  return () => { if (senders.get(botId) === sender) senders.delete(botId); };
}

/** Stand in for `botId`'s chat while it is closed. Returns the unregister. */
export function registerHeldStandIn(botId: string, sender: HeldSender & Required<Pick<HeldSender, "onRefused">>): () => void {
  standIns.set(botId, sender);
  void ensureLoaded().then(() => { if (senderFor(botId) === sender) void drain(botId); });
  return () => { if (standIns.get(botId) === sender) standIns.delete(botId); };
}

/** Load the saved messages and keep up with them, on every page. */
export function watchHeldSends(onChange: () => void): () => void {
  watchers.add(onChange);
  void ensureLoaded();
  listenForApp();
  return () => { watchers.delete(onChange); stopListeningIfIdle(); };
}

/** The bots with a message of `userId` waiting, as a stable string for React. */
export function heldBotsKey(userId: string): string {
  return JSON.stringify([...new Set(held.filter((row) => row.userId === userId).map((row) => row.botId))].sort());
}

function stopListeningIfIdle(): void {
  if (!held.length && !watchers.size) { unsubscribe?.(); unsubscribe = null; }
}

/**
 * A history load replaced `botId`'s transcript, which drops the local-only
 * held bubbles and notices: paint them again on top of it.
 */
export function repaintHeldSends(botId: string): void {
  const sender = senders.get(botId);
  if (!sender) return;
  for (const entry of held.filter((row) => row.botId === botId && row.userId === sender.userId)) {
    sender.showHeld(entry);
  }
}

/** Send one claimed message. Runs under its lock. */
async function sendOnce(entry: HeldSend, sender: HeldSender): Promise<"sent" | "down" | "changed" | "gone" | "refused"> {
  const store = current().store;
  const row = await store.get(entry.messageId);
  if (!row) return "gone";
  if (row.needsChat && sender.onRefused) return "refused"; // said so already
  if (row.inflight) {
    await new Promise((resolve) => setTimeout(resolve, current().checkDelayMs));
    const arrived = await current().arrived(row);
    if (arrived === null) return "down";
    if (arrived) {
      await store.remove(row.messageId);
      return "sent";
    }
  }
  // A claim that can't be saved is not sent: a reload could repeat it.
  await store.put({ ...row, inflight: true, needsChat: undefined });
  try {
    await sender.resend(row);
  } catch (error) {
    if (error instanceof HeldSendUnconfirmedError) return "down"; // stays saved as inflight
    if (error instanceof AppStillDownError || error instanceof HeldSenderChangedError) {
      // Still down (or its chat closed): it stays first in line.
      await persist((s) => s.put({ ...row, inflight: undefined, needsChat: undefined }));
      return error instanceof AppStillDownError ? "down" : "changed";
    }
    if (error instanceof HeldSendRefusedError && sender.onRefused) {
      await persist((s) => s.put({ ...row, inflight: error.definite ? undefined : true, needsChat: true }));
      sender.onRefused(row, error);
      return "refused";
    }
    console.error("[ChatUI] held send failed", error);
  }
  await persist((s) => s.remove(row.messageId));
  return "sent";
}

async function browserLock<T>(name: string, work: () => Promise<T>): Promise<T | null> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (!locks) return work();
  // Queue behind another page's send: once it finishes, the queue is re-read
  // and this page carries on with whatever is left.
  return locks.request(name, async () => work());
}

function drop(entry: HeldSend): void {
  const index = held.indexOf(entry);
  if (index < 0) return;
  held.splice(index, 1);
  changed();
}

async function drain(botId: string): Promise<void> {
  const sender = senderFor(botId);
  if (!sender || draining.has(botId)) return;
  draining.add(botId);
  let stillDown = false;
  try {
    const first = () => held.find((row) => row.botId === botId && row.userId === sender.userId);
    if (!first()) return;
    if (await current().reloading()) return; // the new page sends them
    for (;;) {
      if (senderFor(botId) !== sender || !first()) return;
      // One page at a time per chat: the lock is held through the send. The
      // oldest message is picked from the shared queue inside it, so one from
      // another tab goes first, and another page's send or removal wins.
      const claim = await current().withLock(`bawthub-held-sends:${JSON.stringify([sender.userId, botId])}`, async () => {
        await readOtherTabs();
        const next = first();
        return next ? { next, outcome: await sendOnce(next, sender) } : null;
      }).catch((error: unknown) => { console.error("[ChatUI] held send not claimed", error); return null; });
      if (!claim) return;
      const { next, outcome } = claim;
      if (outcome === "down") { stillDown = true; return; } // waits for the next resync or retry
      if (outcome === "changed" || outcome === "refused") return; // left for its chat, below if it is open now
      stopRetrying(botId); // it goes through again: the next outage starts over
      drop(next);
      // A chat reopened mid-send may have repainted its notice: clear it.
      if (outcome === "gone" || outcome === "sent") (senderFor(botId) ?? sender).clearHeld(next);
    }
  } finally {
    draining.delete(botId);
    stopListeningIfIdle();
    // The chat was opened, closed or switched mid-drain: the new sender's own
    // drain returned early (or never ran), so hand the rest to it once.
    const now = senderFor(botId);
    if (stillDown) scheduleRetry(botId);
    else if (now && now !== sender) void drain(botId);
  }
}

/** Messages waiting for the app, for tests and the restart strip. */
export function heldSendCount(): number {
  return held.length;
}

export function resetHeldSendsForTest(next: Partial<Deps> & { store: HeldStore }): void {
  held.length = 0;
  senders.clear();
  standIns.clear();
  watchers.clear();
  draining.clear();
  for (const botId of [...retries.keys()]) stopRetrying(botId);
  unsubscribe?.();
  unsubscribe = null;
  loaded = null;
  deps = { listen: onAppResync, reloading: async () => false, arrived: async () => null, checkDelayMs: 0, retryDelay: () => null, withLock: (_name, work) => work(), ...next };
}
