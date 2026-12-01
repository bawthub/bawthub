import type { BotPresetRow } from "./api";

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

/** Rows that still need the user: a bot that couldn't be created yet. */
export function lineupNeedsAttention(rows: BotPresetRow[]): boolean {
  return rows.some((row) => row.action === "blocked" || row.action === "failed");
}

/** Snapshot for retries. Records without a mode are from the old custom-first flow. */
export interface PendingLineup {
  slug: string | null;
  selection: string[];
  mode?: "presets";
  guideMe?: boolean;
}

export const PENDING_LINEUP_STORAGE_KEY = "bawthub-setup-pending-lineup";

export function readPendingLineup(storage: Pick<Storage, "getItem">): PendingLineup | null {
  try {
    const parsed = JSON.parse(storage.getItem(PENDING_LINEUP_STORAGE_KEY) ?? "null") as Partial<PendingLineup> | null;
    if (!parsed || !Array.isArray(parsed.selection) || !parsed.selection.length ||
      !parsed.selection.every((ref) => typeof ref === "string")) return null;
    const slug = typeof parsed.slug === "string" && parsed.slug ? parsed.slug : null;
    if (parsed.mode === "presets") {
      return { slug, selection: parsed.selection, mode: "presets",
        ...(typeof parsed.guideMe === "boolean" ? { guideMe: parsed.guideMe } : {}) };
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
 * there is none. Returns the rows and whether the lineup is still open.
 */
export async function addLineup(
  storage: Pick<Storage, "getItem" | "removeItem">,
  current: string[],
  apply: (selection: string[]) => Promise<BotPresetRow[]>,
): Promise<{ rows: BotPresetRow[]; open: boolean }> {
  const selection = readPendingLineup(storage)?.selection ?? current;
  const rows = await apply(selection);
  const open = lineupNeedsAttention(rows);
  if (!open) storage.removeItem(PENDING_LINEUP_STORAGE_KEY);
  return { rows, open };
}
