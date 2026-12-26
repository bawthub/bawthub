import { promptChanged, type BotTag } from "@/app/tools/api";
import { formatCapabilities, parseCapabilities, tagPatch } from "./capabilities";
import { listDiff } from "@/app/tools/readyTools/model";
import { instructionLength, MAX_TAG_INSTRUCTIONS } from "./tagInstructions";

/** Server rules (llm-bawt bot_tags: vocabulary.TAG_SLUG, store.MAX_*), checked here so Save is off until they hold. */
export const TAG_SLUG_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
export const MAX_TAG_NAME = 128;
export const MAX_TAG_DESCRIPTION = 2000;
export const MAX_CAPABILITY = 64;

/** A slug suggested from a new tag's name, until the slug is typed by hand. */
export function slugFromName(name: string): string {
  const s = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^[^a-z]+/, "").replace(/_+$/, "");
  return s.slice(0, 64).replace(/_+$/, "");
}

/** Why a capability token can't be added, or null when it can. */
export function capabilityError(token: string): string | null {
  if (token.length > MAX_CAPABILITY) return `A capability is at most ${MAX_CAPABILITY} characters.`;
  return null;
}

/** Everything the tag panel edits, as typed (capabilities are the raw text field). */
export interface TagPanelDraft {
  slug: string;
  name: string;
  description: string;
  capabilities: string;
  instructions: string;
  /** Palette key (TASK-1971), or "" for the automatic color. */
  color: string;
  /** Tools kept ready for every bot with the tag (TASK-4141); null = untouched. */
  tools?: readonly string[] | null;
}

/** What the panel was opened on: the saved tag (null when creating) and its loaded instructions. */
export interface TagPanelBase {
  tag: Pick<BotTag, "slug" | "name" | "description" | "capabilities" | "prompt_key" | "color"> | null;
  instructions: string;
  /** The tag points at a prompt row that no longer exists. */
  instructionsMissing: boolean;
  /** The tag's saved ready tools. */
  tools?: readonly string[];
}

export type InstructionsAction = { action: "save"; body: string } | { action: "clear" } | null;

export interface TagSavePlan {
  /** Fields for POST (create) or PATCH (edit). Empty on an edit = no identity write. */
  identity: { slug: string; name: string; description: string; capabilities: string[]; color: string | null };
  patch: ReturnType<typeof tagPatch>;
  instructions: InstructionsAction;
  /** Only what changed, so a tool someone else added meanwhile stays. */
  tools: { add: string[]; remove: string[] } | null;
  dirty: boolean;
  /** Why Save is unavailable, or null when it can run. */
  invalid: string | null;
}

export function draftFrom(base: TagPanelBase): TagPanelDraft {
  return {
    slug: base.tag?.slug ?? "",
    name: base.tag?.name ?? "",
    description: base.tag?.description ?? "",
    capabilities: formatCapabilities(base.tag?.capabilities ?? []),
    instructions: base.instructions,
    color: base.tag?.color ?? "",
  };
}

/**
 * The writes one panel Save makes: identity first (create, or a PATCH that may
 * rename), then its ready tools and instructions on the resulting slug. Blanking saved
 * instructions clears them (the versions stay in the prompt registry).
 */
export function planTagSave(base: TagPanelBase, draft: TagPanelDraft): TagSavePlan {
  const identity = {
    slug: draft.slug.trim().toLowerCase(),
    name: draft.name.trim(),
    description: draft.description.trim(),
    capabilities: parseCapabilities(draft.capabilities),
    color: draft.color || null,
  };
  const patch = base.tag
    ? tagPatch({ ...base.tag, capabilities: base.tag.capabilities }, identity)
    : {};
  const blank = draft.instructions.trim() === "";
  let instructions: InstructionsAction = null;
  if (blank) {
    if (base.tag?.prompt_key && !base.instructionsMissing && base.instructions.trim() !== "") instructions = { action: "clear" };
  } else if (draft.instructions !== base.instructions || base.instructionsMissing) {
    instructions = { action: "save", body: draft.instructions };
  }
  const changed = draft.tools ? listDiff(base.tools ?? [], draft.tools) : null;
  const tools = changed && (changed.add.length || changed.remove.length) ? changed : null;
  const dirty = tools !== null || (base.tag === null
    ? Object.values(draft).some((v) => typeof v === "string" && v.trim() !== "")
    : Object.keys(patch).length > 0 || instructions !== null);
  let invalid: string | null = null;
  if (!identity.name) invalid = "Name is required.";
  else if (identity.name.length > MAX_TAG_NAME) invalid = `Name is at most ${MAX_TAG_NAME} characters.`;
  else if (!identity.slug) invalid = "Slug is required.";
  else if (!TAG_SLUG_PATTERN.test(identity.slug)) invalid = "Slug: a lowercase letter, then letters, digits or _ (64 max).";
  else if (identity.description.length > MAX_TAG_DESCRIPTION) invalid = `Description is at most ${MAX_TAG_DESCRIPTION} characters.`;
  else if (identity.capabilities.some((c) => capabilityError(c))) invalid = `A capability is at most ${MAX_CAPABILITY} characters.`;
  else if (instructionLength(draft.instructions) > MAX_TAG_INSTRUCTIONS) invalid = "Instructions are over the limit.";
  else if (!dirty) invalid = "No changes.";
  return { identity, patch, instructions, tools, dirty, invalid };
}

