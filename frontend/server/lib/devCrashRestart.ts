/**
 * Dev self-recovery for the Hono server (TASK-2429).
 *
 * `tsx watch` restarts the server only when a watched file changes; if the
 * process dies it waits indefinitely, leaving dev's /api down. The dev script
 * passes BAWTHUB_DEV_RESTART_FILE and also watches that file, so a server that
 * exits abnormally rewrites it and tsx starts a fresh process.
 *
 * The file name has no leading dot because tsx watch ignores dotfiles.
 *
 * Only an abnormal exit after a minimum uptime triggers a restart. A server
 * that fails during startup (bad edit, port in use) keeps today's behavior and
 * waits for the next file change instead of restarting in a tight loop.
 */
import { writeFileSync } from "node:fs";

export const MIN_UPTIME_SECONDS = 10;

export interface CrashRestartOptions {
  restartFile: string | undefined;
  nodeEnv: string | undefined;
  uptimeSeconds: () => number;
  write?: (file: string, data: string) => void;
}

/** Returns the exit hook to install, or null when self-restart is off. */
export function crashRestartHook(options: CrashRestartOptions): ((code: number) => void) | null {
  const { restartFile, nodeEnv, uptimeSeconds } = options;
  if (!restartFile || nodeEnv === "production") return null;
  const write = options.write ?? ((file, data) => writeFileSync(file, data));
  return (code) => {
    // 0 is a clean exit; 128+N is a relayed signal, such as the SIGTERM tsx
    // sends when it restarts the server for an edit or the container stops.
    if (code === 0 || code >= 128) return;
    const uptime = uptimeSeconds();
    if (uptime < MIN_UPTIME_SECONDS) {
      console.error(`[dev] server exited with code ${code} after ${uptime.toFixed(1)} s; waiting for a file change`);
      return;
    }
    try {
      // 'exit' handlers must be synchronous; the content change is what tsx sees.
      write(restartFile, `${new Date().toISOString()} exit ${code}\n`);
      console.error(`[dev] server exited with code ${code}; asking tsx watch to restart it`);
    } catch (err) {
      console.error("[dev] could not request a server restart", err);
    }
  };
}
