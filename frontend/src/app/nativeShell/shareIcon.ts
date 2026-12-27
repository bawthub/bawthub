import { botAvatarColorAlpha } from "@/lib/bots/BotAvatar";
import type { BotColorPalette } from "@/lib/botColorUtils";

/** Sharp at the 40 pt a phone's share list draws it, on a 3x screen. */
const SIZE = 120;
/** The picture's share of its bubble, as in BotAvatar's rows (28 of 40 px). */
const PICTURE = 0.7;

/** Drawn icons, so a reordered list doesn't draw them again. */
const drawn = new Map<string, string>();

/**
 * A bot's icon as Home shows it, for the phone to use outside the web app: a
 * PNG as base64, square (the phone rounds it). Null when `src` can't be drawn.
 */
export async function drawShareIcon(src: string, palette: BotColorPalette): Promise<string | null> {
  const key = `${palette.hex} ${src}`;
  const known = drawn.get(key);
  if (known) return known;
  try {
    const picture = new Image();
    picture.src = src;
    await picture.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = SIZE;
    const ctx = canvas.getContext("2d")!;
    const fill = (style: string | CanvasGradient) => {
      ctx.fillStyle = style;
      ctx.fillRect(0, 0, SIZE, SIZE);
    };
    // botRailAvatarBg, on a canvas.
    fill("#020617");
    const wash = ctx.createLinearGradient(0, 0, SIZE, SIZE);
    wash.addColorStop(0, botAvatarColorAlpha(palette.hex, 0.22));
    wash.addColorStop(0.46, "rgba(2, 6, 23, 0.94)");
    wash.addColorStop(1, "rgba(0, 0, 0, 0.96)");
    fill(wash);
    const glow = ctx.createRadialGradient(SIZE * 0.34, SIZE * 0.24, 0, SIZE * 0.34, SIZE * 0.24, SIZE * 0.5);
    glow.addColorStop(0, botAvatarColorAlpha(palette.accentColor, 0.2));
    glow.addColorStop(1, botAvatarColorAlpha(palette.accentColor, 0));
    fill(glow);
    const edge = SIZE * PICTURE;
    ctx.drawImage(picture, (SIZE - edge) / 2, (SIZE - edge) / 2, edge, edge);
    const png = canvas.toDataURL("image/png").split(",")[1];
    drawn.set(key, png);
    return png;
  } catch {
    return null;
  }
}
