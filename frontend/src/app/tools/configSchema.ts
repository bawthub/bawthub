import type { ConfigSchemaResponse } from "@/lib/api-types";

export type BotType = "chat" | "agent";

/**
 * Whether a registry-declared setting applies to a bot type (TASK-491/507).
 * Unknown keys, or no schema yet, count as applying: a control is hidden only
 * when the registry explicitly says it doesn't apply.
 */
export function settingAppliesTo(
  schema: ConfigSchemaResponse["settings"] | null | undefined,
  key: string,
  botType: BotType,
): boolean {
  const entry = schema?.[key];
  return entry ? entry.applies_to.includes(botType) : true;
}
