/**
 * DOM globals for RecallEvidence.mounted.test.tsx. Imported before anything
 * else so they exist when TanStack decides, at import time, whether it runs
 * on a server (a server never refetches on reconnect).
 */

import { Window } from "happy-dom";

export const win = new Window({ url: "https://example.test/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  localStorage: { configurable: true, value: win.localStorage },
  HTMLElement: { configurable: true, value: win.HTMLElement },
  CustomEvent: { configurable: true, value: win.CustomEvent },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
