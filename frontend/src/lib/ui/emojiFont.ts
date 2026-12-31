/**
 * The site's emoji font (TASK-4764): Twitter's drawings, the same set the avatar
 * picker and saved avatars use. The faces are in app/emojiFont.css and the font
 * stacks in globals.css; page text needs nothing from here.
 */

/** Emoji in a page or script's source, written out or as an escape. Digits, © and ™ don't count. */
const EMOJI_IN_SOURCE = /\p{Emoji_Presentation}|\uFE0F|&#x?[0-9a-f]{4,};|\\u\{?(?:1f|fe0f|d83)/iu;
export const hasEmoji = (source: string) => EMOJI_IN_SOURCE.test(source);

/** A lone symbol (❤, ☀, ♖) asked for as an emoji; anything else is returned as it is. */
export const emojiForm = (value: string) => ([...value].length === 1 ? `${value}\uFE0F` : value);

/**
 * For a lone emoji, such as an avatar. The page's fonts leave 1️⃣ ▶️ ↔️ and a few
 * more to Apple in Safari, so that plain 1 ▶ ↔ stay text there.
 */
export const EMOJI_FONT = '"BawtHub Emoji", sans-serif';

/** The page's text and emoji fonts, for a canvas `font`. */
export const pageFontFamily = () => getComputedStyle(document.documentElement).getPropertyValue("--font-ui").trim() || "system-ui, sans-serif";
