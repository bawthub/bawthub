/**
 * Deliver one `/msg` to another bot as the current user.
 *
 * Uses the same supported route as that bot's own composer (`startStream` →
 * POST /api/chat → llm-bawt /v1/chat/completions, user identity, the bot's
 * active conversation). A busy agent bot gets a durable queued ACK from the
 * backend; nothing is ever sent with an inter-bot sender identity.
 *
 * Never touches the current pane: no draft write, no transcript upsert, no
 * navigation, no session rotation. The caller clears the draft only after
 * this resolves `{ ok: true }`, which waits for the authoritative delivery
 * outcome (not just HTTP headers), so every failure leaves the draft intact.
 */
import { emojiizeText } from "@/lib/chatUtils";
import { makeMessageId } from "../makeMessageId";
import { acquireComposerSubmit } from "../stream/composerSubmitGate";
import { messageAuthorFromBotProfile, resolvedAuthorOr, type MessageAuthor } from "../messageAuthor";
import type { ChatStreamContextValue } from "../stream/streamTypes";
import type { DeliveryOutcome, DeliverySettler } from "../stream/deliveryOutcome";

export interface DirectMessageRecipient {
  slug: string;
  name: string;
  isAgent: boolean;
  color?: string | null;
  avatar?: string | null;
  avatar_render?: string | null;
}

export interface SendDirectMessageArgs {
  recipient: DirectMessageRecipient | null;
  body: string;
  userId: string | null;
  /** Images staged in this composer; `/msg` refuses rather than drop them. */
  hasAttachments: boolean;
  viewerAuthor?: MessageAuthor | null;
  injectUserPrefix: boolean;
  ttsMode: boolean;
  chatStream: Pick<ChatStreamContextValue, "startStream" | "getStreamsForBot">;
  /** Test seam; defaults to the shared per-bot composer submit gate. */
  acquire?: (botId: string) => (() => void) | null;
}

export type SendDirectMessageResult =
  /** `queued`: the bot was busy, so the backend holds it for its next turn. */
  | { ok: true; recipient: DirectMessageRecipient; queued: boolean; messageId: string }
  | { ok: false; reason: "empty" | "unknown-recipient" | "no-user" | "attachments" | "busy" | "in-flight" | "failed"; message: string };

type SendFailure = Extract<SendDirectMessageResult, { ok: false }>;
type SendSuccess = Extract<SendDirectMessageResult, { ok: true }>;

export interface SendToAllResult {
  /** Bots that accepted it, in roster order. */
  sent: SendSuccess[];
  /** Why some or all bots didn't get it; null when every bot did. */
  error: SendFailure | null;
}

/**
 * `/msg all` or `/msg snark,rook`: one send per bot through the same single-recipient path, all at
 * once. Checks that would fail for every bot run first, so an empty body or
 * staged images refuse the whole send instead of reporting N identical errors.
 */
export async function sendToAll<B extends { name: string }>(
  bots: readonly B[],
  sendOne: (bot: B) => Promise<SendDirectMessageResult>,
  draft: { body: string; userId: string | null; hasAttachments: boolean },
): Promise<SendToAllResult> {
  const refuse = (reason: SendFailure["reason"], message: string): SendToAllResult =>
    ({ sent: [], error: { ok: false, reason, message } });
  if (!bots.length) return refuse("unknown-recipient", "No other bots available.");
  if (!draft.body.trim()) return refuse("empty", "Type a message for every bot.");
  if (!draft.userId) return refuse("no-user", "No signed-in user yet; try again in a moment.");
  if (draft.hasAttachments) {
    return refuse("attachments", "A message to several bots is text only. Remove the images first.");
  }
  const results = await Promise.all(bots.map((bot) => sendOne(bot)));
  const sent = results.filter((r): r is SendSuccess => r.ok);
  const failed = bots.filter((_, i) => !results[i].ok);
  if (!failed.length) return { sent, error: null };
  const first = results.find((r): r is SendFailure => !r.ok)!;
  const message = failed.length === 1
    ? first.message
    : `Couldn't send to ${failed.map((b) => b.name).join(", ")}.`;
  return { sent, error: { ok: false, reason: "failed", message } };
}

export async function sendDirectMessage(args: SendDirectMessageArgs): Promise<SendDirectMessageResult> {
  const { recipient, userId, chatStream } = args;
  if (!recipient) {
    return { ok: false, reason: "unknown-recipient", message: "Pick a bot from the list first." };
  }
  const text = args.body.trim();
  if (!text) return { ok: false, reason: "empty", message: `Type a message for ${recipient.name}.` };
  if (!userId) return { ok: false, reason: "no-user", message: "No signed-in user yet; try again in a moment." };
  if (args.hasAttachments) {
    return {
      ok: false,
      reason: "attachments",
      message: `/msg sends text only. Remove the images or send them from ${recipient.name}'s chat.`,
    };
  }
  // A plain chat bot runs one stream at a time and a new request would abort
  // the reply already streaming to it. Agent bots queue durably instead.
  if (!recipient.isAgent && chatStream.getStreamsForBot(recipient.slug)
    .some((s) => s.status === "streaming" || s.status === "admitting")) {
    return {
      ok: false,
      reason: "busy",
      message: `${recipient.name} is still replying. Try again when it finishes.`,
    };
  }
  const release = (args.acquire ?? acquireComposerSubmit)(recipient.slug);
  if (!release) {
    return { ok: false, reason: "in-flight", message: `A message to ${recipient.name} is already sending.` };
  }
  try {
    // `startStream` resolves on HTTP headers and reads the body detached, so
    // its promise isn't proof of delivery. Wait for the one authoritative
    // outcome: queued ACK, admission, completion, or failure.
    const messageId = makeMessageId();
    let onDelivery!: DeliverySettler;
    const delivered = new Promise<DeliveryOutcome>((resolve) => { onDelivery = resolve; });
    await chatStream.startStream({
      botId: recipient.slug,
      userId,
      userMessage: {
        id: messageId,
        role: "user",
        content: emojiizeText(text),
        author: resolvedAuthorOr("user", userId, args.viewerAuthor ?? null),
        timestamp: new Date().toISOString(),
      },
      assistantAuthor: messageAuthorFromBotProfile(recipient.slug, recipient),
      injectUserPrefix: args.injectUserPrefix,
      ttsMode: args.ttsMode,
      isAgentBot: recipient.isAgent,
      // The recipient's active conversation, exactly as its composer sends.
      sessionId: null,
      onDelivery,
    });
    const outcome = await delivered;
    if (!outcome.ok) {
      return { ok: false, reason: "failed", message: `Couldn't send to ${recipient.name}: ${outcome.error}` };
    }
    return { ok: true, recipient, queued: outcome.kind === "queued", messageId };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: "failed", message: `Couldn't send to ${recipient.name}: ${detail}` };
  } finally {
    release();
  }
}
