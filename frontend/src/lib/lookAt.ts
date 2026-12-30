/**
 * TASK-3335: the homepage "Look at" list, shared by server and client.
 */

/** The saved setting the list is kept in. */
export const LOOK_AT_PREF_KEY = "home.lookAt";

/** The hard cap; the point of the list is that it stays short. */
export const LOOK_AT_CAP = 4;
export const LOOK_AT_TEXT_MAX = 160;
/** A review card's step can be this long (CHECK_LINK_STEP_MAX). */
export const LOOK_AT_ASK_MAX = 240;

export interface LookAtItem {
  id: string;
  /** What it is about; a line with no `ask` says everything here. */
  text: string;
  /** The question or action for the user (TASK-4469). */
  ask?: string | null;
  /** The TASK-N it belongs to. Worked out on read, never stored. */
  task?: string | null;
  /** An app path ("/tasks/tasks/TASK-12"), or null for a plain line. */
  link: string | null;
  /** The bot that added it, or the owner of the card it came from; empty when that card has no owner. */
  setBy: string;
  setAt: string;
  dismissedAt: string | null;
}

/** An in-app path: one leading slash, no scheme, no control characters. */
export function isLookAtLink(value: unknown): value is string {
  return typeof value === "string" && value.length <= 2000 && value.startsWith("/") && !value.startsWith("//")
    && ![...value].some((c) => c === "\\" || c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
}

/** A coordinator's list, normalized, or why it is refused. */
export function parseLookAtInput(input: unknown): { items: LookAtInput[] } | { error: string } {
  if (!Array.isArray(input)) return { error: "items must be a list" };
  if (input.length > LOOK_AT_CAP) return { error: `at most ${LOOK_AT_CAP} items` };
  const items: LookAtInput[] = [];
  for (const [index, raw] of input.entries()) {
    const entry = raw as { text?: unknown; ask?: unknown; link?: unknown } | null;
    const text = oneLine(entry?.text);
    if (!text) return { error: `item ${index + 1}: text is required` };
    if (text.length > LOOK_AT_TEXT_MAX) return { error: `item ${index + 1}: text over ${LOOK_AT_TEXT_MAX} characters` };
    if (entry?.ask != null && typeof entry.ask !== "string") return { error: `item ${index + 1}: ask must be text` };
    const ask = oneLine(entry?.ask) || null;
    if (ask && ask.length > LOOK_AT_ASK_MAX) return { error: `item ${index + 1}: ask over ${LOOK_AT_ASK_MAX} characters` };
    const link = entry?.link == null || entry.link === "" ? null : entry.link;
    if (link !== null && !isLookAtLink(link)) return { error: `item ${index + 1}: link must be an app path starting with /` };
    items.push({ text, ask, link });
  }
  return { items };
}

export interface LookAtInput { text: string; ask: string | null; link: string | null }

const oneLine = (value: unknown) => typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";

/** An item in one string, for places that don't show its parts apart. Empty for anything that isn't one. */
export function lookAtFullText(item: unknown): string {
  const { text, ask } = (item ?? {}) as { text?: unknown; ask?: unknown };
  return [text, ask].filter((part) => typeof part === "string" && part.trim()).join(": ");
}

/**
 * What a card's check steps ask: the last question in them, or with none the
 * longest step, since the short ones are the same on every card ("Say yes, or
 * what to change").
 */
export function askFromSteps(steps: unknown): string | null {
  const lines = (Array.isArray(steps) ? steps : []).map(oneLine).filter(Boolean);
  const question = lines.flatMap((line) => line.split(/(?<=[.?!])\s+/)).filter((sentence) => sentence.endsWith("?")).pop();
  const ask = question ?? lines.reduce((longest, line) => line.length > longest.length ? line : longest, "");
  return ask.slice(0, LOOK_AT_ASK_MAX) || null;
}

const TASK_CARD_PATH = /^\/tasks\/tasks\/(TASK-\d+)\/?$/i;

/** The TASK-N a link points at when it is a card link, so it can open the task popup in place. */
export function lookAtTaskRef(link: string | null): string | null {
  if (!link) return null;
  return TASK_CARD_PATH.exec(link.split(/[?#]/)[0])?.[1]?.toUpperCase() ?? null;
}

/** TASK-3630: a NEEDS_USER card's fields the derived Look at items need. */
export interface ReviewCardLinks {
  shortId: string;
  title: string;
  checkLinks: unknown;
  updatedAt: string;
  agentBotId: string | null;
}

const REVIEW_ID_PREFIX = "review:";
const PLAYGROUND_ITEM = /^\/bots\/playground\/?\?(?:[^#]*&)?open=pg_[A-Za-z0-9]+/;

export const isReviewItemId = (id: string) => id.startsWith(REVIEW_ID_PREFIX);

/** Small stable hash so a review item's id changes when its link does. */
function linkHash(link: string): string {
  let h = 5381;
  for (let i = 0; i < link.length; i += 1) h = ((h * 33) ^ link.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** Each NEEDS_USER card's Playground check links, as Look at items (one per link). */
export function reviewLookAtItems(cards: ReviewCardLinks[]): LookAtItem[] {
  const items: LookAtItem[] = [];
  for (const card of cards) {
    const links = Array.isArray(card.checkLinks) ? card.checkLinks as { label?: unknown; path?: unknown; steps?: unknown }[] : [];
    for (const link of links) {
      if (typeof link?.path !== "string" || !PLAYGROUND_ITEM.test(link.path) || !isLookAtLink(link.path)) continue;
      items.push({
        id: `${REVIEW_ID_PREFIX}${card.shortId}:${linkHash(link.path)}`,
        text: (oneLine(link.label) || oneLine(card.title)).slice(0, LOOK_AT_TEXT_MAX),
        ask: askFromSteps(link.steps),
        task: card.shortId,
        link: link.path,
        setBy: card.agentBotId ?? "",
        setAt: card.updatedAt,
        dismissedAt: null,
      });
    }
  }
  return items;
}
