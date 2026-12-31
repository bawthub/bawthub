"use client";

/**
 * useChatUiStore — bot-keyed UI state for the chat surface.
 *
 * Holds the per-bot pieces of UI that previously lived in component-local
 * `useState` / `useRef` inside `ChatUI` and therefore leaked across bot
 * switches:
 *
 *   - `draft`         — the composer textarea contents
 *   - `images`        — attachments queued to send (saved by savedAttachments.ts)
 *   - `scrollOffset`  — last known scroll position of the message list
 *   - `stickToBottom` — whether new content should auto-scroll into view
 *   - `timelineRange` — the Chat Timeline rail's date range (TASK-971)
 *
 * Every entry is keyed by `BotSlug`. Components on `/chat/[bot]` read and
 * write only the slice for their own bot via the typed selectors below — no
 * one component touches another bot's state. When the URL changes from
 * `/chat/codex` to `/chat/snark`, the same components re-render against
 * snark's slice; codex's draft, attachments, and scroll position remain
 * untouched, waiting for the next visit.
 *
 * TASK-4998: a conversation opened on its own has its own box, keyed by
 * `chatBoxKey`. The bot's ordinary chat keeps the bare slug.
 *
 * Persistence:
 *   - `draft`, `scrollOffset`, `stickToBottom` are persisted to localStorage
 *     so a reload restores them. A private conversation's box never is.
 *   - `images` can't go to localStorage (it holds no `File`), so this store
 *     writes it out empty. For chats, `savedAttachments.ts` keeps the unsent
 *     files in IndexedDB under the same key and puts them back after a reload.
 */

import { createContext, useCallback, useContext } from "react";
import { create } from "zustand";
import { persist, createJSONStorage, type StateStorage } from "zustand/middleware";
import { bindingHolds, messageUnder, type DraftBinding } from "@/lib/slashCommands";
import type { ImageAttachment } from "./useImageAttachments";
import { isPrivateSession, notePrivateSession } from "./threads/privateSessions";
import type { TimelineRange } from "./timeline/timelineRange";

const THREAD_MARK = "#thread:";

/** The message box of one conversation; no thread is the bot's ordinary chat. */
export const chatBoxKey = (botId: string, threadId?: string | null): string =>
  threadId ? `${botId}${THREAD_MARK}${threadId}` : botId;

/** The box of a conversation known to be private, so nothing in it is ever saved. */
export function privateBoxKey(botId: string, threadId: string | null): string {
  notePrivateSession({ private: true, session_id: threadId });
  return chatBoxKey(botId, threadId);
}

/** Whether a reload may find this box again: not a private one, nor an empty one of an opened conversation. */
function keepsBox(key: string, draft: string): boolean {
  const at = key.indexOf(THREAD_MARK);
  return at < 0 || (!!draft && !isPrivateSession(key.slice(at + THREAD_MARK.length)));
}

/**
 * Bot identifier — the slug as held in the URL. Accepted as plain `string`
 * here because reads are passive; the branded `BotSlug` type lives at the
 * navigation boundary (`useNavigateToBot`) where the safety actually matters.
 */
type Bot = string;

interface BotUiState {
  draft: string;
  /** The action the draft's "/name" was typed for; dropped once that name is gone from it. */
  binding?: DraftBinding | null;
  /** The message already in the box when the slash button put a command over it. */
  under?: string | null;
  images: ImageAttachment[];
  scrollOffset: number;
  stickToBottom: boolean;
  /** Legacy unscoped value, retained only until account migration settles. */
  timelineRange?: TimelineRange;
}

interface ChatUiStore {
  byBot: Record<string, BotUiState>;

  // Draft text -------------------------------------------------------------
  setDraft(bot: Bot, draft: string): void;
  /** Tie the draft's "/name" to an action, whatever happens to the command list. */
  bindDraft(bot: Bot, binding: DraftBinding): void;
  /** Mark `under` as a message the draft's command must not take as its words. */
  keepUnder(bot: Bot, under: string | null): void;

