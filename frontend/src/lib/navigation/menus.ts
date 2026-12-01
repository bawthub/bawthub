import {
  NAVIGATION_MENU_KEYS,
  type NavigationMenuKey,
  type NavigationMenuSaveRequest,
  type NavigationPayload,
} from "./types";

/** Payload field carrying each menu's optimistic-concurrency version. */
const MENU_VERSION_FIELD = {
  home: "version",
  main: "mainVersion",
  tools: "toolsVersion",
} as const satisfies Record<NavigationMenuKey, keyof NavigationPayload>;

export function isNavigationMenuKey(value: unknown): value is NavigationMenuKey {
  return typeof value === "string" && (NAVIGATION_MENU_KEYS as readonly string[]).includes(value);
}

export function menuVersion(payload: NavigationPayload, menuKey: NavigationMenuKey): number {
  return payload[MENU_VERSION_FIELD[menuKey]];
}

/** Editable copy of one menu plus the shared custom destinations. */
export function menuDraftFrom<K extends NavigationMenuKey>(
  payload: NavigationPayload,
  menuKey: K,
): NavigationMenuSaveRequest<K> {
  return {
    expectedVersion: menuVersion(payload, menuKey),
    customDestinations: structuredClone(payload.customDestinations),
    [menuKey]: structuredClone(payload[menuKey]),
  } as NavigationMenuSaveRequest<K>;
}

/** Payload as it would look with the draft applied — for live previews. */
export function payloadWithMenuDraft<K extends NavigationMenuKey>(
  payload: NavigationPayload,
  menuKey: K,
  draft: NavigationMenuSaveRequest<K>,
): NavigationPayload {
  return { ...payload, [menuKey]: draft[menuKey], customDestinations: draft.customDestinations };
}
