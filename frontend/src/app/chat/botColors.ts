/**
 * Bot color utilities.
 * All color data is now loaded dynamically from the database via /api/bot-colors.
 * Use the `useBotColors()` hook (from ./useBotColors) to get the color map,
 * then pass it to `getPalette()` and the style helpers from @/lib/botColorUtils.
 *
 * This file re-exports the key utilities for convenience and backward compat.
 */

export {
  derivePalette,
  getPalette,
  buildColorMap,
  bubbleStyle,
  avatarStyle,
  typingStyle,
  accentStyle,
  swatchStyle,
  textColorStyle,
  getBubbleShapeClass,
  type BotColorPalette,
  type BotColorMap,
  type BotColorRecord,
} from "@/lib/botColorUtils";
