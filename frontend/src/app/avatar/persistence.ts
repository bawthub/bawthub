import type { MaterialOverrides, PersistedSettings } from "./types";
import type { ModelSettingsPreset } from "../AvatarSettingsPanel";
import type { SceneSettings } from "../SceneLighting";
import { DEFAULT_MATERIAL_OVERRIDES } from "./constants";
import { notify } from "../notifications/notify";

// ─── API helpers for persisting avatar settings ─────────────────────────────

export async function fetchSettings(modelPath: string): Promise<(PersistedSettings & { activePresetId?: string | null }) | null> {
  try {
    const res = await fetch(`/api/avatar/settings?modelPath=${encodeURIComponent(modelPath)}`);
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || !data.id) return null;
    // Migrate old materialOverrides format
    if (data.materialOverrides && !("materialVisibility" in data.materialOverrides)) {
      data.materialOverrides = { ...DEFAULT_MATERIAL_OVERRIDES };
    }
    return data;
  } catch { return null; }
}

/** Run a write; a network error or non-OK status becomes one coalesced error
 * notice (autosave can fire repeatedly) instead of being dropped. */
async function reportFailure(message: string, write: () => Promise<Response>): Promise<void> {
  let detail: string;
  try {
    const res = await write();
    if (res.ok) return;
    detail = `HTTP ${res.status}`;
  } catch (err) {
    detail = err instanceof Error ? err.message : "network error";
  }
  notify.error(`${message} (${detail})`, { dedupeKey: message, source: "avatar" });
}

export async function saveSettingsToApi(
  modelPath: string,
  meshVisibility: Record<string, boolean>,
  morphOverrides: Record<string, number>,
  materialOverrides?: MaterialOverrides,
  activePresetId?: string | null,
  armSpaceOffset?: number,
  sceneSettings?: SceneSettings,
) {
  await reportFailure("Couldn't save avatar settings", () => fetch("/api/avatar/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ modelPath, meshVisibility, morphOverrides, materialOverrides, activePresetId, armSpaceOffset, sceneSettings }),
  }));
}

export async function fetchPresets(modelPath: string): Promise<ModelSettingsPreset[]> {
  try {
    const res = await fetch(`/api/avatar/presets?modelPath=${encodeURIComponent(modelPath)}`);
    if (!res.ok) return [];
    return await res.json();
  } catch { return []; }
}

export async function createPresetApi(modelPath: string, preset: Omit<ModelSettingsPreset, "id">): Promise<ModelSettingsPreset | null> {
  try {
    const res = await fetch("/api/avatar/presets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelPath, ...preset }),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; }
}

export async function updatePresetApi(id: string, data: Partial<ModelSettingsPreset>): Promise<void> {
  await reportFailure("Couldn't update the avatar preset", () => fetch(`/api/avatar/presets/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  }));
}

export async function deletePresetApi(id: string): Promise<void> {
  await reportFailure("Couldn't delete the avatar preset", () => fetch(`/api/avatar/presets/${id}`, { method: "DELETE" }));
}

/** Expand linked material groups so all members share the same visibility */
const LINKED_MAT_GROUPS = [
  ["Accessories::Blindfold", "Accessories::Lense", "Accessories::Metallic.007", "Body::Transparent.001", "Body_SFW::Transparent.002"],
];
export function expandLinkedMaterials(vis: Record<string, boolean>): Record<string, boolean> {
  const out = { ...vis };
  for (const group of LINKED_MAT_GROUPS) {
    for (const key of group) {
      if (key in out) {
        const value = out[key];
        for (const linked of group) out[linked] = value;
        break;
      }
    }
  }
  return out;
}
