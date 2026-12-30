/**
 * A bot's avatar as a square PNG, for a phone's notifications (TASK-4242).
 * The app draws the avatar from its stored data: URL, mostly an emoji's SVG;
 * Android can read neither, so a bot without a portrait showed BawtHub's logo.
 */
import sharp from "sharp";
import { getBotInfo } from "./botInfo";

/** The largest the phone shows it: the ring screen's circle on a sharp display. */
const SIZE = 384;
/** An emoji sits inside its circle, as on the ring screen. */
const EMOJI_SIZE = Math.round(SIZE * 0.5625);
const DISC = "#16233f";
const SLUG = /^[A-Za-z0-9_~-][A-Za-z0-9._~-]{0,63}$/;

/** The app path of [bot]'s picture; undefined when [bot] isn't a bot's name. */
export const botPicturePath = (bot: unknown): string | undefined =>
  typeof bot === "string" && SLUG.test(bot) ? `/api/notifications/bot-picture?bot=${bot}` : undefined;

/** The avatar's data: URL as a PNG; null when it isn't a picture. */
export async function avatarPng(dataUrl: string | null | undefined): Promise<Buffer | null> {
  const match = /^data:image\/([a-z0-9.+-]+);base64,(.+)$/i.exec(dataUrl ?? "");
  if (!match) return null;
  const bytes = Buffer.from(match[2], "base64");
  try {
    if (match[1].toLowerCase() !== "svg+xml") {
      return await sharp(bytes).resize(SIZE, SIZE, { fit: "cover", position: "top" }).png().toBuffer();
    }
    const { width = EMOJI_SIZE, height = EMOJI_SIZE } = await sharp(bytes).metadata();
    // Drawn at its final size, not enlarged from the emoji's own 36 pixels.
    const density = Math.min(2400, Math.max(72, Math.ceil((72 * EMOJI_SIZE) / Math.max(1, Math.min(width, height)))));
    const emoji = await sharp(bytes, { density }).resize(EMOJI_SIZE, EMOJI_SIZE, { fit: "inside" }).png().toBuffer();
    return await sharp({ create: { width: SIZE, height: SIZE, channels: 4, background: DISC } })
      .composite([{ input: emoji, gravity: "centre" }]).png().toBuffer();
  } catch {
    return null;
  }
}

export const botPicture = async (bot: string): Promise<Buffer | null> =>
  avatarPng((await getBotInfo(bot))?.avatar_render);
