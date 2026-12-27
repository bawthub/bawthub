/**
 * DOM globals for tests that mount React. Import this (or `mountTest`, which
 * does) before anything else, so they exist when libraries decide at import
 * time whether they run on a server (TanStack never refetches on one).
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
