import { toolsApi } from "@/app/tools/api";

export const saveBaseSystemPrompt = (slug: string, systemPrompt: string) =>
  toolsApi.patchBotProfile(slug, { system_prompt: systemPrompt });
