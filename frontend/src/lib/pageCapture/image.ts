/**
 * One PNG of a whole page, from top to bottom (TASK-4097). The page is copied
 * by `snapshot.ts`, inside its own sandbox when it has one; here the copy is
 * drawn as an SVG picture, which can't run scripts or load anything.
 */
import { CAPTURE_LISTENER, CAPTURE_REPLY, CAPTURE_REQUEST } from "./listener";
import { capturePage, type PageSnapshot } from "./snapshot";

export type PageImage = {
  blob: Blob;
  /** Drawn below its real size, because the browser can't make an image that big. */
  reduced: boolean;
  /** Pictures or embedded pages that couldn't be included. */
  missing: number;
};

const ANSWER_MS = 5_000;
const CAPTURE_MS = 60_000;
/** Chrome's longest canvas edge is 65,535; Safari's is less, and `draw` steps down to it. */
const MAX_EDGE = 32_767;
/** Sharp on high-density screens without a picture too heavy to paste. */
const MAX_AREA = 48_000_000;
const EMPTY_IMAGE = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/** How much to scale a page so the image stays within what browsers can make. */
export function imageScale(width: number, height: number, density: number): number {
  const sharp = Math.min(2, Math.max(1, density || 1));
  return Math.min(sharp, MAX_EDGE / Math.max(width, height), Math.sqrt(MAX_AREA / (width * height)));
}

export function snapshotSvg(snapshot: PageSnapshot): string {
  const { width, height } = snapshot;
  const css = `${[...new Set(snapshot.fonts)].join("\n")}\n.capture{all:initial}\n${snapshot.css}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
    + `<style>${css.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</style>`
    + `<foreignObject x="0" y="0" width="${width}" height="${height}">${snapshot.html}</foreignObject></svg>`;
}

function snapshotFrame(frame: HTMLIFrameElement): Promise<PageSnapshot> {
  return new Promise((resolve, reject) => {
    const target = frame.contentWindow;
    if (!target) return reject(new Error("no page"));
    const id = `p${Math.random().toString(36).slice(2, 8)}-`;
    let timer = setTimeout(() => finish(() => reject(new Error("the page didn't answer"))), ANSWER_MS);
    const finish = (done: () => void) => {
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      done();
    };
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: unknown; id?: unknown; started?: boolean; snapshot?: PageSnapshot; error?: string } | null;
      if (event.source !== target || data?.type !== CAPTURE_REPLY || data.id !== id) return;
      if (data.started) {
        clearTimeout(timer);
        timer = setTimeout(() => finish(() => reject(new Error("the page took too long"))), CAPTURE_MS);
      } else if (data.snapshot) finish(() => resolve(data.snapshot!));
      else finish(() => reject(new Error(data.error || "the page couldn't be copied")));
    };
    window.addEventListener("message", onMessage);
    target.postMessage({ type: CAPTURE_REQUEST, id, prefix: id, source: capturePage.toString(), listener: CAPTURE_LISTENER }, "*");
  });
}

/**
 * Pictures a sandboxed page can show but not read, such as this app's own.
 * Asked for without the user's sign-in, exactly as the frame loads them, and
 * used only in the picture: the frame never sees the bytes.
 */
async function fillPending(snapshot: PageSnapshot): Promise<PageSnapshot> {
  let { html, css, missing } = snapshot;
  await Promise.all(snapshot.pending.map(async ({ token, url }) => {
    let data = EMPTY_IMAGE;
    try {
      const response = await fetch(url, { credentials: "omit", signal: AbortSignal.timeout(10_000) });
      const blob = await response.blob();
      if (!response.ok || !blob.type.startsWith("image/")) throw new Error("not a picture");
      data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
    } catch {
      missing++;
    }
    html = html.split(token).join(data);
    css = css.split(token).join(data);
  }));
  return { ...snapshot, html, css, missing, pending: [] };
}

function toPng(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

async function draw(src: string, width: number, height: number): Promise<{ blob: Blob; scale: number }> {
  const image = new Image();
  image.src = src;
  await image.decode();
  // WebKit reports the image ready before the fonts and pictures inside it are.
  if (!("chrome" in window) && /AppleWebKit/.test(navigator.userAgent)) await new Promise((resolve) => setTimeout(resolve, 400));
  for (let scale = imageScale(width, height, window.devicePixelRatio); scale > 0.05; scale *= 0.7) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d");
    if (!context) continue;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    // Past its limit a browser gives no image, or on iPhone an empty one.
    const blob = await toPng(canvas).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === "SecurityError") throw error;
      return null;
    });
    if (blob) return { blob, scale };
  }
  throw new Error("the browser couldn't make the image");
}

/** The page in a sandboxed frame, or one element of this page on `background`. */
export async function pageImage(target: HTMLIFrameElement | HTMLElement, background = ""): Promise<PageImage> {
  const copied = target instanceof HTMLIFrameElement
    ? await snapshotFrame(target)
    : (await capturePage({ prefix: "p-", root: target }))!;
  const snapshot = await fillPending(copied);
  if (background) snapshot.css += `\n.p-page{background:${background}}`;
  if (!(snapshot.width > 0 && snapshot.height > 0)) throw new Error("the page is empty");
  const { blob, scale } = await draw(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(snapshotSvg(snapshot))}`, snapshot.width, snapshot.height);
  return { blob, reduced: scale < 1, missing: snapshot.missing };
}

/** A picture as it was sent, at its own size. */
export async function pictureImage(src: string): Promise<PageImage> {
  const image = new Image();
  image.src = src;
  await image.decode();
  const { naturalWidth: width, naturalHeight: height } = image;
  for (let scale = Math.min(1, imageScale(width, height, 1)); scale > 0.05; scale *= 0.7) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await toPng(canvas);
    if (blob) return { blob, reduced: scale < 1, missing: 0 };
  }
  throw new Error("the browser couldn't make the image");
}
