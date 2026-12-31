/**
 * TASK-3867: what is in the call bot's message box goes with the caller's next
 * words, as if they had typed the message and sent it.
 *
 * While a call runs, each attachment is uploaded as soon as it is in the box
 * (the typed send's own upload) and reported to the voice server. The server
 * owns the hand-over: it puts every ready one on the next message, once, and
 * once llm-bawt has it, says which went. Only then do they leave the box, so a
 * message that never got in (refused, or hung up on) leaves them there. One that isn't ready stays,
 * with a notice, and goes with a later message.
 *
 * The box and the call can be in different windows (TASK-3794), so reports go
 * through `controls` and the server's answers arrive in every window; each
 * window answers only for its own attachments (the page id in the key).
 */
import { emojiizeText } from "@/lib/chatUtils";
import { PRIVATE_TARGET } from "@/lib/uploads";
import { callBox } from "./callBox";
import { PAGE_ID } from "./callWindows/pageId";
import type { MessageAttachment } from "./chat/messageTypes";
import { resolvedAuthorOr } from "./chat/messageAuthor";
import { buildInlineParts, refusedInlineAttachments, type InlinePart } from "./chat/stream/privateAttachments";
import { eventTargetsDisplayedThread } from "./chat/threads/currentDisplayedThread";
import { useChatStore } from "./chat/useChatStore";
import { useChatUiStore } from "./chat/useChatUiStore";
import {
  claimForCall, releaseAttachments, uploadAttachmentsForSend, uploadResultToAttachment, type ImageAttachment,
} from "./chat/useImageAttachments";
import { notify } from "@/lib/notifications/notify";
import { useVoiceCallControls } from "./voiceCallControls";
import type { ServerVoiceEvent } from "@/lib/wire/voice";

/** One attachment as the voice server hears of it. */
export interface CallAttachmentReport {
  key: string;
  status: "uploading" | "ready" | "failed" | "removed";
  attachment_id?: string;
  /** A private bot's attachment, inline and never stored. */
  part?: InlinePart;
}

type SentEvent = Extract<ServerVoiceEvent, { type: "bawthub.attachments_sent" }>;
export type CallAttachmentEvent = SentEvent | Extract<ServerVoiceEvent, { type: "bawthub.attachments_claimed" }>;

const listeners = new Set<(event: CallAttachmentEvent) => void>();

/** The voice server said which attachments are going, or went. */
export function emitCallAttachmentEvent(event: CallAttachmentEvent): void {
  for (const listener of [...listeners]) listener(event);
}

