import { MOSHI_LIBRARIES, type MoshiLibraryKey } from "@/lib/voiceCatalog/moshiVoiceLibrary";

/** "local": the voice backend's local library (TASK-2133), Pocket clones only. */
export type VoiceBrowserTab = MoshiLibraryKey | "azure" | "local";

export type VoiceBrowserAccess = {
  /** Moshi can add and audition library voices (TASK-2658). */
  moshi: boolean;
  /** Pocket can clone a recording. */
  pocketClone: boolean;
  azure: boolean;
};

/** Tabs the browser may show. The Moshi libraries stay visible while either
 *  Moshi or Pocket cloning can use their recordings. */
export function voiceBrowserTabs(access: VoiceBrowserAccess): VoiceBrowserTab[] {
  return [
    ...(access.moshi || access.pocketClone ? MOSHI_LIBRARIES.map((l) => l.key) : []),
    ...(access.pocketClone ? ["local" as const] : []),
    ...(access.azure ? ["azure" as const] : []),
  ];
}

/** The tab to show: the current one while it's still offered, else the first offered. */
export function reconcileTab(current: VoiceBrowserTab, access: VoiceBrowserAccess): VoiceBrowserTab | null {
  const tabs = voiceBrowserTabs(access);
  return tabs.includes(current) ? current : tabs[0] ?? null;
}

/** Library rows are Moshi voices only while Moshi runs; otherwise they're Pocket clone sources. */
export function libraryRowMode(moshiReady: boolean, alreadyAdded: boolean, moshiOn: boolean): "moshi" | "clone" | "added" {
  if (alreadyAdded) return "added";
  return moshiReady && moshiOn ? "moshi" : "clone";
}
