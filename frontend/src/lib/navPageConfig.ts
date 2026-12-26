import { findNavigationDestination } from "./navigation/catalog";
import type { NavigationChromeDefinition } from "./navigation/types";

export type NavPageConfig = NavigationChromeDefinition;

const DEFAULT_CONFIG: NavPageConfig = {
  botControls: false,
  bookmark: false,
  autoHideBotBar: false,
  pageOwnedSubNav: false,
};

/** Resolve page chrome from stable destination metadata rather than route prefixes. */
export function getNavPageConfig(pathname: string): NavPageConfig {
  return findNavigationDestination(pathname)?.chrome ?? DEFAULT_CONFIG;
}
