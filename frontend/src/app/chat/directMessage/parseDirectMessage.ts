/**
 * `/msg` and `/m` — send one message to another bot from the current chat.
 *
 * The recipient is encoded in the draft itself (`/msg <slug> <body>`), never
 * in component state. That keeps the draft self-describing: it survives a
 * pane remount or bot switch without silently turning back into an ordinary
 * message for the bot whose composer it sits in.
 *
 * The names it answers to are the "direct-message" action's, minus any a saved
 * command has taken (`commandNames`).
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
  /**
   * Choosing a recipient. `query` is the recipient fragment typed so far;
   * `chosen` (present only when non-empty) holds the bots already listed
   * before it in a comma list (`/msg snark,ro`), and `rest` (likewise) the
   * message already written after the recipient.
   */
  | { kind: "picking"; trigger: string; query: string; chosen?: string[]; rest?: string }
  /**
   * Recipient resolved. `body` is everything after `/msg <recipient> `.
   * A comma list naming several bots (`/msg snark,rook hi`) also carries
   * `recipients`, every named slug in order; `recipient` is the first.
   */
  | { kind: "addressed"; trigger: string; recipient: string; recipients?: string[]; body: string };

const NONE: DirectMessageDraft = { kind: "none" };
/** "/msg" on its own or followed by a space. */
function readHeader(draft: string, names: readonly string[]): { trigger: string; length: number } | null {
  const head = /^\/(\S+)(?:$|[ \t]+)/.exec(draft);
  const trigger = head?.[1].toLowerCase();
  return trigger && names.some((name) => name.toLowerCase() === trigger) ? { trigger, length: head![0].length } : null;
}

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
 * `/msg all <body>` sends the same message to every agent bot `/msg` may
 * address. A real bot named "all" keeps the token, so it is never shadowed.
 */
export const ALL_RECIPIENT = "all";

/** Whether the "all" option is on offer for this roster. */
export function allowsAll(candidates: readonly RecipientCandidate[], broadcastCount: number): boolean {
  return broadcastCount > 0 && !resolveRecipient(candidates, ALL_RECIPIENT);
}

/** Whether a picker query still matches the "all" option (empty lists it). */
export function queryMatchesAll(query: string): boolean {
  return ALL_RECIPIENT.startsWith(norm(query));
}

/**
 * Picker rows for a query. "all" leads only on an empty query or the full
 * word; while a bot's name is being typed ("a", "al") the matching bots come
 * first, so Tab/Enter still picks that bot and never broadcasts by accident.
 */
export function pickerOptions<T>(
  matches: readonly T[],
  query: string,
  allowAll: boolean,
): (T | typeof ALL_RECIPIENT)[] {
  if (!allowAll || !queryMatchesAll(query)) return [...matches];
  const q = norm(query);
  return q === "" || q === ALL_RECIPIENT ? [ALL_RECIPIENT, ...matches] : [...matches, ALL_RECIPIENT];
}

/**
 * Parse a composer draft. The header (`/msg <recipient>`) must be on the first
 * line, under one of `names`; once addressed, the body may span lines. With `allowAll`, the token
 * `all` addresses every agent bot (recipient `ALL_RECIPIENT`). `under` is a
 * message `/msg` was typed over (`messageUnder`): never read for recipients.
 */
export function parseDirectMessage(
  draft: string,
  names: readonly string[],
  candidates: readonly RecipientCandidate[],
  allowAll = false,
  under: string | null = null,
): DirectMessageDraft {
  const head = readHeader(draft, names);
  if (!head) return NONE;
  const { trigger } = head;
  const after = draft.slice(head.length);
  const ownLength = under && after.endsWith(under) ? after.length - under.length : 0;
  const list = scanRecipientList(under ? after.slice(0, ownLength) : after);
  const rest = list.bodyStart === null ? under ?? "" : after.slice(list.bodyStart);
  if (list.names.length === 1) {
    // One recipient: a bot, or "all".
    const token = list.names[0];
    if (list.bodyStart === null) return picking(trigger, token, [], rest);
    const recipient = resolveRecipient(candidates, token);
    const toAll = !recipient && allowAll && norm(token) === ALL_RECIPIENT;
    if (!recipient && !toAll) return picking(trigger, token, [], rest);
    return {
      kind: "addressed",
      trigger,
      recipient: recipient ? recipient.slug : ALL_RECIPIENT,
      body: rest,
    };
  }
  // A comma list: every name must be a bot ("all" isn't one), each once.
  const chosen: string[] = [];
  const last = list.bodyStart === null ? list.names.length - 1 : list.names.length;
  for (let i = 0; i < last; i++) {
    const bot = resolveRecipient(candidates, list.names[i]);
    if (!bot) return picking(trigger, list.names[i], chosen, i === last - 1 ? rest : "");
    if (!chosen.includes(bot.slug)) chosen.push(bot.slug);
  }
  if (list.bodyStart === null) return picking(trigger, list.names[last], chosen, rest);
  return chosen.length === 1
    ? { kind: "addressed", trigger, recipient: chosen[0], body: rest }
    : { kind: "addressed", trigger, recipient: chosen[0], recipients: chosen, body: rest };
}

function picking(trigger: string, query: string, chosen: string[], rest = ""): DirectMessageDraft {
  return { kind: "picking", trigger, query, ...(chosen.length ? { chosen: [...chosen] } : {}), ...(rest ? { rest } : {}) };
}

/**
 * Split the recipient part of a draft: names separated by commas (spaces or
 * tabs allowed around a comma), ending at the first other whitespace.
 * `bodyStart` is where the body begins (one whitespace past the list), or
 * null while the list is still being typed.
 */
function scanRecipientList(after: string): { names: string[]; bodyStart: number | null } {
  const names: string[] = [];
  let pos = 0;
  for (;;) {
    const name = /^[^\s,]*/.exec(after.slice(pos))![0];
    names.push(name);
    pos += name.length;
    if (pos === after.length) return { names, bodyStart: null };
    const comma = /^[ \t]*,[ \t]*/.exec(after.slice(pos));
    if (!comma) {
      // A comma directly after a name always continues the list.
      return { names, bodyStart: pos + 1 };
    }
    pos += comma[0].length;
  }
}

/**
 * The draft after picking `slug` on top of the bots already `chosen`. With
 * `more`, the list stays open for another name (`/msg snark,`).
 */
export function addRecipientDraft(trigger: string, chosen: readonly string[], slug: string, more: boolean): string {
  const list = [...chosen.filter((s) => s !== slug), slug].join(",");
  return `/${trigger} ${list}${more ? "," : " "}`;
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
