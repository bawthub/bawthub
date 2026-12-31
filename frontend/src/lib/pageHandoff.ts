/**
 * TASK-4620: a page a bot handed to its user because the site asks if they're
 * human. BawtHub's /api/page-handoffs streams its picture and passes on what
 * the user does there. Nothing here makes up, repeats or stores input.
 */
import { openLiveStream, type LiveStream } from "./liveStream";

/** Names the page inside its reply, for a link's `part` (llm-bawt's notification and card use it too). */
export const PAGE_PART = "page-handoff";

/** The part of the picture its check is in, in shares of it. `shape` is that part's width over its height. */
export interface PageCheck { x: number; y: number; width: number; height: number; shape: number }

export interface PageHandoff {
  id: string;
  site: string;
  why: string;
  /** The page's own address, when it has one the user can open. */
  url: string | null;
  /** Null when it isn't known, or needs the whole page. */
  check: PageCheck | null;
}

export type PageEnd = "cleared" | "done" | "cancelled" | "expired" | "lost";
export type PageState = "waiting" | PageEnd;

/** One thing the user did; `x` and `y` are shares of the picture's width and height, `dy` of its height. */
export type PageInput =
  | { type: "down" | "move" | "up"; x: number; y: number }
  | { type: "wheel"; x: number; y: number; dy: number }
  | { type: "text"; text: string }
  | { type: "key"; key: PageKey };

export const PAGE_KEYS = ["Enter", "Backspace", "Delete", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"] as const;
export type PageKey = (typeof PAGE_KEYS)[number];

export interface PageView {
  /** A data URL, or null while nothing of the page may be shown. */
  picture: string | null;
  note: string | null;
  /** The user answered and the check is still there. */
  stuck: boolean;
  check: PageCheck | null;
}

/** The server takes this many at once (`PageInput` in llm-bawt). */
const MAX_EVENTS = 200;
/** ... and this much text in one of them. */
export const MAX_TEXT = 500;

/** What is known of a page now. */
export interface PageNow {
  state: PageState;
  /** The last picture, kept while no card shows it. */
  view: PageView | null;
  /** `view` came over the stream that is open now, so the page takes input. */
  live: boolean;
  /** The stream couldn't be opened (again). */
  lost: boolean;
}

export interface FollowedPage {
  now: () => PageNow;
  /** Its stream is open while someone is subscribed, and until the page is over. */
  subscribe: (changed: () => void) => () => void;
  /** Opens a lost stream again. */
  retry: () => void;
}

/** How long a page's stream outlives the last card showing it. */
export const PAGE_LEFT_MS = 10_000;
const pages = new Map<string, FollowedPage>();

/**
 * The page, the same one for every card that shows it. A chat takes a card out as
 * its row leaves the rows it draws, and what a page says changes the card's height,
 * so with this kept in the card, one at that edge went in and out and opened a
 * stream each time (TASK-4765).
 */
export function followedPage(id: string): FollowedPage {
  let page = pages.get(id);
  if (!page) pages.set(id, page = followPage(id));
  return page;
}

function followPage(id: string): FollowedPage {
  let now: PageNow = { state: "waiting", view: null, live: false, lost: false };
  let stream: LiveStream | null = null;
  let leaving: ReturnType<typeof setTimeout> | undefined;
  const cards = new Set<() => void>();
  const set = (change: Partial<PageNow>) => {
    now = { ...now, ...change };
    for (const changed of [...cards]) changed();
  };
  const close = () => {
    stream?.close();
    stream = null;
  };
  const open = () => {
    if (stream || now.lost || now.state !== "waiting") return;
    const opened = stream = openLiveStream(`/api/page-handoffs/${id}/live`);
    opened.addEventListener("message", ({ data }) => {
      const said = JSON.parse(data) as { type?: string; state?: PageState; picture?: string | null; note?: string | null; stuck?: boolean; check?: PageCheck | null };
      if (said.type === "view") {
        set({ live: true, view: { picture: said.picture ? `data:image/jpeg;base64,${said.picture}` : null, note: said.note ?? null, stuck: said.stuck === true, check: said.check ?? null } });
      } else if (said.type === "state" && said.state) {
        if (said.state === "waiting") return;
        close();
        set({ state: said.state, view: null, live: false });
      }
    });
    opened.onerror = () => {
      if (stream !== opened || opened.readyState !== 2) return;
      stream = null;
      set({ live: false, lost: true });
    };
  };
  return {
    now: () => now,
    subscribe: (changed) => {
      clearTimeout(leaving);
      cards.add(changed);
      open();
      return () => {
        cards.delete(changed);
        if (cards.size || now.state !== "waiting") return;
        leaving = setTimeout(() => {
          close();
          set({ live: false, lost: false });
        }, PAGE_LEFT_MS);
      };
    },
    retry: () => {
      set({ lost: false });
      open();
    },
  };
}

async function post(id: string, path: string, body: unknown): Promise<void> {
  const response = await fetch(`/api/page-handoffs/${id}/${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  // Over: the stream says how it ended.
  if (!response.ok && response.status !== 410) throw new Error(`HTTP ${response.status}`);
}

export const endPage = (id: string, state: "done" | "cancelled") => post(id, "end", { state });

/**
 * Sends what the user does in order: one request at a time, each with all that gathered meanwhile.
 * What a pointer did says when (`t`, in ms), so the page gets a drag at the pace of their hand.
 */
export function pageSender(id: string, onResult: (failed: boolean) => void): (event: PageInput) => void {
  let waiting: (PageInput & { t?: number })[] = [];
  let sending = false;
  const run = async () => {
    sending = true;
    while (waiting.length) {
      const events = waiting.slice(0, MAX_EVENTS);
      waiting = waiting.slice(MAX_EVENTS);
      try {
        await post(id, "input", { events });
        onResult(false);
      } catch {
        waiting = []; // the page didn't get what these follow on from
        onResult(true);
      }
    }
    sending = false;
  };
  return (event) => {
    const pointer = event.type === "down" || event.type === "move" || event.type === "up";
    waiting.push(pointer ? { ...event, t: Math.round(performance.now()) } : event);
    if (!sending) void run();
  };
}
