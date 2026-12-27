/** Every read on the Memory page is cached under its own bot. */
export const memoryKeys = {
  bot: (botId: string) => ["memory", botId] as const,
  preview: (botId: string) => ["memory", botId, "preview"] as const,
  summaries: (botId: string) => ["memory", botId, "summaries"] as const,
};

/** What a chat bot remembers about one person. Not under `memoryKeys.bot`: summary tools refresh that, and never change these. */
export const companionKeys = {
  page: (botId: string, userId: string) => ["companion-memory", botId, userId.toLowerCase()] as const,
  sources: (botId: string, memoryId: string, count: number) => ["companion-memory-sources", botId, memoryId, count] as const,
};
