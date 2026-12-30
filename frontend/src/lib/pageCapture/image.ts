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
/** Longest wait for the pictures in the copy to be drawn. */
const PICTURES_MS = 10_000;
/** How long to look for something to see in one that seems clear. */
const CLEAR_MS = 400;
/** Most of a sparse picture to search at once; iPhones can't draw more. */
const SEARCH_AREA = 16_000_000;
const EMPTY_IMAGE = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/** How much to scale a page so the image stays within what browsers can make. */
export function imageScale(width: number, height: number, density: number): number {
  const sharp = Math.min(2, Math.max(1, density || 1));
  return Math.min(sharp, MAX_EDGE / Math.max(width, height), Math.sqrt(MAX_AREA / (width * height)));
}

/** Every different picture in the copy. Text can't match: its `<` is escaped. */
export function snapshotPictures({ html, css }: Pick<PageSnapshot, "html" | "css">): string[] {
  const shown = Array.from(html.matchAll(/<(?:img|image)\b[^>]*?\s(?:src|href)="(data:image\/[^"]+)"/g),
    ([, src]) => src.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
  const styled = Array.from(css.matchAll(/url\("(data:image\/[^"]+)"\)/g), ([, src]) => src);
  return [...new Set([...shown, ...styled])].filter((src) => src !== EMPTY_IMAGE);
}

/** A picture to test for. A sparse one is tested at `dot`, a spot known to show when the picture is `width` by `height`. */
export type TestPicture = { src: string; dot?: { x: number; y: number; width: number; height: number } };

/** Where each picture's test cell goes: a strip below the page, outside what is copied. */
export function testStrip(count: number, width: number, cell: number): { columns: number; height: number } {
  const columns = Math.max(1, Math.floor(width / cell));
  return { columns, height: Math.ceil(count / columns) * cell };
}

/**
 * The copy as an SVG picture. Safari draws it before the pictures inside it
 * are ready, says nothing, and only starts on some of them once they've been
 * drawn. So each of `pictures` is also drawn small below the page, as a mask,
 * which Safari has ready last; `draw` waits for those to show.
 */
export function snapshotSvg(snapshot: PageSnapshot, pictures: TestPicture[] = [], cell = 16): string {
  const { width, height } = snapshot;
  const strip = testStrip(pictures.length, width, cell);
  const total = height + strip.height;
  const zoom = cell / 16;
  const cells = pictures.map(({ src, dot }, index) => {
    const place = dot
      ? `${cell / 2 - (dot.x + 0.5) * zoom}px ${cell / 2 - (dot.y + 0.5) * zoom}px/${dot.width * zoom}px ${dot.height * zoom}px`
      : "0 0/100% 100%";
    const mask = `url("${src.replace(/"/g, "%22")}") ${place} no-repeat`;
    return `.capture-test-${index}{position:absolute;left:${(index % strip.columns) * cell}px;top:${Math.floor(index / strip.columns) * cell}px;`
      + `width:${cell}px;height:${cell}px;background:#000;-webkit-mask:${mask};mask:${mask}}`;
  });
  const css = [...new Set(snapshot.fonts), ".capture{all:initial}", snapshot.css, ...cells].join("\n");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${total}" viewBox="0 0 ${width} ${total}">`
    + `<style>${css.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</style>`
    + `<foreignObject x="0" y="0" width="${width}" height="${height}">${snapshot.html}</foreignObject>`
    + (cells.length ? `<foreignObject x="0" y="${height}" width="${width}" height="${strip.height}">`
      + `<div xmlns="http://www.w3.org/1999/xhtml" style="position:relative">${pictures.map((_, index) => `<div class="capture-test-${index}"></div>`).join("")}</div></foreignObject>` : "")
    + "</svg>";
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

/** The most solid pixel in a drawing, or null when nothing shows. */
export function solidPixel(data: Uint8ClampedArray, width: number): { x: number; y: number } | null {
  let best = 0;
  let at = -1;
  for (let index = 3; index < data.length && best < 255; index += 4) {
    if (data[index] > best) {
      best = data[index];
      at = index >> 2;
    }
  }
  return at < 0 ? null : { x: at % width, y: Math.floor(at / width) };
}

function pixels(image: HTMLImageElement, width: number, height: number): Uint8ClampedArray {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("the browser couldn't make the image");
  context.drawImage(image, 0, 0, width, height);
  const { data } = context.getImageData(0, 0, width, height);
  canvas.width = canvas.height = 0;
  return data;
}

/** How to test for a picture: "broken" when it doesn't load, "clear" when there is nothing in it to see. */
async function testPicture(src: string): Promise<TestPicture | "broken" | "clear"> {
  const image = new Image();
  const loaded = await new Promise<boolean>((resolve) => {
    image.onload = () => resolve(true);
    image.onerror = () => resolve(false);
    image.src = src;
  });
  if (!loaded) return "broken";
  const natural = { width: image.naturalWidth || 300, height: image.naturalHeight || 300 };
  const fit = Math.min(1, Math.sqrt(SEARCH_AREA / (natural.width * natural.height)));
  const width = Math.max(1, Math.floor(natural.width * fit));
  const height = Math.max(1, Math.floor(natural.height * fit));
  // A drawing can load before the pictures inside it, and looks clear until then.
  for (const started = Date.now(); ; await new Promise((resolve) => setTimeout(resolve, 50))) {
    const small = pixels(image, 16, 16);
    let solid = 0;
    for (let index = 3; index < small.length; index += 4) solid += small[index];
    // An eighth covered can't be lost when it's drawn small; a thin line or a dot can.
    if (solid >= (255 * 256) / 8) return { src };
    const dot = solidPixel(pixels(image, width, height), width);
    if (dot) return { src, dot: { ...dot, width, height } };
    if (Date.now() - started >= CLEAR_MS) return "clear";
  }
}

type Sheet = { width: number; height: number; pictures: TestPicture[]; cell: number };

/** Draw the sheet until every test cell shows its picture. Returns how many never did. */
export async function drawWhole(sheet: HTMLImageElement, { width, height, pictures, cell }: Sheet, scale: number, page: () => void): Promise<number> {
  page();
  if (!pictures.length) return 0;
  const strip = testStrip(pictures.length, width, cell);
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(strip.height * scale);
  const cells = canvas.getContext("2d", { willReadFrequently: true });
  if (!cells) throw new Error("the browser couldn't make the image");
  // Clear of the next cell's edge.
  const size = Math.max(1, Math.floor(cell * scale) - 1);
  const started = Date.now();
  let waiting = pictures.map((_, index) => ({ x: (index % strip.columns) * cell, y: Math.floor(index / strip.columns) * cell }));
  for (;;) {
    cells.clearRect(0, 0, canvas.width, canvas.height);
    cells.drawImage(sheet, 0, -height * scale, width * scale, (height + strip.height) * scale);
    waiting = waiting.filter(({ x, y }) => !solidPixel(cells.getImageData(Math.ceil(x * scale), Math.ceil(y * scale), size, size).data, size));
    if (!waiting.length || Date.now() - started > PICTURES_MS) break;
    await new Promise((resolve) => setTimeout(resolve, 30));
    page();
  }
  page();
  return waiting.length;
}

async function draw(src: string, sheet: Sheet, density: number): Promise<{ blob: Blob; scale: number; missing: number }> {
  const { width, height, pictures, cell } = sheet;
  const total = height + testStrip(pictures.length, width, cell).height;
  const image = new Image();
  image.src = src;
  await image.decode();
  for (let scale = imageScale(width, height, density); scale > 0.05; scale *= 0.7) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d");
    if (!context) continue;
    const missing = await drawWhole(image, sheet, scale, () => {
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height * (total / height));
    });
    // Past its limit a browser gives no image, or on iPhone an empty one.
    const blob = await toPng(canvas).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === "SecurityError") throw error;
      return null;
    });
    if (blob) return { blob, scale, missing };
  }
  throw new Error("the browser couldn't make the image");
}

