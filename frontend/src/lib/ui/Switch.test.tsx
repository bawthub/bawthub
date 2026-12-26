import { strict as assert } from "node:assert";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { Switch } from "./Switch";

const src = fileURLToPath(new URL("../../", import.meta.url));

// On/off controls that aren't drawn as a track, on purpose.
const otherSwitches = new Set([
  "app/AvatarControlPanel.tsx", // "Changed only" filter chip
  "app/AvatarSettingsPanel.tsx", // eye toggles beside sliders
  "app/AvatarToolbar.tsx", // speaker icon button over the avatar
  "app/avatar/ModelControlRows.tsx", // eye toggles
  "app/avatar/StudioSettings.tsx", // eye toggles in colour rows
  "app/(app)/(dashboard)/tools/settings/system/health/HealthSection.tsx", // dot pills
]);

test("a switch says its name and state, and can say On or Off", () => {
  const on = renderToStaticMarkup(<Switch label="Live avatar" on words onChange={() => {}} />);
  assert.match(on, /role="switch"[^>]*aria-checked="true"[^>]*aria-label="Live avatar"/);
  assert.match(on, />On<span aria-hidden="true" data-switch-track="on"/);
  const off = renderToStaticMarkup(<Switch label="Live avatar" on={false} disabled onChange={() => {}} />);
  assert.match(off, /aria-checked="false"/);
  assert.match(off, /disabled=""/);
  assert.doesNotMatch(off, /Off/);
});

test("every other switch uses the shared track", () => {
  const found = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".tsx") && !/\.(test|browser)\.tsx$/.test(path) && path !== "lib/ui/Switch.tsx")
    .filter((path) => {
      const text = readFileSync(join(src, path), "utf8");
      return text.includes('role="switch"') && !text.includes("<SwitchTrack") && !otherSwitches.has(path);
    });
  assert.deepEqual(found, []);
});
