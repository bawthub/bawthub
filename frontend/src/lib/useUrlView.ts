"use client";

import { useCallback } from "react";
import { useLocation, useNavigate } from "react-router-dom";

/**
 * A page view (layer 3) held in one query parameter, so Back, Forward, reload
 * and deep links all land on the same view. An unknown or missing value falls
 * back to `fallback`. Switching pushes a history entry, keeps unrelated params
 * and the hash, and drops `clear` params that belong to the previous view.
 */
export function readUrlView<K extends string>(search: string, param: string, keys: readonly K[], fallback: K): K {
  const value = new URLSearchParams(search).get(param);
  return keys.find((key) => key === value) ?? fallback;
}

export function urlViewHref(
  location: { pathname: string; search: string; hash: string },
  param: string,
  next: string,
  clear: readonly string[] = [],
): string {
  const params = new URLSearchParams(location.search);
  for (const key of clear) params.delete(key);
  params.set(param, next);
  return `${location.pathname}?${params.toString()}${location.hash}`;
}

export function useUrlView<K extends string>(
  param: string,
  keys: readonly K[],
  fallback: K,
  options: { clear?: readonly string[] } = {},
): [K, (next: K) => void] {
  const location = useLocation();
  const navigate = useNavigate();
  const view = readUrlView(location.search, param, keys, fallback);
  const clearKey = (options.clear ?? []).join("\u0000");
  const setView = useCallback((next: K) => {
    if (next === view && new URLSearchParams(location.search).get(param) === next) return;
    navigate(urlViewHref(location, param, next, clearKey ? clearKey.split("\u0000") : []));
  }, [view, location, param, navigate, clearKey]);
  return [view, setView];
}
