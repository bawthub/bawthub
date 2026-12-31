import type { Message, MessageAttachment } from "../messageTypes";
import { withoutSenderEnvelope } from "../threads/sessionLabel";
import { isGrownFrom, joinText } from "./joinedText";
import { useChatStore } from "../useChatStore";

/**
 * TASK-4901: messages drawn as one.
 *
 * A message that joins one still waiting has `joinedTo` from its first frame,
 * so it is never a bubble of its own first. The user's own sends become one row
 * once the server says they joined (`absorbJoined`). Waiting messages from one
 * bot stay separate deliveries and only draw as one.
 */
const composed = new WeakMap<Message, Message>();

/** The rows to draw: each message with the ones that joined it. An unchanged
 *  row keeps its identity, so it doesn't draw again. */
export function composeJoined(messages: Message[]): Message[] {
  if (!messages.some((message) => message.joinedTo)) return messages;
  const present = new Set(messages.map((message) => message.id));
  const groups = new Map<string, Message[]>();
  // The first one stands in for a head that isn't loaded.
  const headOf = ({ id, joinedTo }: Message) => joinedTo ?? id;
  for (const message of messages) {
    const head = message.joinedTo;
    if (!head) continue;
    const group = groups.get(head);
    if (group) group.push(message);
    else groups.set(head, [message]);
  }
  return messages.flatMap((message) => {
    const group = groups.get(headOf(message) ?? "");
    if (!group) return [message];
    if (present.has(message.joinedTo ?? message.id)) return message.joinedTo ? [] : [withJoined(message, group)];
    return group[0] === message ? [withJoined(message, group.slice(1))] : [];
  });
}

function withJoined(head: Message, group: Message[]): Message {
  // The bot has this one: what it was given may include the rest already, and if
  // not they get their own bubble (heldBotMessages.ts).
  const others = head.unsent ? group : group.filter((message) => !message.unsent);
  if (!others.length) return head;
  const ids = others.map((message) => message.id!);
  const next: Message = { ...head, ...merged([head, ...others]), joinedIds: ids };
  if (others.some((message) => message.uploading)) next.uploading = true;
  const last = composed.get(head);
  if (last && last.content === next.content && last.uploading === next.uploading
    && same(last.joinedIds, ids) && same(last.attachments, next.attachments) && same(last.imageDataUrls, next.imageDataUrls)) return last;
  composed.set(head, next);
  return next;
}

const same = (a: readonly unknown[] = [], b: readonly unknown[] = []) => a.length === b.length && a.every((value, i) => value === b[i]);

function merged(parts: Message[]): Pick<Message, "content" | "attachments" | "imageDataUrls"> {
  const attachments = parts.flatMap((part) => part.attachments ?? []);
  const imageDataUrls = parts.flatMap((part) => part.imageDataUrls ?? []);
  return {
    content: joinText(...parts.map(({ content, author }, i) =>
      i && author?.entityType === "bot" ? withoutSenderEnvelope(content, author.entityId) : content)),
    attachments: attachments.length ? attachments : undefined,
    imageDataUrls: imageDataUrls.length ? imageDataUrls : undefined,
  };
}

/** Put `rows` in place of the ones with their ids, in one paint; null removes one. */
function replaceMessages(botId: string, rows: ReadonlyMap<string, Message | null>): void {
  useChatStore.setState(({ bots }) => ({ bots: { ...bots, [botId]: { ...bots[botId], messages: bots[botId].messages.flatMap((message) => {
    const next = message.id ? rows.get(message.id) : undefined;
    return next === null ? [] : [next ?? message];
  }) } } }));
}

/** Sends the server added to another; a late local write must not redraw them. */
const absorbed = new Set<string>();
export const wasAbsorbed = (messageId: string): boolean => absorbed.has(messageId);

/** The server added `joinedIds` to `headId`: one row from here on. `saved` is the
 *  server's copy of it, which is ignored when older than what is on screen. */
export function absorbJoined(botId: string, headId: string, joinedIds: string[],
  saved: { content?: string; attachments?: MessageAttachment[] } = {}): void {
  for (const id of joinedIds) absorbed.add(id);
  while (absorbed.size > 200) absorbed.delete(absorbed.values().next().value!);
  const { messages } = useChatStore.getState().getBotState(botId);
  const head = messages.find((message) => message.id === headId);
  if (!head) return; // not loaded: a joined row keeps showing by itself
  const joined = messages.filter((message) => message.id !== headId && joinedIds.includes(message.id!));
  const local = merged([head, ...joined]);
  const content = saved.content === undefined ? local.content
    : isGrownFrom(head.content, saved.content) ? head.content : saved.content;
  const attachments = saved.attachments && saved.attachments.length >= (head.attachments?.length ?? 0) ? saved.attachments : local.attachments;
  if (!joined.length && content === head.content && attachments?.length === head.attachments?.length) return;
  replaceMessages(botId, new Map<string, Message | null>([
    [headId, { ...head, content, attachments, imageDataUrls: attachments?.length ? undefined : local.imageDataUrls }],
    ...joined.map(({ id }) => [id!, null] as const),
  ]));
}

/** Draw `messageId` as part of `headId`, or by itself again. */
export function linkMessage(botId: string, messageId: string, headId: string | undefined): void {
  const row = useChatStore.getState().getBotState(botId).messages.find((message) => message.id === messageId);
  if (row && row.joinedTo !== headId) replaceMessages(botId, new Map([[messageId, { ...row, joinedTo: headId }]]));
}
