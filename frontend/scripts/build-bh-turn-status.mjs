// Builds deploy/bh-turn-status.cjs, the web's turn status words as bh chat loads
// them, from src/app/chat/status/terminalTurnStatus.ts (TASK-4938). bh runs on
// plain Node with nothing installed, so it needs one ready file.
//
//   node scripts/build-bh-turn-status.mjs
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
export const OUTPUT = fileURLToPath(new URL("../../deploy/bh-turn-status.cjs", import.meta.url));
const HEADER = "// Generated from frontend/src/app/chat/status/terminalTurnStatus.ts. Don't edit: run node scripts/build-bh-turn-status.mjs in frontend.\n";

export async function bundle() {
  const result = await build({
    configFile: false, root, logLevel: "error", publicDir: false,
    resolve: { alias: { "@": `${root}src` } },
    build: {
      write: false, minify: false, target: "node20",
      lib: { entry: `${root}src/app/chat/status/terminalTurnStatus.ts`, formats: ["cjs"], fileName: "bh-turn-status" },
      // Only the functions used: some of their files also import the app's stores.
      rolldownOptions: { treeshake: { moduleSideEffects: false } },
    },
  });
  const [chunk] = [result].flat()[0].output;
  return HEADER + chunk.code;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(OUTPUT, await bundle());
