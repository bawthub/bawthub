/**
 * A bare page that draws one Playground item the way the viewer does and hands
 * back its picture, for `playground_read` (TASK-4662). llm-bawt opens it in its
 * hidden browser, which isn't signed in: the item's content is passed in, and
 * nothing here loads or changes the user's data.
 */
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { MemoryRouter } from "react-router-dom";
import { getAppStyles } from "@/lib/htmlCard/appStyles";
import { hasMockupTags } from "@/app/mockupTags/expand";
import { pageImage } from "@/lib/pageCapture/image";
import { ArtifactText, type TextKind } from "./PlaygroundViewer";
import { wantsAppStyles } from "./appStyled";
import { VIEWER_BACKGROUND } from "./useCopyScreenshot";

type Item = { kind: TextKind; text: string; width: number };
type Picture = { image: string; reduced: boolean; missing: number };

declare global {
  interface Window { drawPlaygroundItem?: (item: Item) => Promise<Picture> }
}

/** Where a page's `100vh` ends. */
const FRAME_HEIGHT = 900;
const LOAD_MS = 20_000;
/** For the page's own scripts to draw, and a frame remounted at its real width. */
const SETTLE_MS = 1_200;

/**
 * The viewer draws a page without the app's components or styles when they can't
 * load, as while the app restarts. llm-bawt keeps the picture it gets, so there is
 * none then, and the next read draws the page again (TASK-5048).
 */
async function loadAppParts({ kind, text }: Item): Promise<void> {
  if (kind !== "html" || !wantsAppStyles(text)) return;
  try {
    if (hasMockupTags(text)) await import("@/app/mockupTags/tags");
    await getAppStyles();
  } catch {
    throw new Error("BawtHub's own components or styles didn't load, as when it is restarting; read it again in a minute");
  }
}

function base64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export default function PlaygroundPicture() {
  const box = useRef<HTMLDivElement>(null);
  const [item, setItem] = useState<Item | null>(null);
  useEffect(() => {
    window.drawPlaygroundItem = async (next) => {
      await loadAppParts(next);
      const area = box.current!;
      // `load` doesn't bubble, but it can be caught on the way down.
      const loaded = new Promise<void>((resolve, reject) => {
        area.addEventListener("load", (event) => { if (event.target instanceof HTMLIFrameElement) resolve(); }, { capture: true });
        setTimeout(() => reject(new Error("the page didn't load")), LOAD_MS);
      });
      flushSync(() => setItem(next));
      if (next.kind === "html") await loaded;
      else loaded.catch(() => undefined);
      await document.fonts.ready;
      await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
      const target = area.querySelector<HTMLElement>(next.kind === "html" ? "iframe" : ".pg-doc, pre");
      if (!target) throw new Error("nothing was drawn");
      const { blob, reduced, missing } = await pageImage(target, next.kind === "html" ? "" : VIEWER_BACKGROUND, 1);
      return { image: await base64(blob), reduced, missing };
    };
    return () => { delete window.drawPlaygroundItem; };
  }, []);
  return (
    <MemoryRouter>
      <div ref={box} style={{ width: item?.width, height: item?.kind === "html" ? FRAME_HEIGHT : undefined }}>
        {item && <ArtifactText kind={item.kind} text={item.text} title="" />}
      </div>
    </MemoryRouter>
  );
}
