import { chosenFirstJob, cleanFirstJob, type FirstJob } from "./firstJob";
import { idForName } from "@/lib/botSlug";
import type { BotPresetRow, BotPresetsResult, BotPresetsState } from "./api";

/**
 * One lineup save at a time, always sending the newest choice (TASK-2516).
 *
 * Toggles can arrive faster than saves finish. Concurrent PUTs could commit
 * out of order and leave an older selection stored, so a save waits for the
 * one in flight, and only the newest pending choice is sent next. `onSaved`
 * fires only for a write that no newer choice has superseded. `flush()` waits
 * until nothing is pending and throws if the newest write failed.
 */
export function serialSaver<T, R>(
  save: (value: T) => Promise<R>,
  onSaved: (result: R) => void,
  onError: (error: unknown) => void,
) {
  let queued: { value: T } | null = null;
  let running: Promise<void> | null = null;
  let lastError: unknown = null;

  async function drain() {
    while (queued) {
      const { value } = queued;
      queued = null;
      try {
        const result = await save(value);
        lastError = null;
        if (!queued) onSaved(result);
      } catch (error) {
        lastError = error;
        if (!queued) onError(error);
      }
    }
    running = null;
  }

  return {
    request(value: T) {
      queued = { value };
      if (!running) running = drain();
    },
    async flush() {
      while (running) await running;
      if (lastError) throw lastError;
    },
  };
}

/** A model the setup bots can run on. */
export interface TeamModelOption { id: number; label: string; vendor: string }

/** The model a planned bot gets, by its library name; the raw key only when the library doesn't list it. */
export function presetModelLabel(row: BotPresetRow | undefined, models: readonly TeamModelOption[]): string | null {
  return models.find((model) => model.id === row?.endpoint_id)?.label ?? row?.endpoint ?? null;
}

/** Rows that still need the user: a bot that couldn't be created yet. */
export function lineupNeedsAttention(rows: BotPresetRow[]): boolean {
  return rows.some((row) => row.action === "blocked" || row.action === "failed");
}

/** The plan with this page's new names: a taken name is solved once the bot has another (TASK-5054). */
export function planWithNames(plan: BotPresetRow[], identities: Record<string, PresetIdentity>): BotPresetRow[] {
  return plan.map((row) => row.code === "name_taken" && idForName(row.slug, identities[row.ref]?.name ?? "")
    ? { ...row, action: "create", code: undefined, reason: undefined } : row);
}

/** What in the plan stops the chosen bots from being created, in words; null when nothing does. */
export function planIssue({ packs, plan, coordinator_required }: BotPresetsState, selection: string[]): string | null {
  const chosen = plan.filter((row) => selection.includes(row.ref));
  const newName = (rows: BotPresetRow[]) => {
    const taken = rows.find((row) => row.code === "name_taken");
    return taken ? `Give ${taken.name} a different name to continue.` : null;
  };
  if (!chosen.some((row) => row.action === "create" || row.action === "skip")) {
    return newName(chosen) ?? "No selected preset is ready yet. Check your provider connection.";
  }
  const coordinators = new Set(packs.flatMap((pack) => pack.presets).filter((preset) => preset.coordinates).map((preset) => preset.ref));
  const leads = chosen.filter((row) => coordinators.has(row.ref));
  if (coordinator_required && coordinators.size && !leads.some((row) => row.action === "create")) {
    return newName(leads) ?? "Your coordinator isn't ready yet. Choose a model it can run on.";
  }
  return null;
}

/** Snapshot for retries. Records without a mode are from the old custom-first flow. */
export interface PendingLineup {
  slug: string | null;
  selection: string[];
  mode?: "presets";
  /** The first job picked on a new install (TASK-4073). */
  firstJob?: FirstJob;
  /** Custom name/emoji per preset ref, applied once the bot is created (TASK-2971). */
  identities?: Record<string, PresetIdentity>;
  /** Model endpoint chosen per preset ref (TASK-3065). */
  endpoints?: Record<string, number>;
}

export interface PresetIdentity { name?: string; avatar?: string }