/**
 * The page in a sandboxed frame, or one element of this page on `background`.
 * Twice its size on every screen, so its text stays sharp wherever it's pasted.
 */
export async function pageImage(target: HTMLIFrameElement | HTMLElement, background = "", density = 2): Promise<PageImage> {
  const copied = target instanceof HTMLIFrameElement
    ? await snapshotFrame(target)
    : (await capturePage({ prefix: "p-", root: target }))!;
  const snapshot = await fillPending(copied);
  if (background) snapshot.css += `\n.p-page{background:${background}}`;
  if (!(snapshot.width > 0 && snapshot.height > 0)) throw new Error("the page is empty");
  const { width, height } = snapshot;
  const pictures: TestPicture[] = [];
  let broken = 0;
  // One at a time: searching a large one takes a lot of memory.
  for (const src of snapshotPictures(snapshot)) {
    const picture = await testPicture(src);
    if (picture === "broken") broken += 1;
    else if (picture !== "clear") pictures.push(picture);
  }
  // Big enough to read back when a long page is scaled down.
  const cell = Math.ceil(16 / Math.min(1, imageScale(width, height, density)));
  const svg = snapshotSvg(snapshot, pictures, cell);
  const { blob, scale, missing } = await draw(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, { width, height, pictures, cell }, density);
  return { blob, reduced: scale < 1, missing: snapshot.missing + broken + missing };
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
