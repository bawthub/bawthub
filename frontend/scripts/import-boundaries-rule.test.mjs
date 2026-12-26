import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { ESLint } from "eslint";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chatImportedOutside, importedPath } from "./import-boundaries-rule.mjs";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const eslint = new ESLint({ cwd });
const broken = async (filePath, code) => {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.filter(({ ruleId }) => ruleId === "boundaries/import-direction").map(({ messageId }) => messageId);
};

test("an import across a boundary is refused, however it is written", async () => {
  for (const [file, code, id] of [
    ["src/lib/probe.ts", "import { a } from \"@/app/tools/api\";\nexport const b = a;\n", "libToApp"],
    ["src/lib/ui/probe.ts", "export { a } from \"../../app/tools/api\";\n", "libToApp"],
    ["src/lib/probe.ts", "export * from \"@/app/chat/useChatStore\";\n", "libToApp"],
    ["src/lib/probe.ts", "export const a = () => import(\"@/app/tools/api\");\n", "libToApp"],
    ["src/lib/probe.ts", "export type A = import(\"@/app/tools/api\").A;\n", "libToApp"],
    ["src/app/probe.ts", "import \"../../server/index\";\n", "clientToServer"],
    ["server/probe.ts", "import type { A } from \"../src/app/tools/api\";\nexport type B = A;\n", "serverToApp"],
    ["server/lib/probe.ts", "import { a } from \"../routes/agents\";\nexport const b = a;\n", "serverLibToRoute"],
    ["src/app/tools/probe.ts", "import { a } from \"@/app/chat/aNewInternalModule\";\nexport const b = a;\n", "intoChat"],
  ]) assert.deepEqual(await broken(file, code), [id], `${file}: ${code}`);
});

test("imports that point the right way, and tests, pass", async () => {
  for (const [file, code] of [
    ["src/app/probe.ts", "import \"@/lib/ui\";\n"],
    ["src/app/chat/probe.ts", "import \"./aNewInternalModule\";\nimport \"@/app/tools/api\";\n"],
    ["src/app/probe.ts", `import "@/app/${chatImportedOutside[0].slice("src/app/".length)}";\n`],
    ["server/routes/probe.ts", "import \"../lib/prisma\";\nimport \"../../src/lib/dates\";\n"],
    ["src/lib/probe.ts", "import \"react\";\n"],
    ["src/lib/probe.test.ts", "import \"@/app/tools/api\";\n"],
  ]) assert.deepEqual(await broken(file, code), [], `${file}: ${code}`);
});

test("the list of chat modules used elsewhere names only ones that still are", () => {
  const files = execFileSync("git", ["ls-files", "src"], { cwd, encoding: "utf8" }).split("\n")
    .filter((file) => /\.tsx?$/.test(file) && !file.startsWith("src/app/chat/") && !/\.(test|browser|dom)\.tsx?$/.test(file));
  const used = new Set();
  for (const file of files) {
    for (const [, specifier] of readFileSync(`${cwd}${file}`, "utf8").matchAll(/(?:\bfrom|\bimport)\s*\(?\s*["']([^"'\n]+)["']/g)) {
      const target = importedPath(file, specifier);
      if (target?.startsWith("src/app/chat/")) used.add(target);
    }
  }
  assert.deepEqual(chatImportedOutside.filter((entry) => !used.has(entry)), [], "drop these from scripts/chat-imported-outside.json");
  assert.deepEqual(chatImportedOutside, [...new Set(chatImportedOutside)].sort());
});
