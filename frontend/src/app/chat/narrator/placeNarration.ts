import { replySourceId } from "../assistantFollowUps";
import { isMessageAuthorSelf } from "../messageAuthor";
import type { Message } from "../messageTypes";
import { isLiveVoiceLine } from "./narratorLine";

export interface PlacedNarration {
  /** The transcript without the lines that sit in a reply. */
  messages: Message[];
  /** What Narrator said, by the message whose bubble shows it: the reply, the
   *  prompt whose reply is still being written, or its own first line. */
  lines: ReadonlyMap<string, Message[]>;
  /** Where each line that has no row of its own is shown. */
  hosts: ReadonlyMap<string, string>;
}

const isNarrators = (message: Message) => message.role === "assistant" && isLiveVoiceLine(message.id);

/** TASK-4696: everything Narrator says about one reply is one bubble, under it. A
 *  line names the prompt of the reply it tells (TASK-4742); one that names none goes
 *  with the user's last message. Words that go with no reply keep a row. */
export function placeNarration(
  messages: Message[],
  { inFlight, viewer, live }: {
    /** Prompts whose reply is being written. */
    inFlight: ReadonlySet<string>;
    viewer: string;
    /** The line being said, before the chat has it. */
    live: Message | null;
  },
): PlacedNarration {
  const all = live ? [...messages, live] : messages;
  if (!all.some(isNarrators)) return { messages, lines: NONE, hosts: NO_HOSTS };

  const rest = all.filter((message) => !isNarrators(message));
  const replyTo = new Map<string, string>();
  rest.forEach((message, index) => {
    const source = replySourceId(rest, index);
    if (source && message.id) replyTo.set(source, message.id);
  });
  const last = rest.at(-1);
  const hostFor = (prompt: string | undefined) => {
    if (!prompt) return undefined;
    // The last prompt always has a reply slot after it, even between turns.
    return replyTo.get(prompt) ?? (inFlight.has(prompt) || (last?.role === "user" && last.id === prompt) ? prompt : undefined);
  };

  const shown: Message[] = [];
  const lines = new Map<string, Message[]>();
  const hosts = new Map<string, string>();
  // A page of history can start after the prompt: its first reply still names it.
  let prompt = replySourceId(rest, rest.findIndex((message) => message.role !== "system"));
  // The row that has the words for a prompt without a reply here.
  const own = new Map<string | undefined, string>();
  for (const message of all) {
    if (!isNarrators(message)) {
      shown.push(message);
      if (message.role === "user" && (!message.author || isMessageAuthorSelf(message.author, viewer))) {
        prompt = message.id;
        own.clear();
      }
      continue;
    }
    const id = message.id!;
    const about = message.tellsMessageId ?? prompt;
    const host = hostFor(about) ?? own.get(about);
    if (!host) {
      own.set(about, id);
      shown.push(message);
      lines.set(id, [message]);
      continue;
    }
    hosts.set(id, host);
    lines.set(host, [...(lines.get(host) ?? []), message]);
  }
  return { messages: shown, lines, hosts };
}

const NONE: ReadonlyMap<string, Message[]> = new Map();
const NO_HOSTS: ReadonlyMap<string, string> = new Map();

/** Whether two bubbles hold the same words. */
export function sameNarration(a: readonly Message[] | undefined, b: readonly Message[] | undefined): boolean {
  if (a === b) return true;
  return a?.length === b?.length && !!a?.every((line, i) => line.id === b![i]!.id && line.content === b![i]!.content);
}
