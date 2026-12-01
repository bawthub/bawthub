// Side-effect import for server/index.ts; see lib/devCrashRestart.ts (TASK-2429).
import { crashRestartHook } from "./lib/devCrashRestart";

const hook = crashRestartHook({
  restartFile: process.env.BAWTHUB_DEV_RESTART_FILE,
  nodeEnv: process.env.NODE_ENV,
  uptimeSeconds: () => process.uptime(),
});
if (hook) process.on("exit", hook);
