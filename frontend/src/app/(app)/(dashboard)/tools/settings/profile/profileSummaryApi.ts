import { failureInWords } from "@/lib/requestError";

export interface SavedProfileSummary {
  entity_id: string;
  summary: string;
  summary_updated_at: string;
}

export async function regenerateProfileSummary(
  entityType: "user" | "bot",
  entityId: string,
  fetcher: typeof fetch = fetch,
): Promise<SavedProfileSummary> {
  const response = await fetcher("/api/chat/profile-summary/regenerate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ entity_type: entityType, entity_id: entityId }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.entity_id !== entityId || typeof result.summary !== "string"
    || !result.summary.trim() || typeof result.summary_updated_at !== "string"
    || !Number.isFinite(Date.parse(result.summary_updated_at))) {
    throw failureInWords(response, new Error(typeof result?.error === "string"
      ? result.error : "Could not confirm the summary save. Refresh the profile before retrying."));
  }
  return result;
}
