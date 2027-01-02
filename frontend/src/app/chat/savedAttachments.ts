"use client";

/**
 * TASK-4002: unsent attachments survive a reload, like the draft text does.
 *
 * Each picture or file in a chat's message box is copied to IndexedDB under the
 * same key as that chat's draft, tagged with the user it belongs to. The copy
 * goes when the attachment leaves the box, whoever takes it out. A send is the
 * exception: it empties the box before it uploads, so its copies stay until the
 * send lets go of them. A reload in between puts them back in the box, unsent.
 * TASK-5049: a message that failed gets its copies back, for a reload to do the
 * same (stream/unsentWords.ts decides which).
 *
 * Only chats that call `useSavedAttachments` are saved; the task and studio
 * forms share the store but keep nothing. Saving is best effort: if the browser
 * refuses, the attachment still works until the page closes.
 */
import { useLayoutEffect } from "react";
import { idbStore, type IdbStore } from "@/lib/idbStore";
import { readImageFile } from "@/lib/readImageFile";
import { measureLocalImage } from "./localAttachmentPreview";
import { useChatUiStore } from "./useChatUiStore";
import type { ImageAttachment } from "./useImageAttachments";

export interface SavedAttachment {
  id: string;
  /** Draft key: the bot slug, or its side chat's key. */
  key: string;
  userId: string;
  kind: ImageAttachment["kind"];
  file: File;
  original?: File;
  shareKey?: string;
  /** Box order: save time, then position within one attach. */
  savedAt: number;
  position: number;
}

export type SavedAttachmentStore = Pick<IdbStore<SavedAttachment>, "load" | "put" | "remove">;

/** A saved row, with the thread that was open when it was attached. */
export interface SavedCopy { row: SavedAttachment; threadId: string | null }

interface Pane { key: string; threadId: string | null; isPrivate: boolean }

let store: SavedAttachmentStore = idbStore<SavedAttachment>("bawthub-draft-attachments", "attachments", "id");
/** Chat panes on screen, to know whether a box is in a private conversation. */
const panes = new Set<Pane>();
/** Whose attachments each box holds. Outlives the pane: a call can still empty the box. */
const owners = new Map<string, string>();
const saved = new Map<string, SavedCopy>();
/** Each box's latest read of its saved copies. */
const restores = new Map<string, Promise<void>>();
/** Taken out of the box by a send that hasn't finished, or that failed. */
const sending = new Set<string>();
/** Attached in a private conversation: never saved, even after leaving it. */
const neverSaved = new Set<string>();
let swapping = false;
let unsubscribe: (() => void) | null = null;
let queue: Promise<void> = Promise.resolve();

/** One write at a time, so a removal can't overtake its own save. */
function enqueue(work: () => Promise<void>): void {
  queue = queue.then(work).catch((error: unknown) => {
    console.warn("[attachments] couldn't update the saved copy; it works until the page closes", error);
  });
}

const boxOf = (key: string) => useChatUiStore.getState().byBot[key]?.images ?? [];

function save(key: string, images: readonly ImageAttachment[]): void {
  const userId = owners.get(key);
  if (!userId) return; // saved once its chat knows who is writing
  const open = [...panes].filter((pane) => pane.key === key);
  const isPrivate = open.some((pane) => pane.isPrivate);
  const savedAt = Date.now();
  images.forEach((img, position) => {
    if (saved.has(img.id) || neverSaved.has(img.id)) return;
    if (isPrivate) { neverSaved.add(img.id); return; }
    write({
      threadId: open[0]?.threadId ?? null,
      row: {
        id: img.id, key, userId, kind: img.kind, file: img.file, savedAt, position,
        ...(img.original ? { original: img.original } : {}),
        ...(img.shareKey ? { shareKey: img.shareKey } : {}),
      },
    });
  });
}

function write(copy: SavedCopy): void {
  const { row } = copy;
  saved.set(row.id, copy);
  // Removed again before its turn came: nothing to save.
  enqueue(async () => { if (saved.has(row.id)) await store.put(row); });
}

function forget(id: string): void {
  sending.delete(id);
  if (saved.delete(id)) enqueue(() => store.remove(id));
}

/** The copies these have on disk. Attached in a private conversation: none. */
export function savedCopies(images: readonly ImageAttachment[]): SavedCopy[] {
  return images.flatMap(({ id }) => saved.get(id) ?? []);
}

/** Their message failed: keep them for `key`'s box, which gets them on a reload. */
export function keepForReload(copies: readonly SavedCopy[], key: string): void {
  for (const { row, threadId } of copies) {
    if (neverSaved.has(row.id)) continue;
    sending.add(row.id);
    write({ threadId, row: { ...row, key } });
  }
}

/** Their message arrived, was deleted or went out again. */
export function dropCopies(copies: readonly SavedCopy[]): void {
  for (const { row } of copies) forget(row.id);
}

const DROPPED_KEY = "bawthub-dropped-attachments";
const readDropped = (): string[] => {
  try { return JSON.parse(localStorage.getItem(DROPPED_KEY) ?? "[]") as string[]; } catch { return []; }
};

/** The same while the page goes away: the disk may not answer in time, so the next page finishes it. */
export function dropCopiesOnExit(copies: readonly SavedCopy[]): void {
  if (copies.length === 0) return;
  try { localStorage.setItem(DROPPED_KEY, JSON.stringify([...readDropped(), ...copies.map(({ row }) => row.id)])); } catch { /* storage full: best effort */ }
  dropCopies(copies);
}

