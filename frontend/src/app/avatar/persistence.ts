import type { MaterialOverrides, MorphTargetMappings, PersistedSettings } from "./types";
import type { ModelSettingsPreset } from "../AvatarSettingsPanel";
import type { SceneSettings } from "../SceneLighting";
import { DEFAULT_MATERIAL_OVERRIDES } from "./constants";
import { RequestError } from "@/lib/requestError";
import { notify } from "../notifications/notify";
import { notifyRequestFailure } from "../notifications/notifyRequestFailure";

// ─── API helpers for persisting avatar settings ─────────────────────────────

/** Read one saved record for a model. A failed read throws: "nothing saved" and
 * "couldn't read what's saved" must never look alike, or the next save writes
 * defaults over the user's work (TASK-3978). */
async function readSaved(kind: "settings" | "presets" | "bone-mapping", modelPath: string) {
  const res = await fetch(`/api/avatar/${kind}?modelPath=${encodeURIComponent(modelPath)}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** The model's saved look, or null when none was ever saved. Throws if it can't be read. */
export async function fetchSettings(modelPath: string): Promise<(PersistedSettings & { activePresetId?: string | null }) | null> {
  const data = await readSaved("settings", modelPath);
  if (!data?.id) return null;
  // Migrate old materialOverrides format
  if (data.materialOverrides && !("materialVisibility" in data.materialOverrides)) {
    data.materialOverrides = { ...DEFAULT_MATERIAL_OVERRIDES };
  }
  return data;
}

export interface SavedBoneMapping {
  id: string;
  modelPath: string;
  rigType: string;
  mapping: Record<string, string>;
  allBoneNames?: string[];
  morphTargets?: MorphTargetMappings;
}

/** The model's saved bone mapping, or null when none was ever saved. Throws if it can't be read. */
export async function fetchBoneMapping(modelPath: string): Promise<SavedBoneMapping | null> {
  const data = await readSaved("bone-mapping", modelPath);
  return data?.id ? data : null;
}

/** Run a write; a network error or non-OK status becomes one coalesced error
 * notice (autosave can fire repeatedly) instead of being dropped. True when saved. */
async function reportFailure(message: string, write: () => Promise<Response>): Promise<boolean> {
  let detail: string;
  try {
    const res = await write();
    if (res.ok) return true;
    detail = `HTTP ${res.status}`;
  } catch (err) {
    detail = err instanceof Error ? err.message : "network error";
  }
  notify.error(`${message} (${detail})`, { dedupeKey: message, source: "avatar" });
  return false;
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

/** The model's presets. Throws if they can't be read. */
export async function fetchPresets(modelPath: string): Promise<ModelSettingsPreset[]> {
  return readSaved("presets", modelPath);
}

/** Save a new preset; null when it was refused, which is reported here. */
export async function createPresetApi(modelPath: string, preset: Omit<ModelSettingsPreset, "id">): Promise<ModelSettingsPreset | null> {
  try {
    const res = await fetch("/api/avatar/presets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelPath, ...preset }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null) as { error?: string } | null;
      throw new RequestError(body?.error ?? "Couldn't save the avatar preset.", res.status);
    }
    return await res.json();
  } catch (err) {
    notifyRequestFailure(err, "Couldn't save the avatar preset.");
    return null;
  }
}

export async function updatePresetApi(id: string, data: Partial<ModelSettingsPreset>): Promise<boolean> {
  return reportFailure("Couldn't update the avatar preset", () => fetch(`/api/avatar/presets/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  }));
}

export async function deletePresetApi(id: string): Promise<boolean> {
  return reportFailure("Couldn't delete the avatar preset", () => fetch(`/api/avatar/presets/${id}`, { method: "DELETE" }));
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
