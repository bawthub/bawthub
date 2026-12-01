import { blankBotDraft } from "./createDraft";
import type { BotEditorForm } from "./types";

const KEY_PREFIX = "bawthub:bot-draft:v1:";

export interface SavedBotDraft { slug: string; form: BotEditorForm }

/** Drafts are browser-session-local; never inherit another user's selected bot. */
export function loadBotDraft(storage: Pick<Storage, "getItem">, user: string): SavedBotDraft {
  try {
    const raw = storage.getItem(KEY_PREFIX + user);
    if (!raw) return { slug: "", form: blankBotDraft() };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") throw new Error("Invalid draft");
    const row = parsed as Record<string, unknown>;
    const form = row.form;
    if (typeof row.slug !== "string" || row.slug.length > 128 || !form || typeof form !== "object") throw new Error("Invalid draft");
    const fields = form as Record<string, unknown>;
    const defaults = blankBotDraft();
    const safe: Record<string, unknown> = { ...defaults };
    for (const [key, defaultValue] of Object.entries(defaults)) {
      const value = fields[key];
      if (value === undefined) continue;
      if (key === "tags") {
        if (!Array.isArray(value) || !value.every((tag) => typeof tag === "string")) throw new Error("Invalid tags");
      } else if (key === "endpoint_id") {
        if (value !== null && (!Number.isSafeInteger(value) || Number(value) <= 0)) throw new Error("Invalid endpoint");
      } else if (key === "agent_global_prompt_enabled") {
        if (value !== null && typeof value !== "boolean") throw new Error("Invalid override");
      } else if (key === "agent_prompt_cache_ttl") {
        if (value !== null && (typeof value !== "object" || !value || !Object.hasOwn(value, "value")
          || (typeof (value as { value: unknown }).value !== "string" && (value as { value: unknown }).value !== null))) {
          throw new Error("Invalid cache TTL");
        }
      } else if (typeof value !== typeof defaultValue) throw new Error("Invalid field");
      safe[key] = value;
    }
    // Only whitelisted editor fields are restored; never copy a selected profile.
    return { slug: row.slug, form: safe as unknown as BotEditorForm };
  } catch {
    return { slug: "", form: blankBotDraft() };
  }
}

export function saveBotDraft(storage: Pick<Storage, "setItem">, user: string, draft: SavedBotDraft): void {
  try { storage.setItem(KEY_PREFIX + user, JSON.stringify(draft)); } catch { /* storage may be unavailable or full */ }
}

export function clearBotDraft(storage: Pick<Storage, "removeItem">, user: string): void {
  try { storage.removeItem(KEY_PREFIX + user); } catch { /* storage may be unavailable */ }
}

export function sameBotDraft(a: SavedBotDraft, b: SavedBotDraft): boolean {
  const fields = Object.keys({ ...a.form, ...b.form }) as Array<keyof BotEditorForm>;
  return a.slug === b.slug && fields.every((key) => JSON.stringify(a.form[key]) === JSON.stringify(b.form[key]));
}

/** A committed POST may settle after navigation or a user switch. Clear only
 * its owner's identical stored snapshot, never another user's or newer draft. */
export function clearSubmittedBotDraft(
  storage: Pick<Storage, "getItem" | "removeItem">,
  user: string,
  submitted: SavedBotDraft,
): boolean {
  const saved = loadBotDraft(storage, user);
  if (!sameBotDraft(saved, submitted)) return false;
  try {
    storage.removeItem(KEY_PREFIX + user);
    return true;
  } catch { return false; }
}
