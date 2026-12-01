/**
 * Lazy component loader — wraps React.lazy, keeping the next/dynamic call shape:
 *   dynamic(() => import("./Component"), { ssr: false, loading: () => ... })
 *
 * `loading` renders while the chunk loads (its own Suspense boundary);
 * without it the nearest parent Suspense fallback shows. `ssr` is ignored:
 * the Vite SPA always renders on the client.
 */

import { createElement, lazy, Suspense, type ComponentType } from "react";

interface DynamicOptions {
  ssr?: boolean;
  loading?: () => React.ReactNode;
}

export default function dynamic<P extends object>(
  loader: () => Promise<{ default: ComponentType<P> }>,
  options?: DynamicOptions,
): ComponentType<P> {
  const Lazy = lazy(loader) as unknown as ComponentType<P>;
  const loading = options?.loading;
  if (!loading) return Lazy;
  const WithFallback = (props: P) => createElement(Suspense, { fallback: loading() }, createElement(Lazy, props));
  WithFallback.displayName = "LazyWithFallback";
  return WithFallback;
}
