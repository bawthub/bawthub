import { create } from "zustand";

/**
 * Bot rail unread dots (TASK-1593), shared so the notification center's
 * "Mark all" can clear them as well as the rail itself.
 *
 * A bot goes unread when its latest assistant preview key changes while the
 * user is not looking at it. "Seen" keys record the last key the user has
 * acknowledged; marking read syncs them to the latest published preview so a
 * refresh carrying the same reply does not bring the dot back.
 *
 * Only replies to turns a person started count (TASK-2001). A reply to a bot
 * delivery, wake-up or dispatch advances the seen key silently, so the next
 * user-turn reply still diffs correctly. A reply whose trigger is not resolved
 * yet ("unknown") holds the seen key until it is, rather than guessing.
 * Acknowledgment (viewing, markRead, markAllRead) is final for that key. A
 * silent advance is not: if that same reply later turns out to be a person's
 * (they steered that turn), it still goes unread.
 *
 * Client-only and not persisted: a reload starts with every bot read.
 */
export interface PreviewKey {
  key: string;
  /** Absent means user-started (callers that predate TASK-2001). */
  origin?: "user" | "other" | "unknown";
}

interface BotRailUnreadState {
  unread: Record<string, true>;
  /** Last preview key the user acknowledged, per bot. Not rendered. */
  seenKeys: Record<string, string>;
  /** Bots whose seen key was advanced past a bot-triggered reply without the
   * user acknowledging it. Not rendered. */
  silent: Record<string, true>;
  /** Latest preview keys the rail has published. Not rendered. */
  latestKeys: Record<string, string>;
  seeded: boolean;
  /** Diffs previews against seen keys and returns bots that just went unread. */
  observePreviews: (previews: Record<string, PreviewKey>, viewedSlug: string | null) => string[];
  markUnread: (slugs: readonly string[]) => void;
  markRead: (slug: string) => void;
  /**
   * Clears every dot. Takes the chat store's current previews, read at click
   * time: the rail's passive effect may not have diffed a reply that is
   * already published, and only syncing to it keeps the dot from returning.
   */
  markAllRead: (previews: Record<string, PreviewKey>) => void;
  reset: () => void;
}

function keysOf(previews: Record<string, PreviewKey>): Record<string, string> {
  const keys: Record<string, string> = {};
  for (const [slug, preview] of Object.entries(previews)) keys[slug] = preview.key;
  return keys;
}

const EMPTY = { unread: {}, seenKeys: {}, silent: {}, latestKeys: {}, seeded: false } as const;

export const useBotRailUnread = create<BotRailUnreadState>((set, get) => ({
  ...EMPTY,
  observePreviews: (previews, viewedSlug) => {
    const latestKeys = keysOf(previews);
    const { seeded, seenKeys, silent } = get();
    if (!seeded) {
      set({ seeded: true, seenKeys: latestKeys, silent: {}, latestKeys });
      return [];
    }
    const nextSeen = { ...seenKeys };
    const nextSilent = { ...silent };
    const newlyUnread: string[] = [];
    for (const [slug, key] of Object.entries(latestKeys)) {
      const previous = nextSeen[slug];
      const origin = previews[slug]?.origin ?? "user";
      if (!previous || slug === viewedSlug) {
        nextSeen[slug] = key;
        delete nextSilent[slug];
        continue;
      }
      if (previous === key) {
        // Only a silently skipped reply can still turn into an unread one.
        if (nextSilent[slug] && origin === "user") {
          delete nextSilent[slug];
          newlyUnread.push(slug);
        }
        continue;
      }
      if (origin === "unknown") continue;
      nextSeen[slug] = key;
      if (origin === "other") {
        nextSilent[slug] = true;
      } else {
        delete nextSilent[slug];
        newlyUnread.push(slug);
      }
    }
    set({ seenKeys: nextSeen, silent: nextSilent, latestKeys });
    return newlyUnread;
  },
  markUnread: (slugs) =>
    set((s) => {
      const added = slugs.filter((slug) => !s.unread[slug]);
      if (added.length === 0) return s;
      const unread = { ...s.unread };
      for (const slug of added) unread[slug] = true;
      return { unread };
    }),
  markRead: (slug) =>
    set((s) => {
      const latest = s.latestKeys[slug];
      const seenKeys = latest ? { ...s.seenKeys, [slug]: latest } : s.seenKeys;
      let silent = s.silent;
      if (silent[slug]) {
        silent = { ...silent };
        delete silent[slug];
      }
      if (!s.unread[slug]) return { seenKeys, silent };
      const unread = { ...s.unread };
      delete unread[slug];
      return { unread, seenKeys, silent };
    }),
  markAllRead: (previews) =>
    set((s) => {
      const latestKeys = { ...s.latestKeys, ...keysOf(previews) };
      return {
        seeded: true,
        latestKeys,
        seenKeys: { ...s.seenKeys, ...latestKeys },
        silent: {},
        unread: anyBotRailUnread(s) ? {} : s.unread,
      };
    }),
  reset: () => set({ ...EMPTY }),
}));

export function anyBotRailUnread(state: Pick<BotRailUnreadState, "unread">): boolean {
  for (const _ in state.unread) return true;
  return false;
}
