import { request } from "node:http";

const MAX_REQUEST_BYTES = 128 * 1024;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const PNG_MAGIC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
export type InspectionViewport = "phone" | "desktop";

/** No HTTP URL, socket location or browser instruction comes from the caller. */
export function createInspectionRenderer() {
  function call(path: "/ready" | "/render", body?: Buffer): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      // Deliberately don't propagate IO errors with paths or request details.
      const fail = () => reject(new Error("Inspection renderer unavailable"));
      const req = request({
        socketPath: "/run/bawthub-inspection/render.sock",
        path,
        method: body ? "POST" : "GET",
        signal: AbortSignal.timeout(body ? 18_000 : 2000),
        headers: body ? { "Content-Type": "application/json", "Content-Length": body.length } : {},
      }, (res) => {
        if (!body) {
          res.resume();
          if (res.statusCode === 204) resolve(Buffer.alloc(0));
          else fail();
          return;
        }
        if (res.statusCode !== 200 || res.headers["content-type"] !== "image/png") {
          res.destroy();
          fail();
          return;
        }
        const chunks: Buffer[] = [];
        let n = 0;
        res.on("error", fail);
        res.on("data", (chunk: Buffer) => {
          n += chunk.length;
          if (n > MAX_IMAGE_BYTES) {
            res.destroy();
            fail();
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          const bytes = Buffer.concat(chunks);
          if (!bytes.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) fail();
          else resolve(bytes);
        });
      });
      req.on("error", fail);
      req.end(body);
    });
  }

  return {
    async isReady() {
      return call("/ready").then(() => true, () => false);
    },
    async render(html: string, viewport: InspectionViewport) {
      const body = Buffer.from(JSON.stringify({ html, viewport }));
      if (body.length > MAX_REQUEST_BYTES) throw new Error("Inspection snapshot too large");
      return call("/render", body);
    },
  };
}
