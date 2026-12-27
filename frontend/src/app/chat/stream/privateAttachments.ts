/**
 * TASK-3360: attachments for a private bot go into that turn's context and are
 * never uploaded. Images ride as `image_url` data parts and the bubble shows a
 * "not stored" chip. Other files (text, PDF, anything) are refused before
 * anything is sent to a private chat bot; llm-bawt drops any that arrive anyway.
 * TASK-3368: a private agent bot takes them as `file` parts, which its bridge
 * saves on the agent's filesystem (never into context, never stored).
 */
import { isPrivateBot } from "@/lib/botTags";
import { useChatStore } from "../useChatStore";
import type { MessageAttachment } from "../messageTypes";
import type { ImageAttachment } from "../useImageAttachments";

export type InlinePart =
  | { type: "image_url"; image_url: { url: string }; filename?: string; no_store: true }
  | { type: "file"; file: { filename: string; mime_type: string; data: string }; no_store: true };

/** Private, or tags unknown: either way nothing may be uploaded (fails closed). */
export function sendsInlineAttachments(bot: Parameters<typeof isPrivateBot>[0]): boolean {
  return isPrivateBot(bot);
}

async function readDataUrl(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return `data:${file.type || "application/octet-stream"};base64,${btoa(binary)}`;
}

/** Names of attachments a private bot can't take: everything but images (an agent takes all). */
export function refusedInlineAttachments(images: readonly ImageAttachment[], agent = false): string[] {
  return agent ? [] : images.filter((img) => img.kind !== "image").map((img) => img.file.name);
}

/** The notice when a private bot can't take some attachments inline, else null. */
export function inlineRefusalNotice(images: readonly ImageAttachment[], agent = false): string | null {
  const refused = refusedInlineAttachments(images, agent);
  if (refused.length === 0) return null;
  return "⚠️ This bot is private, so it takes images only (sent with the message, never stored). "
    + `Remove ${refused.join(", ")} to send.`;
}

/** The "not stored" chips for the attachments that go inline, in send order. */
export function inlineChips(images: readonly ImageAttachment[], agent = false): MessageAttachment[] {
  return images.flatMap((img, index) => (img.kind !== "image" && !agent ? [] : [{
    assetId: `inline:${img.file.name}:${index}`, kind: "file" as const, mimeType: img.file.type || "application/octet-stream",
    filename: img.file.name, sizeBytes: img.file.size, urls: { original: "" }, inline: true,
  }]));
}

export async function buildInlineParts(images: readonly ImageAttachment[], agent = false): Promise<{
  parts: InlinePart[];
  attachments: MessageAttachment[];
}> {
  const parts: InlinePart[] = [];
  for (const img of images) {
    if (img.kind !== "image") {
      if (!agent) continue;
      const data = (await readDataUrl(img.file)).split(",", 2)[1] ?? "";
      parts.push({ type: "file", file: { filename: img.file.name, mime_type: img.file.type || "application/octet-stream", data }, no_store: true });
      continue;
    }
    const dataUrl = img.dataUrl && img.dataUrl.length > 0 ? img.dataUrl : await readDataUrl(img.file);
    parts.push({ type: "image_url", image_url: { url: dataUrl }, filename: img.file.name, no_store: true });
  }
  return { parts, attachments: inlineChips(images, agent) };
}

/** Images held from before this change: they go inline too, never uploaded. */
export function heldImagesInline(images: ReadonlyArray<{ dataUrl: string; filename?: string }>): {
  parts: InlinePart[];
  attachments: MessageAttachment[];
} {
  return {
    parts: images.map(({ dataUrl, filename }) => ({ type: "image_url", image_url: { url: dataUrl }, filename, no_store: true })),
    attachments: images.map(({ filename }, index) => ({
      assetId: `inline:${filename ?? "image"}:${index}`, kind: "file", mimeType: "image/*",
      ...(filename ? { filename } : {}), urls: { original: "" }, inline: true,
    })),
  };
}

export const PRIVATE_UNSENT_NOTICE =
  "⚠️ The app couldn't be reached. This bot is private, so its attachments aren't kept for a retry; your message is back in the message box.";

/** A send that never went out: withdraw its bubble (and, for a non-agent
 *  send, its stream pointer) so the caller can give the text back. */
export function withdrawUnsentSend(botId: string, messageId: string, clearPointer: boolean): void {
  const store = useChatStore.getState();
  store.removeMessage(botId, messageId);
  if (clearPointer) store.setLastStreamUserMsgId(botId, null);
}

/** A send that ended without a reply here: later events aren't its own. */
export function clearStreamPointers(botId: string, messageId: string): void {
  const store = useChatStore.getState();
  const { lastStreamUserMsgId, activeStreamMessageId } = store.getBotState(botId);
  if (lastStreamUserMsgId === messageId) store.setLastStreamUserMsgId(botId, null);
  if (activeStreamMessageId === messageId) store.setActiveStreamMessageId(botId, null);
}