async function finishDropping(): Promise<void> {
  const ids = readDropped();
  if (ids.length === 0) return;
  for (const id of ids) await store.remove(id);
  const left = readDropped().filter((id) => !ids.includes(id));
  if (left.length > 0) localStorage.setItem(DROPPED_KEY, JSON.stringify(left));
  else localStorage.removeItem(DROPPED_KEY);
}

/** A send is taking these out of the box; keep their copies until it settles. */
export function keepWhileSending(images: readonly ImageAttachment[]): void {
  for (const { id } of images) sending.add(id);
}

/** Sent or removed for good. */
export function forgetSaved(images: readonly ImageAttachment[]): void {
  for (const { id } of images) forget(id);
}

function watchBoxes(): void {
  unsubscribe ??= useChatUiStore.subscribe((state, prev) => {
    if (swapping || state.byBot === prev.byBot) return;
    for (const key of owners.keys()) {
      const now = state.byBot[key]?.images;
      const before = prev.byBot[key]?.images;
      if (now === before) continue;
      const ids = new Set(now?.map((img) => img.id));
      for (const img of before ?? []) if (!ids.has(img.id) && !sending.has(img.id)) forget(img.id);
      for (const id of ids) sending.delete(id); // given back by a send
      save(key, now ?? []);
    }
  });
}

async function toAttachment(row: SavedAttachment): Promise<ImageAttachment | null> {
  const base = {
    id: row.id, file: row.file, kind: row.kind,
    ...(row.original ? { original: row.original } : {}), ...(row.shareKey ? { shareKey: row.shareKey } : {}),
  };
  if (row.kind === "file") return { ...base, previewUrl: "", dataUrl: "" };
  const dataUrl = await readImageFile(row.file).catch(() => null);
  if (!dataUrl) return null;
  return { ...base, previewUrl: URL.createObjectURL(row.file), dataUrl: measureLocalImage(dataUrl) };
}

/** Put this user's saved attachments back, ahead of anything attached since. */
async function restore(key: string, userId: string): Promise<void> {
  await queue;
  await finishDropping();
  const rows = (await store.load())
    .filter((row) => row.key === key && row.userId === userId)
    .sort((a, b) => a.savedAt - b.savedAt || a.position - b.position);
  if (rows.length === 0) return;
  const read = await Promise.all(rows.map(toAttachment));
  const drop = (img: ImageAttachment) => { if (img.previewUrl) URL.revokeObjectURL(img.previewUrl); };
  if (owners.get(key) !== userId) { read.forEach((img) => img && drop(img)); return; }
  const box = boxOf(key);
  const back: ImageAttachment[] = [];
  read.forEach((img, i) => {
    const { id } = rows[i];
    if (img && (sending.has(id) || box.some((other) => other.id === id))) { drop(img); return; }
    saved.set(id, { row: rows[i], threadId: null });
    // Unreadable, or the share sheet already attached the same shared file.
    if (!img || (img.shareKey && box.some((other) => other.shareKey === img.shareKey))) {
      if (img) drop(img);
      forget(id);
    } else back.push(img);
  });
  if (back.length > 0) useChatUiStore.getState().setImages(key, (prev) => [...back, ...prev]);
}

/** Another user is writing here now: their box, not the last user's. */
function changeOwner(key: string, userId: string): void {
  const previous = owners.get(key);
  if (previous === userId) return;
  if (previous) {
    const left = boxOf(key);
    swapping = true; // the last user's copies stay, for when they are back
    try { useChatUiStore.getState().setImages(key, () => []); } finally { swapping = false; }
    for (const img of left) if (img.previewUrl) URL.revokeObjectURL(img.previewUrl);
  }
  owners.set(key, userId);
  save(key, boxOf(key));
  restores.set(key, restore(key, userId).catch((error: unknown) => console.warn("[attachments] couldn't read saved copies", error)));
}

/** Resolves once this box has back what a reload left, if anything. */
export const savedAttachmentsRestored = (key: string): Promise<void> => restores.get(key) ?? Promise.resolve();

/** Save this chat's unsent attachments, and put back the ones a reload left. */
export function useSavedAttachments(
  key: string,
  userId: string | null | undefined,
  { threadId = null, isPrivate = false }: { threadId?: string | null; isPrivate?: boolean } = {},
): void {
  // Before paint, so one user never sees a frame of another's pictures.
  useLayoutEffect(() => {
    if (!key || !userId) return;
    const pane: Pane = { key, threadId, isPrivate };
    panes.add(pane);
    if (isPrivate && threadId) {
      // Attached here before the page knew this conversation is private.
      for (const [id, copy] of [...saved]) if (copy.row.key === key && copy.threadId === threadId) { forget(id); neverSaved.add(id); }
    }
    watchBoxes();
    changeOwner(key, userId);
    return () => { panes.delete(pane); };
  }, [key, userId, threadId, isPrivate]);
}

/** Tests: a fresh page over `next`. Resolves nothing; await `savedAttachmentsSettled`. */
export function reloadSavedAttachmentsForTest(next: SavedAttachmentStore): void {
  unsubscribe?.();
  unsubscribe = null;
  panes.clear();
  owners.clear();
  saved.clear();
  restores.clear();
  sending.clear();
  neverSaved.clear();
  queue = Promise.resolve();
  store = next;
}

export async function savedAttachmentsSettled(): Promise<void> {
  await queue;
}
