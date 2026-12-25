import type { Preset } from "./types";

/**
 * TASK-3504, TASK-4012: the camera view an avatar model was left at, kept in
 * localStorage, so per device and per model. Either a framing the user picked,
 * kept by name because its numbers depend on the window's shape, or a view of
 * their own that they zoomed, panned or turned to.
 */
export const OWN_VIEW_ID = "own-view";

/** The user's own view, after a zoom, pan or turn; it is no framing, so no button is lit. */
export function ownView(pos: Preset["pos"], tgt: Preset["tgt"]): Preset {
  return { id: OWN_VIEW_ID, name: "", pos, tgt };
}

/** The desktop app's first key, kept for every device so its saved views still count. */
export const viewKeyFor = (modelPath: string) => `bawthub.desktopAvatar.view.${modelPath}`;

const named = (name: string) => (p: Preset) => p.name.trim().toLowerCase() === name.trim().toLowerCase();

function read(key: string): Preset | null {
  try {
    const v = JSON.parse(window.localStorage.getItem(key) ?? "null") as Partial<Preset> | null;
    if (v?.pos?.length === 3 && v.tgt?.length === 3) return { ...ownView(v.pos, v.tgt), name: v.name ?? "" };
  } catch {
    // No saved view.
  }
  return null;
}

export function rememberView(key: string, { name, pos, tgt }: Preset): void {
  try {
    window.localStorage.setItem(key, JSON.stringify({ name, pos, tgt }));
  } catch {
    // Not remembered.
  }
}

/** Where the camera starts: the remembered view, else the hip-to-head crop that fills the screen best. */
export function startingView(key: string, presets: Preset[]): Preset {
  const left = read(key);
  if (left) return (left.name && presets.find(named(left.name))) || ownView(left.pos, left.tgt);
  return presets.find(named("upper body")) ?? presets.find((p) => p.id === "auto-upper") ?? presets[0];
}

/** Whether the starting view is already known, not worked out from the loaded model. */
export function startsAtSavedView(key: string, savedAngles: Preset[]): boolean {
  const left = read(key);
  return left?.name === "" || savedAngles.some(named(left?.name ?? "upper body"));
}
