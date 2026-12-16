/**
 * TASK-3257 / TASK-3316: a send made while the app is restarting is held and
 * sent, in order, when the app comes back, instead of failing with a raw
 * "turn-state lookup failed: HTTP 502".
 *
 * Only failures that prove nothing reached the app are held. Held sends are kept
 * in IndexedDB, so a page reload (a release reloads every open page) or a
 * reopened tab still sends each one once. A held send is re-sent by the
 * composer of its bot when that chat is open.
 */
import type { MessageAttachment } from "../useChatStore";
import { onAppResync } from "./appResync";
import { SteerRequestError } from "./steerRequest";
import { AppUnreachableError } from "./streamFailure";

const UNREACHABLE = /^Could not verify the active turn: turn-state lookup failed: (HTTP 50[234]|(?!HTTP ).+)$/;

/** True when a steer-path send failed only because the app was unreachable before delivery. */
export function failedBeforeAppReached(error: unknown): boolean {
  return error instanceof SteerRequestError && error.stage === "lookup" && UNREACHABLE.test(error.message);
}

/**
 * True when a chat POST can be held: the web server says it could not connect
 * to the app. A dropped connection or a gateway error may follow delivery, so
 * it is never replayed.
 */
export function chatPostFailedBeforeAppReached(error: unknown): boolean {
  return error instanceof AppUnreachableError;
}

/** Every image upload failed because the app (or web server) was unreachable. Uploads are safe to repeat. */
export function uploadsFailedBeforeAppReached(errors: ReadonlyArray<{ error: string }>): boolean {
  return errors.length > 0 && errors.every(({ error }) =>
    error === "app_unreachable" || /^Chat upload failed \(50[24]\)$/.test(error)
    || /Failed to fetch|Load failed|NetworkError/.test(error));
}

/** A held message's retry found the app still down; it stays first in line. */
export class AppStillDownError extends Error {
  constructor() { super("The app is still restarting"); this.name = "AppStillDownError"; }
}

/** The chat switched bot or user before a held message went out; it waits for its own chat. */
export class HeldSenderChangedError extends Error {
  constructor() { super("The chat changed before the held message was sent"); this.name = "HeldSenderChangedError"; }
}

export const HELD_SEND_NOTICE = "The server is restarting. Your message waits here and is sent when it's back.";
export const UNCERTAIN_SEND_NOTICE = "The page reloaded while this message was being sent, so it may already have reached the bot. It wasn't sent again; check above and resend it if it's missing:";

export interface HeldSend {
  messageId: string;
  userId: string;
  botId: string;
  /** The thread it was typed into; null is the bot's current thread. */
  sessionId: string | null;
  text: string;
  timestamp: string;
  /** Images not yet uploaded, re-uploaded on retry. */
  images: { dataUrl: string; filename: string }[];
  /** Images already uploaded before the outage. */
  attachments: MessageAttachment[];
  heldAt: number;
  /** A re-send was under way; after a reload its outcome is unknown. */
  inflight?: boolean;
}

/** Re-sends one held message; throws {@link AppStillDownError} while the app is down. */
export type HeldResend = (entry: HeldSend) => Promise<void>;

export interface HeldSender {
  userId: string;
  resend: HeldResend;
  /** Paint a held message (bubble and notice) in this chat. */
  showHeld: (entry: HeldSend) => void;
  /** Another page sent it: drop its bubble's waiting notice. */
  clearHeld: (entry: HeldSend) => void;
  /** A message whose re-send a reload cut off: show it, never re-send it. */
  showUncertain: (entry: HeldSend) => void;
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
  /** Run `work` holding a lock shared by every open page, queued behind any
   * page holding it. The browser frees it when a page dies. */
  withLock: <T>(name: string, work: () => Promise<T>) => Promise<T | null>;
}

const held: HeldSend[] = [];
const senders = new Map<string, HeldSender>();
const draining = new Set<string>();
let loaded: Promise<void> | null = null;
let unsubscribe: (() => void) | null = null;
let deps: Deps | null = null;

function current(): Deps {
  deps ??= {
    store: indexedDbStore(),
    listen: onAppResync,
    reloading: async () => (await import("@/lib/useVersionGate")).checkForNewBuild(),
    withLock: browserLock,
  };
  return deps;
}

function ensureLoaded(): Promise<void> {
  loaded ??= current().store.load().then((rows) => {
    const known = new Set(held.map((entry) => entry.messageId));
    held.push(...rows.filter((row) => !known.has(row.messageId)));
    held.sort((a, b) => a.heldAt - b.heldAt);
  }, (error: unknown) => { console.error("[ChatUI] held sends unreadable", error); });
  return loaded;
}

