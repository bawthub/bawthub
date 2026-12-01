import { findNavigationDestination, NAVIGATION_CATALOG } from "./navigation/catalog";
import type {
  NavigationChromeDefinition,
  NavigationDestinationDefinition,
} from "./navigation/types";

export type NavPageConfig = NavigationChromeDefinition;

const DEFAULT_CONFIG: NavPageConfig = {
  botControls: false,
  bookmark: false,
  autoHideBotBar: false,
  pageOwnedSubNav: false,
};

/** Resolve page chrome from stable destination metadata rather than route prefixes. */
export function getNavPageConfig(
  pathname: string,
  catalog: ReadonlyArray<NavigationDestinationDefinition> = NAVIGATION_CATALOG,
): NavPageConfig {
  return findNavigationDestination(pathname, catalog)?.chrome ?? DEFAULT_CONFIG;
}
