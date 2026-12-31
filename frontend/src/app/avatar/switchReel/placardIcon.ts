import * as THREE from "three";
import { isEmoji } from "@/lib/bots/BotAvatar";
import { EMOJI_FONT, emojiForm, pageFontFamily } from "@/lib/ui/emojiFont";

const SIZE = 256;
/** An emoji's share of the coin's face; a photo fills it. */
const EMOJI_SHARE = 0.82;

/** Lucide's "bot", the icon BotAvatar shows for a bot without one. */
const NO_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-5 -5 34 34" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2M20 14h2M15 13v2M9 13v2"/></svg>`;

const SVG_URL = /^data:image\/svg\+xml(;[^,]*)?,/i;

/** Firefox draws an SVG on a canvas only when it says how big it is. */
export function sizedSvg(svg: string): string {
  const tag = /<svg\b[^>]*>/.exec(svg)?.[0];
  if (!tag || /\swidth=/.test(tag)) return svg;
  return svg.replace("<svg", `<svg width="${SIZE}" height="${SIZE}"`);
}

const svgUrl = (svg: string) => `data:image/svg+xml,${encodeURIComponent(sizedSvg(svg))}`;

function readSvg(url: string): string {
  const head = SVG_URL.exec(url)!;
  const body = url.slice(head[0].length);
  if (!/;base64/i.test(head[1] ?? "")) return decodeURIComponent(body);
  return new TextDecoder().decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0)));
}

async function picture(src: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = src;
  await image.decode();
  return image;
}

/** The bot's icon as BotAvatar would show it, for the face of the coin. */
export async function iconTexture(avatar: string | null | undefined, render: string | null | undefined): Promise<THREE.Texture> {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const g = canvas.getContext("2d")!;
  const own = avatar?.trim() ?? "";
  const src = render?.trim() || (/^(data:|\/)/.test(own) ? own : "");
  const drawSvg = async (svg: string, share: number) => {
    const side = SIZE * share;
    g.drawImage(await picture(svgUrl(svg)), (SIZE - side) / 2, (SIZE - side) / 2, side, side);
  };
  const drawText = async (text: string, font: string) => {
    await document.fonts?.load(font, text).catch(() => {});
    g.font = font;
    g.fillStyle = "white";
    g.textAlign = "center";
    const m = g.measureText(text);
    g.fillText(text, SIZE / 2, SIZE / 2 + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2, SIZE * 0.86);
  };
  try {
    if (own && SVG_URL.test(src)) await drawSvg(readSvg(src), EMOJI_SHARE);
    else if (own && src) {
      const image = await picture(src);
      const zoom = SIZE / Math.min(image.naturalWidth, image.naturalHeight);
      const [w, h] = [image.naturalWidth * zoom, image.naturalHeight * zoom];
      g.arc(SIZE / 2, SIZE / 2, SIZE / 2, 0, 2 * Math.PI);
      g.clip();
      g.drawImage(image, (SIZE - w) / 2, (SIZE - h) / 2, w, h);
    } else if (isEmoji(own)) await drawText(emojiForm(own), `${SIZE * 0.7}px ${EMOJI_FONT}`);
    else if (own && !/^https?:/.test(own)) await drawText(own, `700 ${SIZE * 0.55}px ${pageFontFamily()}`);
    else await drawSvg(NO_ICON, 1);
  } catch {
    // A picture that won't load: the coin still turns, with the icon of a bot without one.
    await drawSvg(NO_ICON, 1);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}
