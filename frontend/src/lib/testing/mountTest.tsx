/**
 * Mount React in a test. Everything mounted is taken down after each test, so
 * no timer, listener or portal leaks into the next one. Import it first.
 *
 *   const { host, rerender, unmount } = await mountTest(<Thing />);
 */

import "./dom";
import { afterEach } from "node:test";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

const mounted = new Set<() => Promise<void>>();

afterEach(async () => {
  for (const unmount of [...mounted].reverse()) await unmount();
});

export async function mountTest(element: ReactNode) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const unmount = async () => {
    if (!mounted.delete(unmount)) return;
    await act(async () => root.unmount());
    host.remove();
  };
  mounted.add(unmount);
  const rerender = (next: ReactNode) => act(async () => root.render(next));
  await rerender(element);
  return { host, rerender, unmount };
}
