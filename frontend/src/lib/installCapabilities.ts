/**
 * What an install can have or lack. A catalog page that needs one names it in
 * `requires`; the server answers which ones this install has
 * (server/lib/installCapabilities.ts). Only list a feature the user can't turn
 * on inside the app: a page that is one step from working stays visible.
 */
export const INSTALL_FEATURES = ["voice", "ops", "nameService", "bugReports"] as const;

export type InstallFeature = (typeof INSTALL_FEATURES)[number];

export type InstallCapabilities = Record<InstallFeature, boolean>;

/** The pages this install has the feature for. */
export function availablePages<T extends { requires?: InstallFeature }>(
  catalog: readonly T[], capabilities: InstallCapabilities,
): T[] {
  return catalog.filter((page) => !page.requires || capabilities[page.requires]);
}