/** Keeps only positive integer endpoint IDs for selected refs. */
export function cleanEndpoints(raw: unknown, selection: string[]): Record<string, number> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const out: Record<string, number> = {};
  for (const ref of selection) {
    const value = (raw as Record<string, unknown>)[ref];
    if (typeof value === "number" && Number.isInteger(value) && value > 0) out[ref] = value;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Keeps only string name/avatar overrides for selected refs. */
export function cleanIdentities(raw: unknown, selection: string[]): Record<string, PresetIdentity> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const out: Record<string, PresetIdentity> = {};
  for (const ref of selection) {
    const value = (raw as Record<string, unknown>)[ref];
    if (!value || typeof value !== "object") continue;
    const { name, avatar } = value as Record<string, unknown>;
    const entry: PresetIdentity = {};
    if (typeof name === "string" && name.trim()) entry.name = name.trim().slice(0, 80);
    if (typeof avatar === "string" && avatar.trim()) entry.avatar = avatar.trim().slice(0, 2048);
    if (entry.name || entry.avatar) out[ref] = entry;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Unsent per-preset edits, kept across reloads before setup is finished. */
export const PRESET_IDENTITIES_STORAGE_KEY = "bawthub-setup-preset-identities";

export function readPresetIdentities(storage: Pick<Storage, "getItem">): Record<string, PresetIdentity> {
  try {
    const raw = JSON.parse(storage.getItem(PRESET_IDENTITIES_STORAGE_KEY) ?? "null") as unknown;
    return raw && typeof raw === "object" ? cleanIdentities(raw, Object.keys(raw)) ?? {} : {};
  } catch {
    return {};
  }
}

export const PENDING_LINEUP_STORAGE_KEY = "bawthub-setup-pending-lineup";

export function readPendingLineup(storage: Pick<Storage, "getItem">): PendingLineup | null {
  try {
    const parsed = JSON.parse(storage.getItem(PENDING_LINEUP_STORAGE_KEY) ?? "null") as Partial<PendingLineup> | null;
    if (!parsed || !Array.isArray(parsed.selection) || !parsed.selection.length ||
      !parsed.selection.every((ref) => typeof ref === "string")) return null;
    const slug = typeof parsed.slug === "string" && parsed.slug ? parsed.slug : null;
    if (parsed.mode === "presets") {
      const identities = cleanIdentities(parsed.identities, parsed.selection);
      const endpoints = cleanEndpoints(parsed.endpoints, parsed.selection);
      const firstJob = parsed.firstJob ? chosenFirstJob(cleanFirstJob(parsed.firstJob)) : null;
      return { slug, selection: parsed.selection, mode: "presets",
        ...(firstJob ? { firstJob } : {}),
        ...(identities ? { identities } : {}),
        ...(endpoints ? { endpoints } : {}) };
    }
    return slug ? { slug, selection: parsed.selection } : null;
  } catch {
    return null;
  }
}

export function writePendingLineup(storage: Pick<Storage, "setItem">, lineup: PendingLineup) {
  storage.setItem(PENDING_LINEUP_STORAGE_KEY, JSON.stringify(lineup));
}

/**
 * The selection shown once the lineup loads. A pending lineup keeps the
 * snapshot taken when the first bot was created; the stored choice may have
 * changed since (another tab, an installer default) and must not replace it.
 */
export function selectionAfterLoad(pending: PendingLineup | null, loaded: { stored: boolean; selection: string[] }): string[] {
  if (pending) return pending.selection;
  return loaded.stored ? loaded.selection : [];
}

/**
 * Adds the lineup and clears the pending record once nothing needs the user.
 * A recorded pending snapshot is what gets added; `current` is used only when
 * there is none. Returns the result and whether the lineup is still open.
 */
export async function addLineup(
  storage: Pick<Storage, "getItem" | "removeItem">,
  current: string[],
  apply: (selection: string[]) => Promise<BotPresetsResult>,
): Promise<BotPresetsResult & { open: boolean }> {
  const selection = readPendingLineup(storage)?.selection ?? current;
  const result = await apply(selection);
  const open = lineupNeedsAttention(result.rows);
  if (!open) storage.removeItem(PENDING_LINEUP_STORAGE_KEY);
  return { ...result, open };
}
