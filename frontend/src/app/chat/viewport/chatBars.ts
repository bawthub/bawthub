/**
 * Where things floating over the chat start: below the menu, jobs row and event
 * row. An iPhone keyboard can slide the page up, bars and all, by --shell-top;
 * typing sideways folds the bars away (--bars-over-chat, globals.css). Unlike
 * --app-content-top-inset, which holds the messages still, these follow the bars.
 */
const BARS =
  "var(--bars-over-chat, calc(var(--app-nav-height, 56px) + var(--chat-strip-offset, 0px) + var(--event-row-offset, 0px)))";

/** Inside the shell, which follows the visible part of the page. */
export const BELOW_BARS_IN_SHELL = `max(0px, ${BARS} - var(--shell-top, 0px))`;

/** Fixed to the page, which slides: tucked under the bars, or just inside the
 *  visible top once they are gone. */
export const BELOW_BARS_ON_PAGE = `max(${BARS} - 0.25rem, var(--shell-top, 0px) + 0.25rem)`;

/** Room left under the bars for the drawer's text. A keyboard leaves 10rem: either
 *  it is known to be up (globals.css), or the page has slid by even a few pixels. */
export const DRAWER_TEXT_ROOM =
  `min(var(--drawer-typing-room, 100dvh), max(10rem, 100dvh - 100 * var(--shell-top, 0px)), calc(100dvh - ${BARS} - 2rem))`;
