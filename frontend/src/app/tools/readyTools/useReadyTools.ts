"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { readyToolsApi, type BotChange, type BotReadyTools, type ListTarget, type SharedTarget, type ToolCatalog } from "./api";
import { applyChange, indexCatalog, readable } from "./model";

const KEY = ["ready-tools"] as const;
const LISTS_KEY = [...KEY, "lists"] as const;
const botKey = (slug: string) => [...KEY, "bot", slug] as const;
const catalogKey = (target: ListTarget) => [...KEY, "catalog", target.kind, target.slug] as const;
const writeKey = (slug: string) => [...KEY, "write", slug] as const;

/** One bot's combined list; it follows changes made elsewhere, by a bot or on a tag. */
export function useBotReadyTools(slug: string) {
  const client = useQueryClient();
  useLiveRefresh(() => {
    // Our own writes bring their answer with them.
    if (client.isMutating({ mutationKey: writeKey(slug) })) return;
    void client.invalidateQueries({ queryKey: botKey(slug) });
    // A setting such as its to-do list can switch some of the tools off.
    void client.invalidateQueries({ queryKey: catalogKey({ kind: "bot", slug }) });
  }, {
    windowEvents: ["app:bot-profile-changed"],
    accept: (detail) => (detail as { bot_id?: string } | null)?.bot_id === slug,
  });
  return useQuery({ queryKey: botKey(slug), queryFn: () => readyToolsApi.bot(slug) });
}

/** What a list can hold. Every server is asked, so it is kept for a minute. */
export function useToolCatalog(target: ListTarget | null) {
  return useQuery({
    queryKey: target ? catalogKey(target) : [...KEY, "catalog", "none"],
    queryFn: () => readyToolsApi.catalog(target as ListTarget),
    enabled: target !== null,
    staleTime: 60_000,
  });
}

export function useSharedLists(enabled = true) {
  return useQuery({ queryKey: LISTS_KEY, queryFn: readyToolsApi.lists, enabled });
}

/** One bot's writes. They run in order and show at once; a refused one is undone. */
export function useBotReadyToolWrites(slug: string) {
  const client = useQueryClient();
  const key = botKey(slug);
  const settled = (answer: BotReadyTools) => {
    // An earlier answer must not undo a later tick that is still on its way.
    if (client.isMutating({ mutationKey: writeKey(slug) }) <= 1) client.setQueryData(key, answer);
  };
  const shared = {
    mutationKey: writeKey(slug), scope: { id: writeKey(slug).join(":") },
    onSuccess: settled, onError: () => client.invalidateQueries({ queryKey: key }),
  };
  const change = useMutation({
    ...shared,
    mutationFn: (body: BotChange) => readyToolsApi.changeBot(slug, body),
    onMutate: async (body: BotChange) => {
      await client.cancelQueries({ queryKey: key });
      const index = indexCatalog(client.getQueryData<ToolCatalog>(catalogKey({ kind: "bot", slug })));
      client.setQueryData<BotReadyTools>(key, (bot) =>
        bot && applyChange(bot, body, (name) => index.get(name)?.tool.title ?? readable(name)));
    },
  });
  const reset = useMutation({ ...shared, mutationFn: () => readyToolsApi.resetBot(slug) });
  return { change, reset };
}

/** Saves a tag's list or a default, which reaches every bot that has it. */
export function useSaveList() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ target, ...change }: { target: SharedTarget; add: string[]; remove: string[] }) =>
      readyToolsApi.changeList(target, change),
    onSuccess: (lists) => {
      client.setQueryData(LISTS_KEY, lists);
      return client.invalidateQueries({ queryKey: [...KEY, "bot"] });
    },
  });
}

/** After a tag was made, renamed or removed: its list goes with it. */
export function useRefreshReadyTools() {
  const client = useQueryClient();
  return () => Promise.all([
    client.invalidateQueries({ queryKey: LISTS_KEY }), client.invalidateQueries({ queryKey: [...KEY, "bot"] }),
  ]);
}
