import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";

let on = false;
let phone: { platform: string; appVersion: string } | null = null;
const keys = new Set<string>();
mock.module("@/lib/preferences", { namedExports: { usePreference: (key: string) => { keys.add(key); return [on, () => {}]; } } });
mock.module("./useShellDictation", { namedExports: { useShellDictation: () => ({ native: !!phone, canAutoSend: !phone, app: phone }) } });
const loaded = Promise.all([
  import("../(app)/(dashboard)/tools/tts/DictationSection"),
  import("../chat/voice/DictationMenuRow"),
]);

/** The row in both places, where the server offers `offered` (undefined: not known). */
async function rows(offered?: { available: boolean; versionName?: string }) {
  const places = await loaded;
  const client = new QueryClient();
  if (offered) client.setQueryData(["shell-app-build"], offered);
  try {
    return places.map(({ default: Place }) => renderToStaticMarkup(
      <QueryClientProvider client={client}><Place /></QueryClientProvider>));
  } finally { client.clear(); }
}

test("the chat menu and the Voices page show one saved dictation switch, with the same words", async () => {
  phone = null;
  for (on of [false, true]) {
    for (const html of await rows()) {
      assert.match(html, /Send after I stop speaking/);
      assert.match(html, /You have 3 seconds to cancel or keep talking/);
      assert.match(html, new RegExp(`role="switch"[^>]*aria-checked="${on}"`));
      assert.doesNotMatch(html, /This phone&#x27;s app/);
    }
  }
  assert.deepEqual([...keys], ["dictation-auto-send"]);
});

test("an app that can't do it is told to update only when a newer one is offered", async () => {
  const android = { platform: "android", appVersion: "1.0.9" };
  const cases: [typeof phone, Parameters<typeof rows>[0], boolean][] = [
    [android, { available: true, versionName: "1.0.10" }, true],
    [android, { available: true, versionName: "1.0.9" }, false],
    [android, { available: true, versionName: "1.0.8" }, false],
    [android, { available: false }, false],
    [android, undefined, false],
    [{ platform: "ios", appVersion: "1.0" }, undefined, false],
  ];
  for (const [app, offered, update] of cases) {
    phone = app;
    for (const html of await rows(offered)) {
      assert.equal(/Update the app first/.test(html), update, JSON.stringify([app, offered]));
      assert.equal(/doesn&#x27;t support it yet/.test(html), !update);
      assert.match(html, /you press Send yourself here/);
    }
  }
});
