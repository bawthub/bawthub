import assert from "node:assert/strict";
import test from "node:test";

import { isBackgroundRequest } from "@/lib/backgroundRequest";
import { checkSizes, setSize, sizeLabel, trySize, type SizeTrial } from "./ollamaContext";

const K = 1024;
const trial = (more: Partial<SizeTrial> = {}): SizeTrial => ({ loaded: true, bytes: null, spilled: false, speed: 100, ...more });

/** Check a model against a stub server; returns the result and the sizes it loaded. */
async function run(maximum: number, answer: (tokens: number) => Partial<SizeTrial>) {
  const loads: string[] = [];
  const check = await checkSizes(maximum, async (tokens) => { loads.push(sizeLabel(tokens)); return trial(answer(tokens)); });
  return { loads, recommended: check.recommended && sizeLabel(check.recommended), options: check.options.map((o) => [sizeLabel(o.tokens), o.fit, o.bytes]) };
}

test("a model that fits everywhere takes two loads and never tries its maximum", async () => {
  const result = await run(K * K, (tokens) => ({ bytes: tokens === 64 * K ? 15e9 : 18e9 }));
  assert.deepEqual(result, { loads: ["64K", "256K"], recommended: "256K",
    options: [["64K", "gpu", 15e9], ["128K", "gpu", 16e9], ["256K", "gpu", 18e9], ["1M", null, null]] });
});

test("a size that answers far slower doesn't fit, even when Ollama reports no spill", async () => {
  const result = await run(256 * K, (tokens) => ({ speed: tokens === 256 * K ? 27 : 145 }));
  assert.deepEqual([result.recommended, result.loads], ["128K", ["64K", "256K", "128K"]]);
  assert.deepEqual(result.options.at(-1), ["256K", "slow", null]);
});

test("a reported spill or a failed load doesn't fit", async () => {
  for (const bad of [{ spilled: true }, { loaded: false, speed: null }]) {
    assert.equal((await run(256 * K, (tokens) => tokens > 64 * K ? bad : {})).recommended, "64K");
  }
});

test("when 64K is already too big, 32K is offered and picked", async () => {
  const result = await run(128 * K, (tokens) => ({ spilled: tokens >= 64 * K }));
  assert.equal(result.recommended, "32K");
  assert.deepEqual(result.options.map(([label, fit]) => [label, fit]), [["32K", "gpu"], ["64K", "slow"], ["128K", "slow"]]);
});

test("without a GPU one load is enough, and no size is called too big for it", async () => {
  const result = await run(256 * K, () => ({ cpu: true, bytes: 9e9, speed: 4 }));
  assert.deepEqual(result, { loads: ["64K"], recommended: "32K",
    options: [["32K", "cpu", null], ["64K", "cpu", 9e9], ["128K", null, null], ["256K", null, null]] });
  assert.equal((await run(8 * K, () => ({ cpu: true }))).recommended, "8K");
  // 64K doesn't fit in memory, 32K does.
  const smaller = await run(64 * K, (tokens) => tokens === 64 * K ? { loaded: false, speed: null } : { cpu: true });
  assert.deepEqual([smaller.recommended, smaller.options.map(([, fit]) => fit)], ["32K", ["cpu", "none"]]);
});

test("a GPU that can't take the largest size keeps the smaller recommendation", async () => {
  const result = await run(128 * K, (tokens) => tokens === 64 * K ? { cpu: false, bytes: 7e9, speed: 88 } : { cpu: true, spilled: true, bytes: 10e9, speed: 3 });
  assert.deepEqual([result.recommended, result.options], ["64K", [["64K", "gpu", 7e9], ["128K", "cpu", 10e9]]]);
});

test("a reading that doesn't say where the model runs gives no GPU verdict", async () => {
  const known = async (cpu: boolean | null | undefined) => (await checkSizes(128 * K, async () => trial({ cpu }))).gpuKnown;
  assert.deepEqual([await known(null), await known(false), await known(true), await known(undefined)], [false, true, true, true]);
});

test("a small model offers only its own maximum", async () => {
  assert.deepEqual(await run(8 * K, () => ({})), { loads: ["8K"], recommended: "8K", options: [["8K", "gpu", null]] });
});

test("an Ollama server error is the dialog's to show, not a BawtHub outage", async (t) => {
  const marked: boolean[] = [];
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    marked.push(isBackgroundRequest(input, init) && new Headers(init?.headers).get("content-type") === "application/json");
    return new Response(JSON.stringify({ detail: "Couldn't reach the Ollama server" }), { status: 502 });
  });
  await assert.rejects(trySize("ollama", "big:30b", 64 * K), /Couldn't reach the Ollama server/);
  await assert.rejects(setSize("ollama", "big:30b", 64 * K), /Couldn't reach the Ollama server/);
  assert.deepEqual(marked, [true, true]);
});

test("nothing is recommended when no size fits, and a failed load is not called slow", async () => {
  const fits = async (answer: Partial<SizeTrial>) => {
    const result = await run(256 * K, () => answer);
    return [result.recommended, result.options.map(([, fit]) => fit)];
  };
  assert.deepEqual(await fits({ loaded: false, spilled: true, speed: null }), [null, ["none", "none", "none", "none"]]);
  assert.deepEqual(await fits({ spilled: true }), [null, ["slow", "slow", "slow", "slow"]]);
});
