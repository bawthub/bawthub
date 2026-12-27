/**
 * The Repos page's live data (TASK-3722): the server keeps the answer ready
 * (`lib/work/service.ts`); these routes only hand it out.
 */
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { forNonAdmin, seesEveryBot } from "../lib/hiddenBots";
import { boundUser } from "../lib/identity/requestUser";
import { frameSender, repoWork } from "../lib/work/service";
import { activeScans, onScanChange } from "../lib/workspaceScanProgress";

const PROGRESS_FRAME_MS = 250;
const HEARTBEAT_MS = 25_000;

export const repoWorkspaceRoutes = new Hono<AppEnv>();

const progressSnapshot = () => ({ now: new Date().toISOString(), scans: activeScans() });

/** Everything the page shows, in one read (the page itself uses the stream). */
repoWorkspaceRoutes.get("/api/repos/work", async (c) => {
  const user = boundUser(c, c.req.query("user"));
  if (user instanceof Response) return user;
  return c.json(frameSender()(await repoWork().current(user)));
});

/** Reads every repository again now; the result arrives on the stream. */
repoWorkspaceRoutes.post("/api/repos/work/refresh", async (c) => {
  const user = boundUser(c, c.req.query("user"));
  if (user instanceof Response) return user;
  await repoWork().refresh();
  return c.json({ ok: true });
});

/**
 * `work` frames: everything first, then only what changed. `progress` frames
 * (at most one per 250ms) say what a full read is doing.
 */
repoWorkspaceRoutes.get("/api/repos/workspace/events", (c) => {
  const user = boundUser(c, c.req.query("user"));
  if (user instanceof Response) return user;
  const encoder = new TextEncoder();
  const cleanups: Array<() => void> = [];
  const everyBot = seesEveryBot(c);
  let frames = Promise.resolve();
  let closed = false;
  const cleanup = () => {
    closed = true;
    while (cleanups.length) cleanups.pop()!();
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (text: string) => {
        if (closed) return;
        try { controller.enqueue(encoder.encode(text)); } catch { cleanup(); }
      };
      const fail = (error: unknown) => {
        console.error("repo work stream:", error);
        cleanup();
        try { controller.close(); } catch { /* already closed */ }
      };
      const send = (event: string, data: unknown) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      let progressTimer: ReturnType<typeof setTimeout> | null = null;
      cleanups.push(() => { if (progressTimer) clearTimeout(progressTimer); });
      cleanups.push(onScanChange(() => {
        progressTimer ??= setTimeout(() => {
          progressTimer = null;
          send("progress", progressSnapshot());
        }, PROGRESS_FRAME_MS);
      }));
      send("progress", progressSnapshot());
      const next = frameSender();
      void repoWork().subscribe(user, (payload) => {
        const frame = next(payload);
        if (!frame) return;
        if (everyBot) return send("work", frame);
        // One at a time: a frame holds only what changed since the one before. The browser reconnects for a whole one.
        frames = frames.then(async () => send("work", await forNonAdmin(frame))).catch(fail);
      }).then((unsubscribe) => {
        if (closed) unsubscribe(); else cleanups.push(unsubscribe);
      }, fail);
      const heartbeat = setInterval(() => write(": keepalive\n\n"), HEARTBEAT_MS);
      cleanups.push(() => clearInterval(heartbeat));
      c.req.raw.signal.addEventListener("abort", () => {
        cleanup();
        try { controller.close(); } catch { /* already closed */ }
      });
    },
    cancel: cleanup,
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
});
