import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { renderToStaticMarkup } from "react-dom/server";
import { RELOAD_KEY, resetStaleChunkRecoveryForTests } from "@/lib/staleChunkRecovery";
import RootErrorBoundary from "./RootErrorBoundary";

const origin = "https://example.test";
const page = `${origin}/chat`;
const moduleUrl = `${origin}/route.tsx`;
const error = new TypeError(`Failed to fetch dynamically imported module: ${moduleUrl}`);

function catchChunk(t: TestContext, lastReload?: number) {
  const probes: string[] = [];
  const reloads: number[] = [];
  const storage = new Map<string, string>();
  if (lastReload !== undefined) storage.set(RELOAD_KEY, String(lastReload));
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    sessionStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: storage.set.bind(storage) },
    location: { origin, href: page, reload: () => reloads.push(Date.now()) },
  } });
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else Reflect.deleteProperty(globalThis, "window");
    resetStaleChunkRecoveryForTests();
  });
  t.mock.method(console, "error", () => {});
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url !== "/api/clog") probes.push(url);
    return new Response(null, { status: 200 });
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const boundary = new RootErrorBoundary({ children: null });
  boundary.state = { ...boundary.state, ...RootErrorBoundary.getDerivedStateFromError(error) };
  t.mock.method(boundary, "setState", (state: Partial<typeof boundary.state>) => {
    boundary.state = { ...boundary.state, ...state };
  });
  boundary.componentDidCatch(error, { componentStack: "" });
  return { boundary, probes, reloads };
}

test("a caught chunk failure starts recovery without waiting for a click", async t => {
  const { boundary, probes, reloads } = catchChunk(t);
  const markup = renderToStaticMarkup(boundary.render());
  assert.match(markup, /Opening BawtHub/);
  assert.doesNotMatch(markup, />Retry</);
  assert.equal(reloads.length, 0);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.deepEqual(probes, [page, moduleUrl]);
  assert.equal(reloads.length, 1);
});

test("a chunk failure inside the loop guard keeps the error card and Retry", async t => {
  const { boundary, probes, reloads } = catchChunk(t, Date.now());
  const markup = renderToStaticMarkup(boundary.render());
  assert.match(markup, /This page could not open/);
  assert.match(markup, />Retry</);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.deepEqual(probes, []);
  assert.equal(reloads.length, 0);
});
