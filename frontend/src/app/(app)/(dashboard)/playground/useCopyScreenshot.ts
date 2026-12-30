import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { notify } from "@/lib/notifications/notify";
import { copyImageDeferred } from "@/lib/clipboard";
import type { PlaygroundArtifact } from "./api";

export type ScreenshotState = "idle" | "working" | "copied" | "saved" | "failed";
export type CopyScreenshot = { state: ScreenshotState; copy: () => void };

const SHOWN_MS = 2_500;
/** The viewer's own background, behind documents and text. */
export const VIEWER_BACKGROUND = "rgb(2 6 23)";
const COPYABLE = new Set<PlaygroundArtifact["kind"]>(["html", "markdown", "text", "image"]);

function download(blob: Blob, title: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `${title.replace(/[^\p{L}\p{N} ._-]+/gu, "").trim().slice(0, 80) || "screenshot"}.png`;
  // In the page, so the iPhone app's download handler sees the click.
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

/** What the reader should know about a picture that isn't quite the whole page at full size. */
export function screenshotNote(image: { reduced: boolean; missing: number }): string | null {
  const notes = [
    image.reduced && "The page is too big for a full-size image, so it was scaled down.",
    image.missing > 0 && `${image.missing === 1 ? "One picture or embedded part" : `${image.missing} pictures or embedded parts`} couldn't be included.`,
  ].filter(Boolean);
  return notes.length ? notes.join(" ") : null;
}

/** Copies everything in the open artifact as one picture (TASK-4097). Null for media, PDFs and files. */
export function useCopyScreenshot(content: RefObject<HTMLElement | null>, kind: PlaygroundArtifact["kind"], title: string): CopyScreenshot | null {
  const [state, setState] = useState<ScreenshotState>("idle");
  const working = useRef(false);
  useEffect(() => {
    if (state === "idle" || state === "working") return;
    const timer = setTimeout(() => setState("idle"), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [state]);

  const copy = useCallback(() => {
    if (working.current) return;
    working.current = true;
    setState("working");
    const box = content.current;
    const target = kind === "html" ? box?.querySelector("iframe")
      : kind === "image" ? box?.querySelector("img")
      : box?.querySelector<HTMLElement>(".pg-doc, pre");
    const image = (async () => {
      if (!target) throw new Error("it hasn't loaded yet");
      const { pageImage, pictureImage } = await import("@/lib/pageCapture/image");
      return target instanceof HTMLImageElement ? pictureImage(target.src) : pageImage(target, kind === "html" ? "" : VIEWER_BACKGROUND);
    })();
    void (async () => {
      try {
        const result = await copyImageDeferred(image.then(({ blob }) => blob));
        const made = await image;
        const note = screenshotNote(made);
        if (result === "refused") {
          setState("failed");
          notify.error("Couldn't copy the screenshot. Keep this page in front until it says Copied.");
        } else if (result === "unsupported") {
          download(made.blob, title);
          setState("saved");
          notify.info(`This browser can't copy pictures, so the screenshot was downloaded.${note ? ` ${note}` : ""}`);
        } else {
          setState("copied");
          if (note) notify.info(`Screenshot copied. ${note}`);
        }
      } catch (error) {
        console.warn("playground: screenshot failed", error);
        setState("failed");
        notify.error(`Couldn't make the screenshot: ${error instanceof Error ? error.message : "unknown error"}.`);
      } finally {
        working.current = false;
      }
    })();
  }, [content, kind, title]);

  return useMemo(() => (COPYABLE.has(kind) ? { state, copy } : null), [kind, state, copy]);
}
