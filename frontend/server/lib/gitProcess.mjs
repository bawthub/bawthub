/**
 * The small process that starts Git for the server; only `git.ts` talks to it.
 * Plain JavaScript so it loads without tsx and stays small, which is the point.
 */
import { execFile } from "node:child_process";

process.on("message", ({ id, args, options }) => {
  const reply = (error, stdout, stderr) => {
    if (!process.connected) return;
    process.send({
      id, stdout, stderr,
      error: error && { message: error.message, code: error.code, killed: error.killed, signal: error.signal },
    });
  };
  try {
    execFile("git", args, { ...options, encoding: "buffer" }, reply);
  } catch (error) {
    // Arguments Node refuses to start a process with, such as a NUL byte.
    reply(error, Buffer.alloc(0), Buffer.alloc(0));
  }
});
process.on("disconnect", () => process.exit());
