import assert from "node:assert/strict";
import { ESLint } from "eslint";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// TASK-1288: the frontend config bans crypto.randomUUID in browser code
// (undefined over plain HTTP). Lint real source text through the real config.
const cwd = fileURLToPath(new URL("../", import.meta.url));
const eslint = new ESLint({ cwd });

const flagged = async (code, filePath = "src/randomUuidProbe.ts") => {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.filter(({ message }) => message.includes("@/lib/randomUuid"));
};

test("every way of reaching crypto.randomUUID is flagged in src", async () => {
  const forms = {
    dot: "export const a = crypto.randomUUID();\n",
    computed: "export const b = crypto[\"randomUUID\"]();\n",
    template: "export const c = globalThis.crypto[`randomUUID`]();\n",
    destructured: "const { randomUUID } = crypto;\nexport const d = randomUUID();\n",
    renamed: "const { randomUUID: uuid } = window.crypto;\nexport const e = uuid();\n",
    quotedKey: "const { \"randomUUID\": quoted } = crypto;\nexport const f = quoted();\n",
  };
  for (const [name, code] of Object.entries(forms)) {
    assert.equal((await flagged(code)).length, 1, `${name} form should be flagged`);
  }
});

test("lookalikes and the exempt files stay clean", async () => {
  const clean = [
    "export const id = crypto.getRandomValues(new Uint8Array(4));\n",
    "const key = \"randomUUID\";\nexport const label = key;\n",
    "export const obj = { randomUUID: 1 };\n",
    "const name = \"random\" + \"UUID\";\nexport const dynamic = (crypto as unknown as Record<string, unknown>)[name];\n",
  ];
  for (const code of clean) assert.deepEqual(await flagged(code), [], code);
  const banned = "export const a = crypto.randomUUID();\n";
  for (const filePath of ["src/lib/randomUuid.ts", "src/lib/probe.test.ts", "src/app/probe.browser.tsx", "server/probe.ts"]) {
    assert.deepEqual(await flagged(banned, filePath), [], filePath);
  }
});