function persist(op: (store: HeldStore) => Promise<void>): Promise<void> {
  return op(current().store).catch((error: unknown) => { console.error("[ChatUI] held send not saved", error); });
}

function listenForApp(): void {
  if (unsubscribe) return;
  unsubscribe = current().listen(() => { for (const botId of senders.keys()) void drain(botId); });
}

/** Hold a send for the app's return; it is saved before this resolves. */
export async function holdSend(entry: HeldSend): Promise<void> {
  await ensureLoaded();
  held.push(entry);
  listenForApp();
  await persist((store) => store.put(entry));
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
async function sendOnce(entry: HeldSend, sender: HeldSender): Promise<"sent" | "down" | "changed" | "gone" | "uncertain"> {
  const store = current().store;
  const row = await store.get(entry.messageId);
  if (!row) return "gone";
  if (row.inflight) {
    // The page sending it died mid-send: it may have arrived. Never re-send.
    await store.remove(row.messageId);
    return "uncertain";
  }
  // A claim that can't be saved is not sent: a reload could repeat it.
  await store.put({ ...row, inflight: true });
  try {
    await sender.resend(row);
  } catch (error) {
    if (error instanceof AppStillDownError || error instanceof HeldSenderChangedError) {
      // Still down (or its chat closed): it stays first in line.
      await persist((s) => s.put(row));
      return error instanceof AppStillDownError ? "down" : "changed";
    }
    console.error("[ChatUI] held send failed", error);
  }
  await persist((s) => s.remove(row.messageId));
  return "sent";
}

async function browserLock<T>(name: string, work: () => Promise<T>): Promise<T | null> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (!locks) return work();
  // Queue behind another page's send: once it finishes, the row is re-read
  // (gone, or ours to send) and this page carries on with the next one.
  return locks.request(name, async () => work());
}

function drop(entry: HeldSend): void {
  const index = held.indexOf(entry);
  if (index >= 0) held.splice(index, 1);
}

async function drain(botId: string): Promise<void> {
  const sender = senders.get(botId);
  if (!sender || draining.has(botId)) return;
  draining.add(botId);
  let stillDown = false;
  try {
    if (!held.some((row) => row.botId === botId && row.userId === sender.userId)) return;
    if (await current().reloading()) return; // the new page sends them
    for (;;) {
      if (senders.get(botId) !== sender) return;
      const next = held.find((row) => row.botId === botId && row.userId === sender.userId);
      if (!next) return;
      // One page at a time per message: the lock is held through the send,
      // and the row is re-read inside it, so another page's send or removal wins.
      const outcome = await current().withLock(`bawthub-held-send:${next.messageId}`, () => sendOnce(next, sender))
        .catch((error: unknown) => { console.error("[ChatUI] held send not claimed", error); return null; });
      if (outcome === "down") { stillDown = true; return; } // waits for the next resync
      if (outcome === null || outcome === "changed") return; // handed to the chat open now, below
      drop(next);
      // A chat reopened mid-send may have repainted its notice: clear it.
      if (outcome === "gone" || outcome === "sent") (senders.get(botId) ?? sender).clearHeld(next);
      if (outcome === "uncertain") sender.showUncertain(next);
    }
  } finally {
    draining.delete(botId);
    if (!held.length) { unsubscribe?.(); unsubscribe = null; }
    // The chat was closed and reopened (or switched) mid-drain: its new
    // registration's own drain returned early, so hand the rest to it once.
    const now = senders.get(botId);
    if (!stillDown && now && now !== sender) void drain(botId);
  }
}

/** Messages waiting for the app, for tests and the restart strip. */
export function heldSendCount(): number {
  return held.length;
}

export function resetHeldSendsForTest(next: Partial<Deps> & { store: HeldStore }): void {
  held.length = 0;
  senders.clear();
  draining.clear();
  unsubscribe?.();
  unsubscribe = null;
  loaded = null;
  deps = { listen: onAppResync, reloading: async () => false, withLock: (_name, work) => work(), ...next };
}

const DB_NAME = "bawthub-held-sends";
const STORE = "sends";

function indexedDbStore(): HeldStore {
  const open = () => new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "messageId" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const run = async <T>(mode: IDBTransactionMode, op: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await open();
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const request = op(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(request.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error ?? new DOMException("Transaction aborted", "AbortError"));
      });
    } finally {
      db.close();
    }
  };
  return {
    load: () => run("readonly", (store) => store.getAll() as IDBRequest<HeldSend[]>),
    get: (messageId) => run("readonly", (store) => store.get(messageId) as IDBRequest<HeldSend | undefined>),
    put: async (entry) => { await run("readwrite", (store) => store.put(entry)); },
    remove: async (messageId) => { await run("readwrite", (store) => store.delete(messageId)); },
  };
}
