import { ApiError } from "@/lib/apiClient";
import { toolsApi, type BotCreateRequest, type BotProfileDetail } from "@/app/tools/api";
import type { BotRecord } from "@/lib/useBots";
import { asSentence } from "@/lib/asSentence";

/** No secondary writes, compensation deletes or automatic retries. */
export async function submitBotDraft(
  payload: BotCreateRequest,
  create: (payload: BotCreateRequest) => Promise<BotProfileDetail> = toolsApi.createBot,
): Promise<BotProfileDetail> {
  const created = await create(payload);
  if (created?.slug !== payload.slug || !created.name || !created.system_prompt || !Array.isArray(created.tags)) {
    throw new Error("The server did not return a complete created profile.");
  }
  return created;
}

export function createFailureMessage(error: unknown): string {
  const message = (error instanceof Error && error.message.trim()) || "Request failed.";
  const detail = asSentence(message);
  // A 4xx is a definite refusal; only a timeout leaves the outcome open.
  if (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408) {
    return `${detail} Your draft is kept; no changes from this request were saved.`;
  }
  return `${detail} Creation could not be confirmed. Your draft is kept. Check the bot roster before retrying; the server may have saved it.`;
}

/** The shared bot list with the new bot in it, so it can be selected before the list is read again.
 *  A list that never loaded stays unloaded, so one bot is never taken for all of them. */
export function withCreatedBot(bots: BotRecord[] | undefined, created: BotProfileDetail): BotRecord[] | undefined {
  if (!bots || bots.some((bot) => bot.slug === created.slug)) return bots;
  return [...bots, { slug: created.slug, name: created.name, tags: created.tags ?? null }];
}
