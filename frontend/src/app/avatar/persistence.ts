import type { PersistedSettings } from "./types";
import type { ModelSettingsPreset } from "../AvatarSettingsPanel";
import { DEFAULT_MATERIAL_OVERRIDES, type AvatarSettingsChange } from "@/lib/avatarSettings";
import type { MorphTargetMappings } from "@/lib/boneMappingChange";
import { apiError } from "@/lib/apiClient";
import { serverErrorAlreadyShown } from "@/lib/requestError";
import { notify } from "@/lib/notifications/notify";
import { notifyRequestFailure } from "@/lib/notifications/notifyRequestFailure";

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
  try {
    const res = await write();
    if (res.ok) return true;
    throw await apiError(res);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "network error";
    if (!serverErrorAlreadyShown(err)) notify.error(`${message} (${detail})`, { dedupeKey: message, source: "avatar" });
    return false;
  }
}

/** Save what changed in a model's settings; the server merges it into what's stored. */
export async function saveSettings(modelPath: string, change: AvatarSettingsChange): Promise<boolean> {
  return reportFailure("Couldn't save avatar settings", () => fetch("/api/avatar/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ modelPath, ...change }),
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
    if (!res.ok) throw await apiError(res, "Couldn't save the avatar preset");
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