export function onCallAttachmentEvent(listener: (event: CallAttachmentEvent) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The call socket takes frames up to 16 MB; an inline part must fit in one. */
export const MAX_INLINE_CHARS = 12 * 1024 * 1024;
/** No thread has this id, so only a pane showing the live chat matches it. */
const LIVE_CHAT_ONLY = "live-call";

type Reason = "uploading" | "failed" | "refused" | "too_big" | "rejected";
interface Entry { image: ImageAttachment; chip?: MessageAttachment; reason: Reason | null }

const NOTICES: Record<Reason, (names: string) => string> = {
  uploading: (n) => `${n} was still uploading, so it wasn't sent with that message. It will go with your next one.`,
  failed: (n) => `${n} couldn't be uploaded, so it wasn't sent with that message. It's still in the message box.`,
  refused: (n) => `This bot is private and takes images only, so ${n} wasn't sent. It's still in the message box.`,
  too_big: (n) => `${n} is too big to send while talking to a private bot. It's still in the message box; type a message to send it.`,
  rejected: (n) => `That message wasn't accepted, so ${n} is still in the message box. To try again, attach it again or type a message.`,
};

export interface CallAttachmentOptions {
  bot: string;
  userId: string | null;
  /** A private bot's attachments go inline and are never uploaded. */
  inline: boolean;
  isAgent: boolean;
  send: (report: CallAttachmentReport) => void;
}

const NONE: ImageAttachment[] = [];

/** Report this window's box for one call until the returned stop is called. */
export function startCallAttachments({ bot, userId, inline, isAgent, send }: CallAttachmentOptions): () => void {
  const entries = new Map<string, Entry>();
  let stopped = false;
  const keyOf = (id: string) => `${PAGE_ID}:${id}`;
  const box = () => useChatUiStore.getState().byBot[callBox(bot)]?.images ?? NONE;
  const setBox = (update: (images: ImageAttachment[]) => ImageAttachment[]) =>
    useChatUiStore.getState().setImages(callBox(bot), update);

  const setError = (id: string, uploadError: string | undefined) => {
    if (box().some((img) => img.id === id && img.uploadError !== uploadError)) {
      setBox((images) => images.map((img) => (img.id === id ? { ...img, uploadError } : img)));
    }
  };

  const prepare = async (image: ImageAttachment): Promise<Pick<Entry, "chip" | "reason"> & Partial<CallAttachmentReport>> => {
    if (!inline) {
      const { results, failed } = await uploadAttachmentsForSend([image], {
        source: "chat_upload", targetBot: bot, entityId: userId ?? undefined,
        sessionId: useVoiceCallControls.getState().callThread,
      });
      if (results[0]) return { reason: null, chip: uploadResultToAttachment(results[0]), attachment_id: results[0].assetId };
      // TASK-3360: the bot turned private since this page loaded; go inline.
      if (failed[0]?.uploadError !== PRIVATE_TARGET) {
        setError(image.id, failed[0]?.uploadError ?? "Upload failed");
        return { reason: "failed" };
      }
    }
    if (refusedInlineAttachments([image], isAgent).length) return { reason: "refused" };
    if (image.file.size * 1.4 > MAX_INLINE_CHARS) return { reason: "too_big" };
    const { parts, attachments } = await buildInlineParts([image], isAgent);
    return { reason: null, chip: attachments[0], part: parts[0] };
  };

  const add = async (image: ImageAttachment) => {
    const entry: Entry = { image, reason: "uploading" };
    entries.set(image.id, entry);
    const key = keyOf(image.id);
    send({ key, status: "uploading" });
    const { chip, reason, attachment_id, part } = await prepare(image).catch((error: unknown) => {
      console.warn(`[voice] preparing ${image.file.name} failed:`, error);
      return { reason: "failed" as const, chip: undefined, attachment_id: undefined, part: undefined };
    });
    if (stopped || entries.get(image.id) !== entry) return;
    entry.chip = chip;
    entry.reason = reason;
    if (reason) return send({ key, status: "failed" });
    setError(image.id, undefined);
    send({ key, status: "ready", ...(attachment_id ? { attachment_id } : {}), ...(part ? { part } : {}) });
  };

  const scan = () => {
    const images = box();
    for (const id of [...entries.keys()]) {
      if (images.some((img) => img.id === id)) continue;
      entries.delete(id);
      send({ key: keyOf(id), status: "removed" });
    }
    for (const image of images) if (!entries.has(image.id)) void add(image);
  };

  const mine = (keys: string[]) => keys.flatMap((key) => {
    const id = key.startsWith(`${PAGE_ID}:`) ? key.slice(PAGE_ID.length + 1) : "";
    const entry = entries.get(id);
    return entry ? [{ id, entry }] : [];
  });

  /** The message with its attachments, before the chat's own stream has it. */
  const paint = (messageId: string, text: string, attachments: MessageAttachment[]): void => {
    if (!eventTargetsDisplayedThread(bot, LIVE_CHAT_ONLY)) return;
    const store = useChatStore.getState();
    const known = store.getBotState(bot).messages.some((m) => m.id === messageId);
    if (known) return; // turn_start already brought them
    store.upsertMessage(bot, {
      id: messageId, role: "user", content: emojiizeText(text.trim()),
      author: resolvedAuthorOr("user", userId ?? "", null), timestamp: new Date().toISOString(), attachments,
    });
  };

  const sent = (event: SentEvent) => {
    claimForCall(bot, []);
    const went = mine(event.keys);
    if (went.length) {
      for (const { id } of went) entries.delete(id);
      const ids = new Set(went.map(({ id }) => id));
      paint(event.user_message_id, event.text, went.flatMap(({ entry }) => entry.chip ?? []));
      setBox((images) => images.filter((img) => !ids.has(img.id)));
      releaseAttachments(went.map(({ entry }) => entry.image));
    }
    const left = new Map<Reason, Entry[]>();
    for (const { entry } of mine(event.unsent)) {
      // It may have finished just now; the words had already gone.
      const reason = entry.reason ?? "uploading";
      left.set(reason, [...(left.get(reason) ?? []), entry]);
    }
    const rejected = mine(event.rejected).map(({ entry }) => entry);
    if (rejected.length) left.set("rejected", rejected);
    for (const [reason, group] of left) {
      notify.warning(NOTICES[reason](group.map((e) => e.image.file.name).join(", ")), {
        source: "voice", dedupeKey: `call-attachment-${reason}`,
      });
      if (reason === "failed") for (const { image } of group) void add(image); // try again for the next message
    }
  };

  let seen = box();
  const look = () => {
    const now = box();
    if (now === seen) return;
    seen = now;
    scan();
  };
  const offBox = useChatUiStore.subscribe(look);
  const offThread = useVoiceCallControls.subscribe(look); // the call went private: another box

  const offEvents = onCallAttachmentEvent((event) => {
    if (event.type === "bawthub.attachments_sent") sent(event);
    else claimForCall(bot, mine(event.keys).map(({ id }) => id));
  });
  scan();
  return () => {
    offBox();
    offThread();
    offEvents();
    stopped = true;
    claimForCall(bot, []);
  };
}
