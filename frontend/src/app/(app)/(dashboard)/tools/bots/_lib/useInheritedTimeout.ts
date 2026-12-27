import { GLOBAL_SETTINGS, runtimeSetting, useConfigSchema, useRuntimeSettings } from "@/app/tools/runtimeSettings";
import { TIMEOUT_KEY } from "./botForm";

/** What an empty Timeout field means: the global row, else the setting's default. */
export function useInheritedTimeout(): string {
  const globals = useRuntimeSettings(GLOBAL_SETTINGS).data;
  const defaults = useConfigSchema().data?.settings;
  return String(runtimeSetting(globals, TIMEOUT_KEY) ?? defaults?.[TIMEOUT_KEY]?.default ?? "");
}
