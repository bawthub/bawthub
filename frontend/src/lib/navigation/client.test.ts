import assert from "node:assert/strict";
import test from "node:test";

import { readNavigationCache } from "./client";
import { DEFAULT_NAVIGATION_PAYLOAD } from "./home";

test("cached favorites with missing targets cannot crash the first nav render", () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const cached = {
    ...DEFAULT_NAVIGATION_PAYLOAD,
    favorites: [
      { id: "broken", label: "Old favorite" },
      { id: "valid", target: { kind: "DESTINATION", destinationKey: "ops.system" } },
      null,
    ],
  };
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { localStorage: {
      getItem: (key: string) => key === "bawthub-navigation-v2" ? JSON.stringify(cached) : null,
      removeItem: () => {},
    } },
  });
  try {
    assert.deepEqual(readNavigationCache()?.favorites, [cached.favorites[1]]);
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
