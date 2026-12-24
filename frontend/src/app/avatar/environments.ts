/**
 * The reflection lighting images, shipped with the app (TASK-3947) so the
 * avatar page asks no other site for them. The names are the ones saved in
 * scene settings; the files are the ones drei's presets of those names load.
 * `new URL` gives each a hashed, long-cached address, fetched only when used.
 */
export const ENVIRONMENT_FILES = {
  apartment: new URL("../../assets/environments/lebombo_1k.hdr", import.meta.url).href,
  city: new URL("../../assets/environments/potsdamer_platz_1k.hdr", import.meta.url).href,
  dawn: new URL("../../assets/environments/kiara_1_dawn_1k.hdr", import.meta.url).href,
  forest: new URL("../../assets/environments/forest_slope_1k.hdr", import.meta.url).href,
  lobby: new URL("../../assets/environments/st_fagans_interior_1k.hdr", import.meta.url).href,
  night: new URL("../../assets/environments/dikhololo_night_1k.hdr", import.meta.url).href,
  park: new URL("../../assets/environments/rooitou_park_1k.hdr", import.meta.url).href,
  studio: new URL("../../assets/environments/studio_small_03_1k.hdr", import.meta.url).href,
  sunset: new URL("../../assets/environments/venice_sunset_1k.hdr", import.meta.url).href,
  warehouse: new URL("../../assets/environments/empty_warehouse_01_1k.hdr", import.meta.url).href,
} as const;

export type EnvironmentPreset = keyof typeof ENVIRONMENT_FILES;

export const ENVIRONMENT_PRESETS = Object.keys(ENVIRONMENT_FILES) as EnvironmentPreset[];

/** The image for a saved preset name, or null for a name this app doesn't have. */
export function environmentFile(preset: string): string | null {
  return Object.hasOwn(ENVIRONMENT_FILES, preset) ? ENVIRONMENT_FILES[preset as EnvironmentPreset] : null;
}
