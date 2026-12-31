import { botAvatarColorAlpha, isEmoji } from "@/lib/bots/BotAvatar";
import type { BotColorPalette } from "@/lib/botColorUtils";
import { EMOJI_FONT, emojiForm, pageFontFamily } from "@/lib/ui/emojiFont";

/** Sharp at the 40 to 44 pt a phone draws it, on a 3x screen. */
const SIZE = 120;
/** The picture's share of its bubble, as in BotAvatar's rows (28 of 40 px). */
const PICTURE = 0.7;

/** lucide's Bot, BotAvatar's icon for a bot without a picture, in its 24x24 box. */
const ROBOT = "M12 8V4H8M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zM2 14h2M20 14h2M15 13v2M9 13v2";

/** Drawn icons, so a reordered list doesn't draw them again. */
const drawn = new Map<string, string>();

/**
 * A bot's icon as Home shows it, for the phone to use outside the web app: a
 * PNG as base64, square (the phone rounds it). Null when its picture can't be
 * drawn. The iPhone's call screen draws the same when it has none (BotFace.swift).
 */
export async function drawShareIcon(
  bot: { avatar?: string | null; avatar_render?: string | null }, palette: BotColorPalette,
): Promise<string | null> {
  const avatar = bot.avatar?.trim() ?? "";
  const src = avatar && (bot.avatar_render?.trim() || (/^(data:|\/)/.test(avatar) ? avatar : ""));
  const key = [palette.hex, avatar, src].join(" ");
  const known = drawn.get(key);
  if (known) return known;
  try {
    const picture = src ? new Image() : null;
    if (picture) {
      picture.src = src;
      await picture.decode();
    }
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = SIZE;
    const ctx = canvas.getContext("2d")!;
    const fill = (style: string | CanvasGradient) => {
      ctx.fillStyle = style;
      ctx.fillRect(0, 0, SIZE, SIZE);
    };
    const done = () => {
      const png = canvas.toDataURL("image/png").split(",")[1];
      drawn.set(key, png);
      return png;
    };
    if (!avatar) {
      const gradient = ctx.createLinearGradient(0, 0, SIZE, SIZE);
      gradient.addColorStop(0, palette.avatarFrom);
      gradient.addColorStop(1, palette.avatarTo);
      fill(gradient);
      // Half its bubble, as in BotAvatar.
      ctx.translate(SIZE / 4, SIZE / 4);
      ctx.scale(SIZE / 48, SIZE / 48);
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 2;
      ctx.lineCap = ctx.lineJoin = "round";
      ctx.stroke(new Path2D(ROBOT));
      return done();
    }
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
    if (picture) {
      ctx.drawImage(picture, (SIZE - edge) / 2, (SIZE - edge) / 2, edge, edge);
    } else {
      ctx.fillStyle = "rgba(255, 255, 255, 0.8)";
      // 0.6: the emoji font draws 1.172em wide, so this is the picture's 0.7.
      const text = isEmoji(avatar) ? emojiForm(avatar) : avatar;
      ctx.font = isEmoji(avatar) ? `${SIZE * 0.6}px ${EMOJI_FONT}` : `bold ${SIZE * 0.45}px ${pageFontFamily()}`;
      await document.fonts.load(ctx.font, text);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(text, SIZE / 2, SIZE / 2);
    }
    return done();
  } catch {
    return null;
  }
}
