/**
 * The deploy this page came from, or "dev" for local and HMR pages.
 *
 * It is a <meta> in index.html (written by vite.config.ts), never compiled into
 * the bundle: a value there renames the main file, and with it nearly every
 * file that imports it, so each release would be a full download.
 */
export const BUILD_ID: string =
  (typeof document === "undefined" ? null : document.querySelector?.('meta[name="build-id"]')?.getAttribute("content")) || "dev";
