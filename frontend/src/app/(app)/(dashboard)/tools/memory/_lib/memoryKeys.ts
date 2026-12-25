/** Every read on the Memory page is cached under its own bot. */
export const memoryKeys = {
  bot: (botId: string) => ["memory", botId] as const,
  stats: (botId: string) => ["memory", botId, "stats"] as const,
  preview: (botId: string) => ["memory", botId, "preview"] as const,
  summaries: (botId: string) => ["memory", botId, "summaries"] as const,
};
