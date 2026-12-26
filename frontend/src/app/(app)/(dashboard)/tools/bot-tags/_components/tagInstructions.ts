import { useQuery } from "@tanstack/react-query";
import { ApiError } from "@/lib/apiClient";
import { toolsApi } from "@/app/tools/api";

/** Server limit for a tag's instructions (llm-bawt bot_tags.store.MAX_INSTRUCTIONS). */
export const MAX_TAG_INSTRUCTIONS = 20_000;
export const TAG_INSTRUCTIONS_QUERY_KEY = ["bot-tag-instructions"] as const;

export type LoadedInstructions = { body: string; missing: boolean };

/** Length as the server counts it (Python code points), not UTF-16 units. */
export const instructionLength = (body: string) => [...body].length;

/** The tag's saved instructions; a key whose prompt row is gone loads as missing, not as an error. */
export async function loadInstructions(promptKey: string): Promise<LoadedInstructions> {
  try {
    return { body: (await toolsApi.getPrompt(promptKey, { exact: true })).body, missing: false };
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return { body: "", missing: true };
    throw err;
  }
}

/**
 * A tag's instructions (TASK-1249): a versioned global prompt that bots carrying
 * the tag pick up at their next session boundary. No key = no instructions.
 */
export function useTagInstructions(promptKey: string | null | undefined) {
  return useQuery({
    queryKey: [...TAG_INSTRUCTIONS_QUERY_KEY, promptKey ?? null],
    queryFn: () => loadInstructions(promptKey as string),
    enabled: !!promptKey,
    staleTime: 30_000,
  });
}

/** Version history for a tag's prompt in the Prompts catalog. */
export function promptHistoryHref(promptKey: string): string {
  return `/bots/prompts?key=${encodeURIComponent(promptKey)}`;
}