/** The writes one Save can make, injected so the order and partial failure are testable. */
export interface TagSaveApi {
  create: (identity: TagSavePlan["identity"]) => Promise<unknown>;
  update: (slug: string, patch: TagSavePlan["patch"]) => Promise<unknown>;
  saveTools: (slug: string, change: { add: string[]; remove: string[] }) => Promise<unknown>;
  saveInstructions: (slug: string, body: string, expectedBody?: string) => Promise<unknown>;
  clearInstructions: (slug: string) => Promise<unknown>;
}

export type TagSaveSection = "details" | "tools" | "instructions";

export type TagSaveResult =
  | { ok: true; slug: string }
  /** `detailsSaved`: the details write landed (or there was none), so only the failed part and what comes after it is still unsaved.
   *  `newerInstructions`: someone else saved this text since the dialog opened. */
  | { ok: false; slug: string; failed: TagSaveSection; detailsSaved: boolean; error: string; newerInstructions?: string };

/**
 * Run a plan: details first (create, or a PATCH that may rename), then the
 * ready tools and the instructions on the resulting slug. Stops at the first failure and says
 * which section failed, so the dialog can keep only that part dirty.
 */
export async function runTagSave(base: TagPanelBase, plan: TagSavePlan, api: TagSaveApi): Promise<TagSaveResult> {
  const message = (err: unknown) => (err instanceof Error ? err.message : "Request failed");
  const before = base.tag?.slug ?? plan.identity.slug;
  try {
    if (!base.tag) await api.create(plan.identity);
    else if (Object.keys(plan.patch).length > 0) await api.update(base.tag.slug, plan.patch);
  } catch (err) {
    return { ok: false, slug: before, failed: "details", detailsSaved: false, error: message(err) };
  }
  const slug = base.tag ? plan.patch.slug ?? base.tag.slug : plan.identity.slug;
  try {
    if (plan.tools) await api.saveTools(slug, plan.tools);
  } catch (err) {
    return { ok: false, slug, failed: "tools", detailsSaved: true, error: message(err) };
  }
  try {
    if (plan.instructions?.action === "save") {
      // Nothing to compare with when the tag had no saved instructions.
      const opened = base.tag?.prompt_key && !base.instructionsMissing ? base.instructions : undefined;
      await api.saveInstructions(slug, plan.instructions.body, opened);
    }
    else if (plan.instructions?.action === "clear") await api.clearInstructions(slug);
  } catch (err) {
    const changed = promptChanged(err);
    return {
      ok: false, slug, failed: "instructions", detailsSaved: true, error: changed?.message ?? message(err),
      ...(changed ? { newerInstructions: changed.currentBody } : {}),
    };
  }
  return { ok: true, slug };
}

export interface TagRemoveApi {
  /** Take the tag off a bot that has a profile (the bot editor's write). */
  unassignProfile: (bot: string, tag: string) => Promise<unknown>;
  /** Drop a profile-less bot's assignment row. */
  unassignOrphan: (tag: string, bot: string) => Promise<unknown>;
  deleteTag: (slug: string) => Promise<unknown>;
}

export type TagRemoveResult =
  | { ok: true; unassigned: string[] }
  /** `unassigned`: bots whose assignment is already gone, so the caller must refresh before a retry. */
  | { ok: false; unassigned: string[]; error: string };

const isNotFound = (err: unknown) => typeof err === "object" && err !== null && (err as { status?: unknown }).status === 404;

/**
 * Delete a tag that may still be assigned: the server refuses that, so the tag
 * comes off each bot first, then the tag goes. A profile-less assignment that
 * is already gone (404) counts as removed, so a retry from a stale `used_by`
 * still gets through. Stops at the first other failure and reports which
 * writes landed.
 */
export async function removeTagEverywhere(tag: Pick<BotTag, "slug" | "used_by">, api: TagRemoveApi): Promise<TagRemoveResult> {
  const unassigned: string[] = [];
  try {
    for (const use of tag.used_by) {
      if (use.has_profile) await api.unassignProfile(use.bot, tag.slug);
      else {
        try {
          await api.unassignOrphan(tag.slug, use.bot);
        } catch (err) {
          if (!isNotFound(err)) throw err;
        }
      }
      unassigned.push(use.bot);
    }
    await api.deleteTag(tag.slug);
  } catch (err) {
    return { ok: false, unassigned, error: err instanceof Error ? err.message : "Request failed" };
  }
  return { ok: true, unassigned };
}