  // Image attachments ------------------------------------------------------
  setImages(bot: Bot, updater: (prev: ImageAttachment[]) => ImageAttachment[]): void;

  /** Forget everything unsent in this box: its chat is over. */
  clearBox(bot: Bot): void;

  // Scroll position --------------------------------------------------------
  setScrollOffset(bot: Bot, offset: number): void;
  setStickToBottom(bot: Bot, stick: boolean): void;
  consumeLegacyTimelineRange(bot: Bot): void;
}

const DEFAULT_BOT_UI: BotUiState = {
  draft: "",
  images: [],
  scrollOffset: 0,
  stickToBottom: true,
};

/** Preserve explicit legacy choices. The old 30d default cannot be distinguished
 * from a user's choice, so changing it during account migration would lose data. */
export function migrateTimelineDefault(persisted: unknown): unknown {
  return persisted;
}

const leaving = new Set<() => void>();

/** Run `work` when the page goes away, before the boxes are saved for the last time. */
export function beforeBoxesSaved(work: () => void): void {
  leaving.add(work);
}

/**
 * localStorage-backed persist storage whose WRITES are debounced.
 *
 * The composer draft is written to this store on every keystroke. With a plain
 * synchronous `localStorage.setItem`, each keystroke serialized and wrote every
 * bot's slice to disk on the main thread — the dominant chat-input lag source
 * (it scaled with bot count and draft length). Debouncing collapses a burst of
 * keystrokes into a single trailing write ~300ms after typing stops.
 *
 * Reads stay synchronous (they're rare and must be correct on load). A
 * pagehide/visibilitychange flush guarantees an in-flight write lands before a
 * reload or tab-close, so a fast refresh mid-burst never drops the latest draft.
 */
function createDebouncedLocalStorage(delayMs = 300): StateStorage {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: { name: string; value: string } | null = null;

  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (pending) {
      localStorage.setItem(pending.name, pending.value);
      pending = null;
    }
  };

  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", () => {
      for (const work of leaving) work();
      flush();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flush();
    });
  }

  return {
    getItem: (name) => localStorage.getItem(name),
    setItem: (name, value) => {
      pending = { name, value };
      if (timer) clearTimeout(timer);
      timer = setTimeout(flush, delayMs);
    },
    removeItem: (name) => {
      if (pending?.name === name) pending = null;
      localStorage.removeItem(name);
    },
  };
}

function withBot<S extends { byBot: Record<string, BotUiState> }>(
  state: S,
  bot: Bot,
  patch: Partial<BotUiState>,
): S {
  const current = state.byBot[bot] ?? DEFAULT_BOT_UI;
  return {
    ...state,
    byBot: { ...state.byBot, [bot]: { ...current, ...patch } },
  };
}

