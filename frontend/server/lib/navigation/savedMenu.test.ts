import assert from "node:assert/strict";
import { test } from "node:test";
import type { MainMenuConfig, MainMenuItemConfig } from "@/lib/navigation/types";
import { validateMenuSave } from "@/lib/navigation/validation";
import { restorableSnapshot } from "./savedMenu";

const d = (id: string, destinationKey: string, extra: Partial<MainMenuItemConfig> = {}): MainMenuItemConfig =>
  ({ id, target: { kind: "DESTINATION", destinationKey }, ...extra });

test("an older menu version restores without links to pages removed since", () => {
  const main: MainMenuConfig = { items: [
    d("main-tools-settings", "settings", { children: [
      d("anim", "avatar.animations", { label: "Avatar", activePath: "/avatar" }),
      d("bones", "avatar.bones", { children: [d("nested", "ops.raw")] }),
      d("menu", "settings.navigation"),
    ] }),
  ] };
  const restored = restorableSnapshot("main", { main, customDestinations: [] }, 3)!;
  assert.deepEqual(validateMenuSave("main", restored), { ok: true, errors: [] });
  const text = JSON.stringify(restored);
  assert.ok(!text.includes("avatar.bones") && text.includes("ops.raw"), "a link nested under a removed page stays");
  const home = restorableSnapshot("home", { home: { rows: [{ id: "row", items: [d("a", "chat"), d("b", "avatar.bones")] }] } }, 3) as unknown as { home: { rows: { items: { id: string }[] }[] } };
  assert.deepEqual(home.home.rows[0].items.map((entry) => entry.id), ["a"]);
});
