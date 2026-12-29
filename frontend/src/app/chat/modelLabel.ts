import { accountPreferenceDefault } from "@/lib/productDefaults";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

// Keep the persisted preference key stable when moving the label from the
// author badge to the turn footer.
export const SHOW_CHAT_MODEL_KEY = ACCOUNT_PREF_KEYS.chatShowModel;
/** TASK-2896: turn footers name the model unless the user turns it off. */
export const DEFAULT_SHOW_CHAT_MODEL = accountPreferenceDefault(SHOW_CHAT_MODEL_KEY, true);

/**
 * Single source of truth for compact model labels: the bare model slug.
 * Drops the runtime access suffix ("@openai-oauth"), any leading vendor or
 * provider path ("openai_chatgpt/…", "anthropic/…"), and Bedrock-style
 * vendor prefixes ("us.anthropic.…").
 */
export function modelSlug(model: string | null | undefined): string {
  const withoutAccess = model?.split("@", 1)[0]?.trim() ?? "";
  const tail = withoutAccess.split("/").pop()?.trim() ?? "";
  return tail.replace(/^(?:(?:us|eu|apac)\.)?anthropic\./, "");
}

export function visibleModelSlug(model: string | null | undefined, enabled: boolean): string | null {
  const slug = modelSlug(model);
  return enabled && slug ? slug : null;
}

/** The short name people read: no provider, no "claude-". */
export function formatModelName(model: string | null): string | null {
  if (!model) return null;
  return modelSlug(model).replace(/^claude-/, "") || model;
}
