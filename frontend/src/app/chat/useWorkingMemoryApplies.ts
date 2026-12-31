import { useConfigSchema } from "@/app/tools/runtimeSettings";
import { settingAppliesTo } from "@/app/tools/configSchema";
import { WORKING_MEMORY_SETTING } from "@/app/(app)/(dashboard)/tools/bots/_lib/workingMemoryApi";

/**
 * Whether chat offers Working memory for this bot: the same registry
 * applies_to gate the bot editor uses. False while the schema loads so the
 * menu doesn't flash a tile it then drops; true if the schema can't load
 * (the editor's fallback too).
 */
export function useWorkingMemoryApplies(isAgentBot: boolean): boolean {
  const schema = useConfigSchema();
  if (schema.isError) return true;
  if (!schema.data) return false;
  return settingAppliesTo(schema.data.settings, WORKING_MEMORY_SETTING, isAgentBot ? "agent" : "chat");
}
