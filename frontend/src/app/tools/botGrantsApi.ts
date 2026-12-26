/**
 * The grant tags in the SPA (TASK-1609): who holds which grant, who granted it
 * and when, and the grant/revoke call. Routes: server/routes/bot-grants.ts.
 * A grant also shows up in the bot's `tags` and in the tag catalog's `used_by`
 * (Bot Tags holders and candidates), so a write refreshes all three.
 */

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { BOT_TAGS_QUERY_KEY } from "@/app/tools/useBotTagCatalog";
import { backgroundRequest } from "@/lib/backgroundRequest";
import { requestJson } from "@/lib/apiClient";
import { BOTS_QUERY_KEY } from "@/lib/useBots";
import type { BotGrant, BotGrantList, GrantWriteInput } from "@/lib/botGrants";

export const BOT_GRANTS_QUERY_KEY = ["bot-grants"] as const;

const isTimeOrNull = (v: unknown) => v === null || typeof v === "string";

function isBotGrant(v: unknown): v is BotGrant {
  if (!v || typeof v !== "object") return false;
  const g = v as Record<string, unknown>;
  return typeof g.tag === "string" && typeof g.bot === "string"
    && (g.grantedBy === null || typeof g.grantedBy === "string") && isTimeOrNull(g.grantedAt);
}

export function parseBotGrantList(body: unknown): BotGrantList {
  const b = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  if (!b || !Array.isArray(b.grants) || !b.grants.every(isBotGrant)
    || typeof b.supported !== "boolean" || typeof b.canManage !== "boolean") {
    throw new Error("Invalid grants response");
  }
  return { grants: b.grants, supported: b.supported, canManage: b.canManage };
}

/** A background request: the list is display data, so a failure never toasts. */
export const fetchBotGrants = async () =>
  parseBotGrantList(await requestJson<unknown>("/api/system/bot-grants", backgroundRequest()));

export const setBotGrant = async (tag: string, bot: string, input: GrantWriteInput) =>
  requestJson<unknown>(`/api/system/bot-grants/${encodeURIComponent(tag)}/bots/${encodeURIComponent(bot)}`, {
    method: "PUT", body: JSON.stringify(input),
  });

export function useBotGrants() {
  return useQuery({ queryKey: BOT_GRANTS_QUERY_KEY, queryFn: fetchBotGrants, staleTime: 60_000, retry: false });
}

/** The current grant of `tag` on `bot`, if the list has loaded and it is held. */
export function findGrant(list: BotGrantList | undefined, tag: string, bot: string): BotGrant | null {
  return list?.grants.find((g) => g.tag === tag && g.bot === bot) ?? null;
}

/** Every query a grant write changes: the grant list, the bots' tags, the tag catalog. */
export const GRANT_WRITE_QUERY_KEYS = [BOT_GRANTS_QUERY_KEY, BOTS_QUERY_KEY, BOT_TAGS_QUERY_KEY] as const;

export const invalidateAfterGrantWrite = (queryClient: QueryClient) =>
  Promise.all(GRANT_WRITE_QUERY_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));

export function useSetBotGrant() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ tag, bot, input }: { tag: string; bot: string; input: GrantWriteInput }) => setBotGrant(tag, bot, input),
    onSettled: () => invalidateAfterGrantWrite(queryClient),
  });
}
