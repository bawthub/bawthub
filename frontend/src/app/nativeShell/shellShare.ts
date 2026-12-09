import { SHARE_CACHE, SHARED_PARAM } from "@/app/chat/sharedImages";
import { getChatDraft, useChatUiStore } from "@/app/chat/useChatUiStore";

/**
 * TASK-2951: something shared into the phone app from another app (or a
 * bot's launcher shortcut tapped). The shell hands it over with
 * `takePendingShare`; this opens the bot's chat with the text in the composer
 * and the files attached, through the same Cache Storage intake the web share
 * target uses (public/share-target-sw.js, app/chat/sharedImages.ts).
 */

export interface ShellShare {
  bot?: string | null;
  text?: string | null;
  files?: { name: string; type: string; data: string }[] | null;
}

/** Same id shape as the share-target worker, so pending shares sort together. */
function shareId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

async function stash(files: NonNullable<ShellShare["files"]>): Promise<string | null> {
  if (files.length === 0 || typeof caches === "undefined") return null;
  const id = shareId();
  const cache = await caches.open(SHARE_CACHE);
  await Promise.all(
    files.map(async (f, index) => {
      const type = f.type || "application/octet-stream";
      const blob = await (await fetch(`data:${type};base64,${f.data}`)).blob();
      await cache.put(
        `/__share/${id}/${index}`,
        new Response(blob, {
          headers: { "Content-Type": type, "X-Share-Name": encodeURIComponent(f.name || `shared-${index + 1}`) },
        }),
      );
    }),
  );
  return id;
}

/** Where a share lands: the chosen bot's chat, else the last bot's, else the chat picker. */
export function sharePath(bot: string | null, sharedId: string | null): string {
  const base = bot ? `/chat/${encodeURIComponent(bot)}` : "/chat";
  return sharedId ? `${base}?${SHARED_PARAM}=${encodeURIComponent(sharedId)}` : base;
}

/** Appends shared text to the bot's draft, on its own line. */
export function withSharedText(draft: string, text: string): string {
  const trimmed = draft.trimEnd();
  return trimmed ? `${trimmed}\n${text}` : text;
}

export async function applyShellShare(
  share: ShellShare,
  fallbackBot: string | null,
  navigate: (path: string) => void,
): Promise<void> {
  const files = share.files ?? [];
  const text = share.text?.trim() || "";
  if (!share.bot && !text && files.length === 0) return;
  const bot = share.bot || fallbackBot;
  let id: string | null = null;
  try {
    id = await stash(files);
  } catch (error) {
    console.warn("[shell-share] could not keep shared files", error);
  }
  if (bot && text) useChatUiStore.getState().setDraft(bot, withSharedText(getChatDraft(bot), text));
  navigate(sharePath(bot, id));
}
