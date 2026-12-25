/**
 * Lazy component loader — wraps React.lazy, keeping the next/dynamic call shape:
 *   dynamic(() => import("./Component"), { ssr: false, loading: () => ... })
 *
 * `loading` renders while the chunk loads (its own Suspense boundary);
 * without it the nearest parent Suspense fallback shows. `ssr` is ignored:
 * the Vite SPA always renders on the client.
 *
 * `preload` also fetches the chunk once the first page is up and the browser
 * is idle, so opening it later is as quick as if it had shipped with the page.
 */

import { createElement, lazy, Suspense, useState, type ComponentType } from "react";

interface DynamicOptions<P> {
  ssr?: boolean;
  loading?: (props: P) => React.ReactNode;
  preload?: boolean;
}

const idleQueue: Array<() => Promise<unknown>> = [];

export default function dynamic<P extends object>(
  loader: () => Promise<{ default: ComponentType<P> }>,
  options?: DynamicOptions<P>,
): ComponentType<P> & { load: () => Promise<unknown> } {
  let loaded: ComponentType<P> | null = null;
  const load = async () => {
    const module = await loader();
    loaded = module.default;
    return module;
  };
  const Lazy = lazy(load) as unknown as ComponentType<P>;
  const loading = options?.loading;
  const LazyComponent = (props: P) => {
    // React.lazy suspends once even for code that is already here, and React
    // then keeps the fallback up for ~300 ms. Fixed per mount, so a chunk that
    // lands later never remounts the component.
    const [ready] = useState(() => loaded);
    if (ready) return createElement(ready, props);
    const element = createElement(Lazy, props);
    return loading ? createElement(Suspense, { fallback: loading(props) }, element) : element;
  };
  LazyComponent.displayName = "LazyComponent";
  if (options?.preload) idleQueue.push(load);
  return Object.assign(LazyComponent, { load });
}

/** Fetch every `preload` chunk, one at a time while the browser is idle. Returns a stop function. */
export function preloadWhenIdle(): () => void {
  let stopped = false;
  const next = () => {
    if (stopped) return;
    // A failed preload is not an error: rendering the component retries it.
    void idleQueue.shift()?.().catch(() => {}).then(schedule);
  };
  // Safari has no requestIdleCallback.
  const schedule = () => {
    if (stopped || !idleQueue.length) return;
    if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(next, { timeout: 2000 });
    else window.setTimeout(next, 200);
  };
  schedule();
  return () => { stopped = true; };
}
