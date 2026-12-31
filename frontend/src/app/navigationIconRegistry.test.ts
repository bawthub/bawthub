import assert from "node:assert/strict";
import { test } from "node:test";
import * as productDefaults from "@/lib/productDefaults.generated";
import * as catalog from "@/lib/navigation/catalog";
import * as home from "@/lib/navigation/home";
import * as main from "@/lib/navigation/main";
import * as targets from "@/lib/navigation/targets";
import { APP_ACTIONS, actionIconRef } from "@/lib/appActions";
import { NAVIGATION_ICON_REFS } from "./navigationIconRegistry";

function iconRefs(value: unknown, found = new Set<string>(), seen = new Set<unknown>()): Set<string> {
  if (typeof value === "string" && /^(lucide|nav):/.test(value)) found.add(value);
  if (value && typeof value === "object" && !seen.has(value)) {
    seen.add(value);
    for (const child of value instanceof Map ? value.values() : Object.values(value)) iconRefs(child, found, seen);
  }
  return found;
}

test("every icon the menus ship with is one the app can draw", () => {
  const used = iconRefs([{ ...productDefaults }, { ...catalog }, { ...home }, { ...main }, { ...targets }, APP_ACTIONS.map(actionIconRef)]);
  assert.ok(used.size > 20, `found ${used.size}`);
  assert.deepEqual([...used].filter((ref) => !NAVIGATION_ICON_REFS.includes(ref)), []);
});
