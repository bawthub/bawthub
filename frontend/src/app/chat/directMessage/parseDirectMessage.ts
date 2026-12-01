/**
 * `/msg` and `/m` — send one message to another bot from the current chat.
 *
 * The recipient is encoded in the draft itself (`/msg <slug> <body>`), never
 * in component state. That keeps the draft self-describing: it survives a
 * pane remount or bot switch without silently turning back into an ordinary
 * message for the bot whose composer it sits in.
 *
 * These triggers are built in and reserved: the custom slash-command API
 * rejects them (`@/lib/reservedSlashTriggers`), so a user-defined command can
 * never shadow them.
 */

import { isPrivateBot, type TaggedBot } from "@/lib/botTags";

/** The bot fields recipient matching needs (a `BotRecord` subset). */
export interface RecipientCandidate {
  slug: string;
  name: string;
}

/**
 * Who `/msg` may address: the listed roster minus the pane's own bot and any
 * protected bot. Private (or tags-unreadable) bots are excluded, so a protected
 * bot can't be picked or typed. The backend still authorizes every send.
 */
export function messageableRecipients<T extends RecipientCandidate & TaggedBot>(
  roster: readonly T[],
  selectedBot: string,
): T[] {
  return roster.filter((b) => b.slug !== selectedBot && !isPrivateBot(b));
}

export type DirectMessageDraft =
  /** Not a direct message: ordinary composer behaviour applies. */
  | { kind: "none" }
  /** Choosing a recipient. `query` is the recipient fragment typed so far. */
  | { kind: "picking"; trigger: string; query: string }
  /** Recipient resolved. `body` is everything after `/msg <recipient> `. */
  | { kind: "addressed"; trigger: string; recipient: string; body: string };

const NONE: DirectMessageDraft = { kind: "none" };
const HEADER = /^\/(msg|m)(?:$|[ \t]+)/i;

function norm(value: string): string {
  return value.trim().toLowerCase();
}

/** The one recipient a token names exactly (slug or display name), if unique. */
export function resolveRecipient<T extends RecipientCandidate>(
  candidates: readonly T[],
  token: string,
): T | null {
  const t = norm(token);
  if (!t) return null;
  const bySlug = candidates.find((c) => norm(c.slug) === t);
  if (bySlug) return bySlug;
  const byName = candidates.filter((c) => norm(c.name) === t);
  return byName.length === 1 ? byName[0] : null;
}

/**
 * Parse a composer draft. The header (`/msg <recipient>`) must be on the first
 * line; once addressed, the body may span lines.
 */
export function parseDirectMessage(
  draft: string,
  candidates: readonly RecipientCandidate[],
): DirectMessageDraft {
  const head = HEADER.exec(draft);
  if (!head) return NONE;
  const trigger = head[1].toLowerCase();
  const after = draft.slice(head[0].length);
  // Recipient token runs to the first whitespace (space, tab or newline).
  const tokenEnd = after.search(/\s/);
  if (tokenEnd === -1) return { kind: "picking", trigger, query: after };
  const token = after.slice(0, tokenEnd);
  const recipient = resolveRecipient(candidates, token);
  if (!recipient) return { kind: "picking", trigger, query: token };
  return {
    kind: "addressed",
    trigger,
    recipient: recipient.slug,
    body: after.slice(tokenEnd + 1),
  };
}

/** The draft text for a chosen recipient, keeping any body already typed. */
export function addressDraft(trigger: string, recipientSlug: string, body = ""): string {
  return `/${trigger} ${recipientSlug} ${body}`;
}

/**
 * Recipients matching `query`, best first:
 * 0 slug-prefix · 1 name-prefix · 2 slug-substring · 3 name-substring.
 * Ties keep the roster order. An empty query lists everyone.
 */
export function filterRecipients<T extends RecipientCandidate>(
  candidates: readonly T[],
  query: string,
): T[] {
  const q = norm(query);
  if (!q) return [...candidates];
  const rank = (c: T): number => {
    const slug = norm(c.slug);
    const name = norm(c.name);
    if (slug.startsWith(q)) return 0;
    if (name.startsWith(q)) return 1;
    if (slug.includes(q)) return 2;
    if (name.includes(q)) return 3;
    return 99;
  };
  return candidates
    .map((c, i) => ({ c, i, r: rank(c) }))
    .filter((x) => x.r < 99)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.c);
}
