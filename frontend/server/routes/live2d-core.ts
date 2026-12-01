import { readFile } from "node:fs/promises";
import { Hono } from "hono";

const CORE_PATH = "/opt/bawthub-addons/live2d/live2dcubismcore.min.js";

// Mount after the shared /api/* identity guard, just like other avatar assets.
// Only the operator can mount this fixed file; a standard image has no Core.
export function live2dCoreRoutes(readCore = () => readFile(CORE_PATH)) {
  return new Hono().get("/api/avatar/live2d-core.js", async (c) => {
    c.header("Cache-Control", "no-store");
    c.header("Cross-Origin-Resource-Policy", "same-origin");
    c.header("X-Content-Type-Options", "nosniff");

    try {
      return c.body(new Uint8Array(await readCore()), 200, {
        "Content-Type": "text/javascript; charset=utf-8",
      });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return c.text("Live2D is not installed", 404);
      return c.text("Live2D runtime is unavailable", 503);
    }
  });
}
