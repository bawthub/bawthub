/**
 * A new model preset is selected under a temporary id while its POST is in
 * flight. When the server id arrives, adopt it (and save it as the active
 * preset) only if the viewer is still on the same model and that temporary
 * preset is still the selected one. Otherwise the user moved on and the
 * resolved id must not overwrite their newer choice.
 */
export function shouldAdoptCreatedPreset(
  current: { modelPath: string; activePresetId: string | null },
  request: { modelPath: string; tempId: string },
): boolean {
  return current.modelPath === request.modelPath && current.activePresetId === request.tempId;
}

/** Prefix of the id a new preset carries until its POST returns. */
export const TEMP_PRESET_PREFIX = "temp_";

/**
 * The active preset id to store in the model's saved settings. A temporary id
 * never reaches the server: if the user leaves the model before the POST
 * returns, the settings would point at a preset that doesn't exist. Saving
 * none instead keeps the look itself (stored in the settings) and the new
 * preset (stored by its POST); only the highlight is missing until picked.
 */
export function persistablePresetId(id: string | null | undefined): string | null {
  return id && !id.startsWith(TEMP_PRESET_PREFIX) ? id : null;
}
