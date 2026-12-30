import assert from "node:assert/strict";
import { test } from "node:test";

test("the audio thread's file is asked for by build, so a cached older one is never used (TASK-4083)", async () => {
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { querySelector: () => ({ getAttribute: () => "build-2" }) },
  });
  const { addAudioWorklet } = await import("./audioWorklet");
  const asked: string[] = [];
  const context = { audioWorklet: { addModule: async (url: string) => { asked.push(url); } } } as unknown as AudioContext;
  await addAudioWorklet(context, "audio-output-processor");
  assert.deepEqual(asked, ["/audio-output-processor.js?v=build-2"]);
});
