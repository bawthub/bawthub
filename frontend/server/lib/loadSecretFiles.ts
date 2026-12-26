/**
 * TASK-2842: Compose mounts the database URL as a file and sets only
 * DATABASE_URL_FILE, so container env dumps never show it. Side-effect import,
 * first in server/index.ts, before anything reads process.env.DATABASE_URL.
 * An explicit DATABASE_URL still wins.
 */
import { readFileSync } from "node:fs";

export function loadSecretFiles(env: NodeJS.ProcessEnv = process.env, names: readonly string[] = ["DATABASE_URL"]): string[] {
  const loaded: string[] = [];
  for (const name of names) {
    const path = env[`${name}_FILE`]?.trim();
    if (env[name] || !path) continue;
    try {
      const value = readFileSync(path, "utf8").replace(/[\r\n]+$/, "");
      if (value) {
        env[name] = value;
        loaded.push(name);
      }
    } catch {
      // Missing file: leave the name unset, as with an unset variable.
    }
  }
  return loaded;
}

loadSecretFiles();
