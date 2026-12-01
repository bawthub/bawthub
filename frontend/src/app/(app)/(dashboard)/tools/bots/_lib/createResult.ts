import { ApiError, toolsApi, type BotCreateRequest, type BotProfileDetail, type BotProfileResponse } from "@/app/tools/api";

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
  const detail = error instanceof Error ? error.message : "Request failed.";
  if (error instanceof ApiError && [400, 409, 422].includes(error.status)) {
    return `${detail} Your draft is kept; no changes from this request were saved.`;
  }
  return `${detail} Creation could not be confirmed. Your draft is kept. Check the bot roster before retrying; the server may have saved it.`;
}

/** A committed create remains visible even if the initial roster fetch failed. */
export function mergeCreatedBot(roster: BotProfileResponse | null, created: BotProfileDetail): BotProfileResponse {
  const exists = roster?.profiles.some((profile) => profile.slug === created.slug);
  return {
    ...roster,
    profiles: exists
      ? roster!.profiles.map((profile) => profile.slug === created.slug ? created : profile)
      : [...(roster?.profiles ?? []), created],
    total_count: (roster?.total_count ?? 0) + (exists ? 0 : 1),
  };
}