export const useChatUiStore = create<ChatUiStore>()(
  persist(
    (set) => ({
      byBot: {},

      setDraft: (bot, draft) => set((s) => {
        const { binding, under, draft: before } = s.byBot[bot] ?? DEFAULT_BOT_UI;
        return withBot(s, bot, { draft, binding: binding && bindingHolds(draft, binding) ? binding : null, under: messageUnder(draft, under, before) });
      }),

      keepUnder: (bot, under) => set((s) => withBot(s, bot, { under: messageUnder(s.byBot[bot]?.draft ?? "", under) })),

      bindDraft: (bot, binding) => set((s) => {
        const current = s.byBot[bot];
        const same = current?.binding?.name === binding.name && current.binding.actionId === binding.actionId;
        return same || !bindingHolds(current?.draft ?? "", binding) ? s : withBot(s, bot, { binding });
      }),

      setImages: (bot, updater) =>
        set((s) => {
          const current = s.byBot[bot] ?? DEFAULT_BOT_UI;
          return withBot(s, bot, { images: updater(current.images) });
        }),

      clearBox: (bot) => set((s) => {
        if (!s.byBot[bot]) return s;
        const { [bot]: gone, ...byBot } = s.byBot;
        for (const { previewUrl } of gone.images) if (previewUrl) URL.revokeObjectURL(previewUrl);
        return { byBot };
      }),

      setScrollOffset: (bot, scrollOffset) =>
        set((s) => withBot(s, bot, { scrollOffset })),

      setStickToBottom: (bot, stickToBottom) =>
        set((s) => withBot(s, bot, { stickToBottom })),

      consumeLegacyTimelineRange: (bot) =>
        set((s) => withBot(s, bot, { timelineRange: undefined })),
    }),
    {
      name: "bawthub-chat-ui",
      // Debounced writes — a synchronous localStorage.setItem on every keystroke
      // (draft is persisted) was the chat-input lag. See createDebouncedLocalStorage.
      storage: createJSONStorage(() => createDebouncedLocalStorage()),
      // Files and object URLs can't be written to localStorage; chats save
      // their attachments through savedAttachments.ts instead.
      partialize: (state) => ({
        byBot: Object.fromEntries(
          Object.entries(state.byBot).filter(([key, s]) => keepsBox(key, s.draft)).map(([bot, s]) => [
            bot,
            {
              draft: s.draft,
              binding: s.binding,
              under: s.under,
              images: [] as ImageAttachment[],
              scrollOffset: s.scrollOffset,
              stickToBottom: s.stickToBottom,
              timelineRange: s.timelineRange,
            },
          ]),
        ),
      }),
      version: 2,
      migrate: (persisted, version) => version < 2 ? migrateTimelineDefault(persisted) : persisted,
    },
  ),
);

// ---------------------------------------------------------------------------
// Selector hooks — the only API consumers should use.
// ---------------------------------------------------------------------------

/** Text a mockup's composer shows as its draft (TASK-3876); the store is never touched. */
export const SampleDraftContext = createContext<string | null>(null);

/**
 * Returns `[draft, setDraft]` for the given bot. Same shape as `useState`.
 *
 * The setter is stable per (bot, store) — safe to list in `useCallback` /
 * `useEffect` dependency arrays without thrashing.
 */
export function useChatDraft(bot: Bot): [string, (next: string) => void] {
  const draft = useChatUiStore((s) => s.byBot[bot]?.draft ?? "");
  const setDraft = useChatDraftSetter(bot);
  return [useContext(SampleDraftContext) ?? draft, setDraft];
}

/**
 * Write-only access to the draft. Unlike `useChatDraft`, this does NOT
 * subscribe the caller to draft changes — keystrokes won't re-render it.
 *
 * INP-critical: the draft updates on every keystroke. Any component that
 * subscribes to the value re-renders per character, so only the composer
 * itself should use `useChatDraft`; everything else (ChatUI, popups) must
 * use this setter + `getChatDraft()` for point-in-time reads.
 */
export function useChatDraftSetter(bot: Bot): (next: string) => void {
  const setDraftRaw = useChatUiStore((s) => s.setDraft);
  return useCallback((next: string) => setDraftRaw(bot, next), [bot, setDraftRaw]);
}

/** Point-in-time draft read without subscribing (e.g. inside handleSend). */
export function getChatDraft(bot: Bot): string {
  return useChatUiStore.getState().byBot[bot]?.draft ?? "";
}

/** Returns the image attachment slice for the given bot. All callbacks are stable per `bot`. */
export function useChatImages(bot: Bot): {
  images: ImageAttachment[];
  setImages: (updater: (prev: ImageAttachment[]) => ImageAttachment[]) => void;
} {
  const images = useChatUiStore((s) => s.byBot[bot]?.images ?? DEFAULT_BOT_UI.images);
  const setImagesRaw = useChatUiStore((s) => s.setImages);
  const setImages = useCallback(
    (updater: (prev: ImageAttachment[]) => ImageAttachment[]) =>
      setImagesRaw(bot, updater),
    [bot, setImagesRaw],
  );
  return { images, setImages };
}
