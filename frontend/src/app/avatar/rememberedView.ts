import type { Preset } from "./types";

type View = Pick<Preset, "pos" | "tgt">;

/** TASK-3504: a remembered camera view, kept per window and avatar model in localStorage. */
export function readView(key: string | undefined): View | null {
  if (!key) return null;
  try {
    const v = JSON.parse(window.localStorage.getItem(key) ?? "null") as { pos?: number[]; tgt?: number[] } | null;
    if (v?.pos?.length === 3 && v.tgt?.length === 3) return { pos: v.pos as Preset["pos"], tgt: v.tgt as Preset["tgt"] };
  } catch {
    // No saved view.
  }
  return null;
}

export function rememberView(key: string | undefined, { pos, tgt }: View): void {
  if (!key) return;
  try {
    window.localStorage.setItem(key, JSON.stringify({ pos, tgt }));
  } catch {
    // Not remembered.
  }
}
