import { useCallback, useSyncExternalStore } from "react";

const matches = (query: string): boolean =>
  typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches;

/**
 * Whether a CSS media query matches, kept live as the window changes.
 * `serverValue` answers when rendering to a string; by default that is the
 * query itself, false where there is no window.
 */
export function useMediaQuery(query: string, serverValue?: () => boolean): boolean {
  const subscribe = useCallback((changed: () => void) => {
    const media = window.matchMedia(query);
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, [query]);
  const read = useCallback(() => matches(query), [query]);
  return useSyncExternalStore(subscribe, read, serverValue ?? read);
}
